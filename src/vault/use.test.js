// Heavy use of one secret (decision P15): counted, paid for a block at a time, and never in the way of
// an approval, a veto or a request already open.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';
import { payForUse, PRICES, renewAll } from './billing.js';
import { addUse, CHANGE_UNITS, countCall, SAMPLE, USE_UNITS, useDue } from './use.js';

const DAY = 86_400_000;
// The handlers read the real clock, so the world starts at it.
const START = Math.floor(Date.now() / 1000) * 1000;

/** A world that charges, whose secret has used up what its year covers. */
async function spentWorld(balance) {
  const w = await world(undefined, new Date(START).toISOString());
  Object.assign(w.env, { BILLING: 'on' });
  if (balance) w.tally.fund('acct_me', balance);
  const record = w.deps.secret(w.id);
  await record.countReads(USE_UNITS);
  return { ...w, record, meta: () => record.storage.get('meta') };
}
const open = (w, who = 'me') => w.openRequest(w.p[who], w.id);

describe('counting use', () => {
  it('counts every change, and starts again after a year', () => {
    const meta = {};
    expect(addUse(meta, USE_UNITS - 1, START)).toBe(false);
    expect(useDue(meta, START)).toBe(null);
    expect(addUse(meta, 1, START)).toBe(true);
    expect(addUse(meta, 1, START)).toBe(false); // only the change that used it up says so
    expect(useDue(meta, START + DAY)).toBe(START + DAY);
    expect(useDue(meta, START + 365 * DAY)).toBe(null);
    addUse(meta, 5, START + 365 * DAY);
    expect(meta.use.units).toBe(5);
  });

  it('counts one read in fifty as fifty, and a document by its size', async () => {
    const counted = [];
    const record = { countReads: async (n) => counted.push(n) };
    for (let i = 0; i < 1000; i += 1) await countCall(record, 'view', {}, () => i / 1000);
    expect(counted.reduce((a, b) => a + b, 0)).toBe(1000);
    counted.length = 0;
    await countCall(record, 'document', { size: 3 * 1024 * 1024 }, () => 0);
    expect(counted).toEqual([4 * SAMPLE]);
  });

  it('is kept with the secret, and shown to its owner only', async () => {
    const w = await world(undefined, new Date(START).toISOString());
    const { use } = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect(use.included).toBe(USE_UNITS);
    expect(use.used).toBeGreaterThanOrEqual(6 * CHANGE_UNITS); // created, two invited, two joined, one version
    expect((await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body.use).toBeUndefined();
  });
});

describe('paying for more use', () => {
  it('wakes the secret to pay once for another block', async () => {
    const w = await spentWorld(5 * PRICES.secret_use);
    expect(await w.record.storage.getAlarm()).toBe(START + 60_000);
    await Promise.all([renewAll({ ...w.env }, w.deps, w.id, START), renewAll({ ...w.env }, w.deps, w.id, START)]);
    const { entries } = await w.deps.person('acct_me').ledger('acct_me');
    expect(entries).toMatchObject([{ kind: 'secret_use', amount: -PRICES.secret_use }]);
    expect((await w.meta()).use).toMatchObject({ block: 2, units: CHANGE_UNITS });
    expect((await open(w)).status).toBe(200);
  });

  it('charges at most one block a day, however much a secret is used', async () => {
    const w = await spentWorld(5 * PRICES.secret_use);
    await renewAll(w.env, w.deps, w.id, START);
    await w.record.countReads(USE_UNITS);
    expect(await w.record.rentDue(START)).toEqual([]);
    expect((await open(w)).status).toBe(200);
    expect(await w.record.rentDue(START + DAY)).toMatchObject([{ kind: 'secret_use' }]);
    await w.record.planRenewal();
    expect(await w.record.storage.getAlarm()).toBe(START + DAY);
  });

  it('refuses only new requests while the balance is short', async () => {
    const w = await spentWorld(0);
    Object.assign(w.env, { BILLING: 'off' });
    const first = await open(w);
    // Notices are recorded in the background. A Durable Object takes them in turn; memory does not.
    await new Promise((done) => setTimeout(done, 50));
    Object.assign(w.env, { BILLING: 'on' });
    await w.record.countReads(USE_UNITS);
    expect((await open(w, 'wife')).body.code).toBe('use_unpaid');
    // The open request is approved and finished as ever.
    const { digest } = first.body;
    for (const who of ['wife', 'brother']) expect((await w.approve(w.p[who], w.id, digest)).status).toBe(200);
    expect((await w.reveal(w.p.me, w.id, first)).value).toBe('4921');
    // Someone who is not a custodian learns nothing.
    const stranger = await w.person('acct_stranger', 'Stranger');
    expect((await w.openRequest(stranger, w.id)).status).toBe(404);
    w.tally.fund('acct_me', PRICES.secret_use);
    await w.deps.person('acct_me').billing('acct_me', { refresh: true });
    expect((await open(w, 'wife')).status).toBe(200);
  });

  it('renews an unpaid year first, which brings its own use', async () => {
    const w = await spentWorld(5 * PRICES.secret_use);
    const meta = await w.meta();
    await w.record.storage.put('meta', { ...meta, paid_until: new Date(START - DAY).toISOString() });
    expect(await w.record.rentDue(START)).toMatchObject([{ kind: 'secret_year', spent: true }]);
    await renewAll(w.env, w.deps, w.id, START);
    expect(await w.record.rentDue(START)).toEqual([]);
    expect((await w.meta()).use.units).toBe(CHANGE_UNITS);
  });

  it('costs nothing for accounts that are not charged', async () => {
    const w = await spentWorld(0);
    w.env.SPONSORED = 'acct_me';
    expect((await open(w)).status).toBe(200);
    expect((await w.meta()).use.block).toBe(2);
  });
});

describe('a custodian paying for more use', () => {
  const pay = (w, who) => w.p[who].call('POST', `/api/v1/secrets/${w.id}/use`);

  it('lets any custodian pay when the owner cannot, and gives them nothing more', async () => {
    const w = await spentWorld(0);
    w.tally.fund('acct_wife', 2 * PRICES.secret_use);
    expect((await open(w, 'wife')).body.code).toBe('use_unpaid');
    const seen = (await w.p.brother.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect(seen.more_use).toEqual({ price: PRICES.secret_use, block: 1 });
    expect(seen.use).toBeUndefined();
    const paid = await pay(w, 'wife');
    expect([paid.status, paid.body]).toEqual([200, { block: 2, charged: PRICES.secret_use }]);
    const { entries } = await w.deps.person('acct_wife').ledger('acct_wife');
    expect(entries).toMatchObject([{ kind: 'secret_use', amount: -PRICES.secret_use }]);
    const view = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect([view.owner, view.use, view.more_use]).toEqual([false, undefined, null]);
    expect((await w.record.audit('acct_me')).at(-1)).toMatchObject({ kind: 'secret.use_paid', body: { block: 2, by: view.me } });
    expect((await open(w, 'wife')).status).toBe(200);
    // Nothing is due now, and a stranger learns nothing.
    expect((await pay(w, 'brother')).body.code).toBe('use_not_due');
    const stranger = await w.person('acct_stranger', 'Stranger');
    expect((await stranger.call('POST', `/api/v1/secrets/${w.id}/use`)).status).toBe(404);
  });

  it('pays at most one block a day, and refuses a balance that is short', async () => {
    const w = await spentWorld(0);
    expect((await pay(w, 'wife')).body.code).toBe('insufficient_balance');
    w.tally.fund('acct_wife', 2 * PRICES.secret_use);
    await w.deps.person('acct_wife').billing('acct_wife', { refresh: true });
    expect((await pay(w, 'wife')).status).toBe(200);
    await w.record.countReads(USE_UNITS);
    expect((await pay(w, 'wife')).body.code).toBe('use_paid_today');
  });

  it('gives back a charge for a block someone else paid for first', async () => {
    const w = await spentWorld(5 * PRICES.secret_use);
    w.tally.fund('acct_wife', 2 * PRICES.secret_use);
    // The owner's renewal, say, starts the block just before the custodian's payment lands.
    const racing = Object.create(w.record);
    racing.moreUse = async (block, paid, by) => (await w.record.moreUse(block, false)) && w.record.moreUse(block, paid, by);
    expect(await payForUse(w.env, { ...w.deps, secret: () => racing }, w.id, 'acct_wife', Date.now())).toEqual({ block: 2, charged: 0 });
    const { entries } = await w.deps.person('acct_wife').ledger('acct_wife');
    expect(entries.map((e) => e.kind)).toEqual(['secret_use', 'refund']);
  });
});

describe('limits on one person', () => {
  it('asks someone making far too many calls to wait, counting reads and changes apart', async () => {
    const w = await world(undefined, new Date(START).toISOString());
    const keys = [];
    const limiter = (success) => ({ limit: async ({ key }) => { keys.push(key); return { success }; } });
    Object.assign(w.env, { READS: limiter(false), CHANGES: limiter(true) });
    const refused = await w.p.me.call('GET', `/api/v1/secrets/${w.id}`);
    expect([refused.status, refused.body.code]).toEqual([429, 'slow_down']);
    expect((await open(w)).status).toBe(200);
    expect(new Set(keys)).toEqual(new Set(['acct_me']));
  });
});
