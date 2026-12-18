// Check-in reminders for dead man's switches (task W3): a week and a day before the switch fires,
// the watched person is reminded by push; a check-in starts the count again. Real DBA credentials
// from a fake issuer, records over memory storage, a fake push service.
import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { pushBrowser, pushService } from '../../test-utils/push.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { ReminderRecord, reminderMessage, runReminders } from './reminders.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const DAY = 86400e3;
const HOUR = 3600e3;
const watched = { format: 'notjustme-procedure/1', id: 'will', require: { person: 'wife' }, liveness: { person: 'me', after_days: 30 } };
const { liveness: _none, ...unwatched } = watched;

async function world() {
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const seconds = () => Math.floor(clock / 1000);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const push = pushService();
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), PUSH_VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), PUSH_FETCH: push.fetch };
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witnessClient({}) }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    reminders: () => new ReminderRecord(store('reminders')),
    vault,
    witness: witnessClient({}),
  };
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds });
  const me = await client.person('acct_me', 'Me');
  const wife = await client.person('acct_wife', 'Wife');
  const browser = await pushBrowser();
  await me.call('POST', '/api/v1/me/push', { body: { subscription: browser.subscription } });
  const other = await pushBrowser('https://fcm.googleapis.com/fcm/send/wife');
  await wife.call('POST', '/api/v1/me/push', { body: { subscription: other.subscription } });
  /** Moves the clock; DBA credentials last a day, so devices sign in again. */
  const later = async (ms) => {
    clock += ms;
    for (const p of [me, wife]) {
      p.device = await dba.device(p.account);
      p.call = (...args) => client.call(p.device, ...args);
    }
  };
  return { ...client, env, deps, push, browser, me, wife, later, run: () => runReminders(env, deps, clock), now: () => clock };
}

describe("check-in reminders for dead man's switches (W3)", () => {
  it('reminds the watched person a week and a day before, and starts again after a check-in', async () => {
    const w = await world();
    const { id } = await w.createSecret(w.me, { wife: w.wife }, { procedure: watched, value: 'the will is in the desk' });
    const created = w.now();
    expect(await w.deps.reminders().entry(id)).toMatchObject({ person: 'me', account: 'acct_me', due_at: created + 30 * DAY, sent: [] });

    await w.later(22 * DAY);
    expect(await w.run()).toEqual([]);
    await w.later(DAY + HOUR);
    expect(await w.run()).toEqual([{ secret: id, days: 7, sent: 1 }]);
    // Only the watched person hears, and the notice says only the label and how to stop it.
    expect(w.push.sent.map((s) => s.url)).toEqual([w.browser.subscription.endpoint]);
    const delivered = await w.browser.decrypt(await new Response(w.push.sent[0].init.body).arrayBuffer());
    expect(delivered).toEqual(reminderMessage('Bank PIN', 7, id));
    expect(delivered.body).toMatch(/within 7 days/);
    expect(await w.run()).toEqual([]);

    await w.later(6 * DAY);
    expect(await w.run()).toEqual([{ secret: id, days: 1, sent: 1 }]);
    const audit = (await w.me.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries;
    expect(audit.filter((e) => e.kind === 'notice.delivered' && e.body.event === 'checkin_reminder').map((e) => e.body.days)).toEqual([7, 1]);

    // "I'm well": the switch is 30 days away again, and so are its reminders.
    await w.later(12 * HOUR);
    expect((await w.me.call('POST', `/api/v1/secrets/${id}/checkin`)).status).toBe(200);
    expect(await w.deps.reminders().entry(id)).toMatchObject({ due_at: w.now() + 30 * DAY, sent: [] });
    expect(await w.run()).toEqual([]);
  });

  it('sends only the most urgent reminder once several are due, and none once the switch has fired', async () => {
    const w = await world();
    const { id } = await w.createSecret(w.me, { wife: w.wife }, { procedure: watched, value: 'v' });
    await w.later(29 * DAY + HOUR);
    expect(await w.run()).toEqual([{ secret: id, days: 1, sent: 1 }]);
    expect(await w.run()).toEqual([]);
    await w.later(DAY);
    expect(await w.run()).toEqual([]);
  });

  it('does not track secrets without a switch, and drops one whose switch is removed', async () => {
    const w = await world();
    const plain = await w.createSecret(w.me, { wife: w.wife }, { procedure: unwatched, value: 'v', label: 'Plain' });
    expect(await w.deps.reminders().entry(plain.id)).toBeNull();
    const { id } = await w.createSecret(w.me, { wife: w.wife }, { procedure: watched, value: 'v', label: 'Will' });
    expect(await w.deps.reminders().entry(id)).not.toBeNull();
    // Removing the switch is a change judged under it, so only once it has fired, and as a weakening
    // after 7 announced days.
    await w.later(31 * DAY);
    const change = await w.proposeChange(w.wife, id, { ...unwatched, require: { all: [{ person: 'wife' }, { person: 'me' }] } });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    await w.approve(w.me, id, change.body.digest);
    await w.later(7 * DAY + HOUR);
    const applied = await w.reshare(w.wife, id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(await w.deps.reminders().entry(id)).toBeNull();
  });

  it('records a reminder that could not be delivered, and does not retry it every hour', async () => {
    const w = await world();
    const { id } = await w.createSecret(w.me, { wife: w.wife }, { procedure: watched, value: 'v' });
    const profile = await w.deps.person('acct_me').profile('acct_me');
    for (const s of profile.subscriptions) await w.deps.person('acct_me').removeSubscription('acct_me', s.id);
    await w.later(23 * DAY + HOUR);
    expect(await w.run()).toEqual([{ secret: id, days: 7, sent: 0 }]);
    const audit = (await w.me.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries;
    expect(audit.find((e) => e.kind === 'notice.failed')?.body).toMatchObject({ event: 'checkin_reminder', person: 'me', reason: 'no_browser' });
    await w.later(HOUR);
    expect(await w.run()).toEqual([]);
  });

  it('reminds by email too, once the person has confirmed an address', async () => {
    const w = await world();
    const mail = [];
    Object.assign(w.env, { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDTEST', SES_SECRET_ACCESS_KEY: 's', EMAIL_FROM: 'notices@notjustme.us', EMAIL_FETCH: async (url, init) => { mail.push(JSON.parse(init.body).Content.Simple); return new Response('{}'); } });
    await w.me.call('POST', '/api/v1/me/email', { body: { address: 'me@example.com' } });
    await w.me.call('POST', '/api/v1/me/email/confirm', { body: { code: mail[0].Subject.Data.match(/\d{6}/)[0] } });
    const { id } = await w.createSecret(w.me, { wife: w.wife }, { procedure: watched, value: 'v' });
    await w.later(23 * DAY + HOUR);
    expect(await w.run()).toEqual([{ secret: id, days: 7, sent: 2 }]);
    expect(mail.at(-1).Subject.Data).toMatch(/^Time to check in: “Bank PIN” can be used by others/);
    expect(mail.at(-1).Body.Text.Data).toContain(`https://notjustme.us/app/#/s/${id}`);
  });
});
