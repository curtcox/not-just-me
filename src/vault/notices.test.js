import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { pushBrowser, pushService } from '../../test-utils/push.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { message } from './notices.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };

async function world() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const push = pushService((url) => (url.includes('gone') ? 410 : 201));
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), PUSH_VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), PUSH_FETCH: push.fetch };
  const dba = await fakeDba();
  const verifier = verifierFor(env, { fetch: dba.fetch });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => Date.now(), audience: 'notjustme.us', vault, witness: witnessClient({}) }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    vault,
    witness: witnessClient({}),
  };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps, ctx }), audience: 'notjustme.us' });
  return { ...client, push, settle: () => Promise.all(pending.splice(0)) };
}

describe('notices', () => {
  it('pushes encrypted notices to custodians and records each delivery', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    const browser = await pushBrowser();
    expect((await w.call(wife.device, 'POST', '/api/v1/me/push', { body: { subscription: browser.subscription } })).status).toBe(200);
    const gone = await pushBrowser('https://fcm.googleapis.com/fcm/send/gone');
    await w.call(brother.device, 'POST', '/api/v1/me/push', { body: { subscription: gone.subscription } });
    expect((await w.call(brother.device, 'POST', '/api/v1/me/push', { body: { subscription: { endpoint: 'https://evil.example/x', keys: browser.subscription.keys } } })).body.code).toBe('invalid_subscription');

    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    const opened = await w.openRequest(me, id, { purpose: 'Something private' });
    await w.settle();

    expect(w.push.sent.map((s) => s.url)).toEqual([browser.subscription.endpoint, gone.subscription.endpoint]);
    const delivered = await browser.decrypt(await new Response(w.push.sent[0].init.body).arrayBuffer());
    expect(delivered).toMatchObject({ body: 'Me asks to use Bank PIN', url: `/app/#/s/${id}/r/${opened.body.digest}` });
    expect(JSON.stringify(delivered)).not.toContain('Something private');

    const entries = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.filter((e) => e.kind.startsWith('notice.'));
    expect(entries.map((e) => [e.kind, e.body.person, e.body.sent, e.body.failed])).toEqual([['notice.delivered', 'wife', 1, 0], ['notice.failed', 'brother', 0, 1]]);
    // The gone subscription was dropped.
    expect((await w.call(brother.device, 'GET', '/api/v1/me')).body.subscriptions).toEqual([]);

    await w.approve(wife, id, opened.body.digest);
    await w.approve(brother, id, opened.body.digest);
    await w.settle();
    const last = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.at(-1);
    expect(last).toMatchObject({ kind: 'notice.failed', body: { person: 'me', event: 'ready', reason: 'no_browser' } });
  });

  it('keeps lock-screen text short and free of control characters', () => {
    const m = message('opened', { label: 'Bank‮PIN', requester: 'Me', kind: 'reveal' }, '/app/#/x');
    expect(m.body).toBe('Me asks to use BankPIN');
    expect(message('released', { label: 'X', requester: 'Wife', kind: 'reveal' }, '/u').body).toBe('Wife used X');
  });
});
