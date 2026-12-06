// Time conditions end to end through the vault and the time witness: real DBA credentials from a
// fake issuer, both records over memory storage, and separate clocks so the witness's judgement can
// be told apart from the vault's (R2.10).
import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
/** Like the owner's example, without the place: 2 of 3, weekdays 9–5 in Chicago, an hour's wait. */
const procedure = {
  format: 'notjustme-procedure/1', id: 'weekdays',
  require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] },
  time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }], exceptions: [{ date: '2026-12-25', closed: true }] },
  wait: { min_seconds: 3600, veto: 'any_custodian' },
  rate: { max: 1, per_days: 30 },
};

async function world(start = '2026-12-07T16:00:00Z') {
  let clock = Date.parse(start); // the witness's clock, and DBA's
  let skew = 0; // how far the vault's clock is off
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const witness = localWitness({ verifier, now: () => clock });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock + skew, audience: 'notjustme.us', vault, witness: witness.client }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    vault,
    witness: witness.client,
  };
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds });
  const me = await client.person('acct_me', 'Me');
  const wife = await client.person('acct_wife', 'Wife');
  const brother = await client.person('acct_brother', 'Brother');
  const { id, committed } = await client.createSecret(me, { wife, brother }, { procedure, value: '4921' });
  expect(committed.status, JSON.stringify(committed.body)).toBe(200);
  return { ...client, witness, id, me, wife, brother, set: (iso) => (clock = Date.parse(iso)), tick: (ms) => (clock += ms), skew: (ms) => (skew = ms) };
}

const failuresOf = (response) => response.body.details?.failures || response.body.failures || [];

describe('time witness through the vault', () => {
  it('reveals inside the window after the wait, with the witness share, and re-keys', async () => {
    const w = await world();
    const opened = await w.openRequest(w.me, w.id, { purpose: 'Pay the property tax' });
    expect(opened.body).toMatchObject({ state: 'open', witness: { id: 'clock', opened_at: Math.floor(Date.parse('2026-12-07T16:00:00Z') / 1000) } });
    const { digest } = opened.body;
    w.tick(60e3);
    await w.approve(w.wife, w.id, digest);
    await w.approve(w.brother, w.id, digest);

    // The wait is not over: the refusal names the failed requirement (R2.8).
    const early = await w.reveal(w.me, w.id, opened);
    expect(early.released.status).toBe(409);
    expect(failuresOf(early.released)).toContainEqual(expect.objectContaining({ requirement: 'wait' }));

    w.tick(3600e3);
    const { released, value } = await w.reveal(w.me, w.id, opened);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(value).toBe('4921');
    expect(released.body.releases.map((r) => r.holder)).toContain('time:clock');

    const rekeyed = await w.rekey(w.me, w.id, digest, { procedure, value: utf8ToBytes('4921'), version: 2 });
    expect(rekeyed.status, JSON.stringify(rekeyed.body)).toBe(200);
    expect(rekeyed.body.version).toBe(2);
  });

  it('refuses outside the window and on an exception day, naming time', async () => {
    const w = await world('2026-12-24T22:00:00Z'); // Thursday 16:00 in Chicago
    const opened = await w.openRequest(w.me, w.id);
    await w.approve(w.wife, w.id, opened.body.digest);
    await w.approve(w.brother, w.id, opened.body.digest);
    w.tick(3600e3); // 17:00: closed
    const evening = await w.reveal(w.me, w.id, opened);
    expect(failuresOf(evening.released)).toContainEqual(expect.objectContaining({ requirement: 'time', code: 'outside_time' }));
    w.set('2026-12-25T16:00:00Z'); // Christmas, an exception
    expect(failuresOf((await w.reveal(w.me, w.id, opened)).released)).toContainEqual(expect.objectContaining({ requirement: 'time' }));
    // Monday 10:00 is inside the window, but the request lapsed 72 hours after its wait.
    w.set('2026-12-28T16:00:00Z');
    expect((await w.reveal(w.me, w.id, opened)).released.body.error).toMatch(/expired/);
  });

  it('keeps the window in local time across a daylight-saving change (R4.1)', async () => {
    // 14:01 UTC is 08:01 in Chicago on Friday 12 March 2027, and 09:01 on Monday 15 March, after
    // the clocks go forward.
    for (const [day, ok] of [['2027-03-12', false], ['2027-03-15', true]]) {
      const w = await world(`${day}T13:00:00Z`);
      const opened = await w.openRequest(w.me, w.id);
      w.set(`${day}T14:01:00Z`);
      await w.approve(w.wife, w.id, opened.body.digest);
      await w.approve(w.brother, w.id, opened.body.digest);
      w.set(`${day}T14:30:00Z`);
      const out = await w.reveal(w.me, w.id, opened);
      if (ok) expect(out.value).toBe('4921');
      else expect(failuresOf(out.released)).toContainEqual(expect.objectContaining({ requirement: 'time' }));
    }
  });

  it('does not trust the vault clock: the witness judges the wait by its own (R2.10)', async () => {
    const w = await world();
    w.skew(4 * 60e3); // the vault's clock runs four minutes fast
    const opened = await w.openRequest(w.me, w.id);
    // The witness's receipt fixes when the request opened, not the vault's clock.
    expect(opened.body.request.opened_at).toBe(Math.floor(Date.parse('2026-12-07T16:00:00Z') / 1000));
    w.tick(60e3);
    await w.approve(w.wife, w.id, opened.body.digest);
    await w.approve(w.brother, w.id, opened.body.digest);
    w.set('2026-12-07T16:57:00Z');
    // The vault's clock says the hour is over; the witness's says three minutes remain.
    const refused = await w.reveal(w.me, w.id, opened);
    expect(refused.released.status).toBe(409);
    expect(refused.released.body.error).toMatch(/time witness/);
    expect(failuresOf(refused.released)).toContainEqual(expect.objectContaining({ requirement: 'wait' }));
    w.set('2026-12-07T17:00:30Z');
    expect((await w.reveal(w.me, w.id, opened)).value).toBe('4921');
  });

  it('honours a veto, and the rate limit, on the witness side too', async () => {
    const w = await world();
    const vetoed = await w.openRequest(w.me, w.id);
    const view = (await w.wife.call('GET', `/api/v1/secrets/${w.id}/requests/${vetoed.body.digest}`)).body;
    expect((await w.statement(w.wife, w.id, vetoed.body.digest, { typ: 'notjustme-veto/1', person: view.me })).body.state).toBe('vetoed');
    await w.me.call('POST', `/api/v1/secrets/${w.id}/requests/${vetoed.body.digest}/cancel`).catch(() => {});

    const first = await w.openRequest(w.me, w.id);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await w.approve(w.wife, w.id, first.body.digest);
    await w.approve(w.brother, w.id, first.body.digest);
    w.tick(3601e3);
    expect((await w.reveal(w.me, w.id, first)).value).toBe('4921');
    w.set('2026-12-07T21:00:00Z');
    const second = await w.openRequest(w.me, w.id);
    await w.approve(w.wife, w.id, second.body.digest);
    await w.approve(w.brother, w.id, second.body.digest);
    w.tick(3601e3);
    expect(failuresOf((await w.reveal(w.me, w.id, second)).released)).toContainEqual(expect.objectContaining({ requirement: 'rate' }));
  });

  it('fails closed when the witness cannot be reached', async () => {
    const w = await world();
    w.witness.setDown(true);
    const opened = await w.openRequest(w.me, w.id);
    expect(opened).toMatchObject({ status: 503, body: { code: 'witness_unavailable' } });
    expect((await w.me.call('GET', `/api/v1/secrets/${w.id}/requests`)).body.requests).toEqual([]);
  });
});
