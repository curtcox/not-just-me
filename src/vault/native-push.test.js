// Notices to the native apps through FCM's HTTP v1 API (STATUS M1, spec/native.md §3), against a
// fake Google that checks the service account's signed token request.
import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { unb64u } from '../../vendor/dba-verify/src/jose.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { cleanNativeToken, fcmMessage, sendNativeNotice } from './native-push.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };
const token = (tail) => `${'a'.repeat(140)}:${tail}`;

/** A Google service account key, and a fake of Google's token endpoint and FCM. */
async function fakeGoogle({ gone = [] } = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
  const account = JSON.stringify({ type: 'service_account', project_id: 'njm-test', client_email: 'push@njm-test.iam.gserviceaccount.com', private_key: pem });
  const sent = [];
  let tokens = 0;
  const fetch = async (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const [header, payload, signature] = assertion.split('.');
      const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, unb64u(signature), new TextEncoder().encode(`${header}.${payload}`));
      const claims = JSON.parse(new TextDecoder().decode(unb64u(payload)));
      if (!valid || claims.iss !== 'push@njm-test.iam.gserviceaccount.com' || claims.scope !== 'https://www.googleapis.com/auth/firebase.messaging') return Response.json({ error: 'invalid_grant' }, { status: 400 });
      tokens += 1;
      return Response.json({ access_token: `ya29.token${tokens}`, expires_in: 3599 });
    }
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/njm-test/messages:send');
    expect(init.headers.authorization).toMatch(/^Bearer ya29\.token/);
    const body = JSON.parse(init.body);
    sent.push(body.message);
    if (gone.some((g) => body.message.token.endsWith(g))) return Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 });
    return Response.json({ name: 'projects/njm-test/messages/1' });
  };
  return { account, fetch, sent, tokens: () => tokens };
}

describe('native push', () => {
  it('accepts only FCM registration tokens from the two apps', () => {
    expect(cleanNativeToken({ platform: 'ios', token: token('x') })).toMatchObject({ native: 'fcm', platform: 'ios' });
    for (const bad of [{ platform: 'web', token: token('x') }, { platform: 'android', token: 'short' }, { platform: 'android', token: `${token('x')}/../` }, null]) {
      expect(() => cleanNativeToken(bad)).toThrow(/native must be/);
    }
  });

  it('signs in as the service account once, and sends each notice to FCM', async () => {
    const google = await fakeGoogle();
    const env = { FCM_SERVICE_ACCOUNT: google.account, PUSH_FETCH: google.fetch };
    const msg = { title: 'Not Just Me', body: 'Ann asks to use Bank PIN', url: '/app/#/s/sec_1/r/abc', tag: 'opened:/app/#/s/sec_1/r/abc' };
    expect(await sendNativeNotice(env, { token: token('one') }, msg)).toEqual({ ok: true, status: 200, gone: false });
    expect(await sendNativeNotice(env, { token: token('two') }, msg)).toMatchObject({ ok: true });
    expect(google.tokens()).toBe(1);
    expect(google.sent[0]).toEqual(fcmMessage(token('one'), msg).message);
    expect(google.sent[0]).toMatchObject({ notification: { body: 'Ann asks to use Bank PIN' }, data: { url: '/app/#/s/sec_1/r/abc' }, android: { priority: 'high' } });
    expect(await sendNativeNotice({}, { token: token('x') }, msg)).toMatchObject({ ok: false, error: 'push_unavailable' });
  });

  it('notifies custodians on their phones, and drops an app that was uninstalled', async () => {
    const google = await fakeGoogle({ gone: ['gone'] });
    const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), FCM_SERVICE_ACCOUNT: google.account, PUSH_FETCH: google.fetch };
    const dba = await fakeDba();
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
    const w = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier: verifierFor(env, { fetch: dba.fetch }), deps, ctx: { waitUntil: (p) => pending.push(p) } }), audience: 'notjustme.us' });
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    expect((await w.call(wife.device, 'POST', '/api/v1/me/push', { body: { native: { platform: 'ios', token: token('wife') } } })).status).toBe(200);
    await w.call(brother.device, 'POST', '/api/v1/me/push', { body: { native: { platform: 'android', token: token('gone') } } });
    expect((await w.call(brother.device, 'POST', '/api/v1/me/push', { body: { native: { platform: 'android', token: 'x' } } })).body.code).toBe('invalid_token');

    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    await w.openRequest(me, id, { purpose: 'Something private' });
    await Promise.all(pending.splice(0));
    expect(google.sent.map((m) => m.token)).toEqual([token('wife'), token('gone')]);
    expect(JSON.stringify(google.sent)).not.toContain('Something private');
    const entries = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.filter((e) => e.kind.startsWith('notice.'));
    expect(entries.map((e) => [e.kind, e.body.person])).toEqual([['notice.delivered', 'wife'], ['notice.failed', 'brother']]);
    expect((await w.call(brother.device, 'GET', '/api/v1/me')).body.subscriptions).toEqual([]);
  });
});
