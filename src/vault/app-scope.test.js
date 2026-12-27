// task K1 and K3: an app's DBA credential, limited to chosen secrets through devicebasedauth.org's frame,
// may only ask for drills on those secrets and follow or cancel them. Preflight lets the frame call at all.
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import { generateKeyPair, requestDigest } from '../../packages/core/index.js';
import { verifierFor } from '../auth.js';
import { CORS_HEADERS, handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
const procedure = { format: 'notjustme-procedure/1', id: 'everyday', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };

async function world() {
  let clock = Date.parse('2026-12-07T16:00:00Z');
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env), witness = localWitness({ verifier, now: () => clock });
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witness.client }),
    person: (account) => new PersonRecord(store(`p:${account}`)), vault, witness: witness.client,
  };
  const transport = (request) => handle(request, env, { verifier, deps });
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport, audience: 'notjustme.us', now: seconds });
  const me = await client.person('acct_me', 'Me'), wife = await client.person('acct_wife', 'Wife'), brother = await client.person('acct_brother', 'Brother');
  const a = await client.createSecret(me, { wife, brother }, { procedure, value: '4921' });
  const b = await client.createSecret(me, { wife, brother }, { procedure, value: '1234', label: 'Other' });
  const app = async (options) => {
    const device = await dba.device('acct_me', options);
    return (method, path, body, headers) => client.call(device, method, path, { body, headers });
  };
  return { a: a.id, b: b.id, wife, app };
}
const drill = (kind = 'drill') => ({ kind, purpose: 'Quarterly drill', ephemeral_key: bytesToHex(generateKeyPair().publicKey) });

describe('app credentials scoped to secrets (K3)', () => {
  it('ask for drills on granted secrets only, follow and cancel them, and reach nothing else', async () => {
    const w = await world();
    const call = await w.app({ actions: ['notjustme:request'], resources: [`secret:${w.a}`] });
    const opened = await call('POST', `/api/v1/secrets/${w.a}/requests`, drill());
    expect(opened).toMatchObject({ status: 200, body: { state: 'open', request: { kind: 'drill' } } });
    const digest = opened.body.digest;
    expect((await call('GET', `/api/v1/secrets/${w.a}/requests`)).body.requests.map((r) => r.digest)).toContain(digest);
    expect((await call('GET', `/api/v1/secrets/${w.a}/requests/${digest}`)).status).toBe(200);
    expect(await call('POST', `/api/v1/secrets/${w.a}/requests`, drill('reveal'))).toMatchObject({ status: 403, body: { code: 'app_drill_only' } });
    for (const [method, path, body] of [
      ['POST', `/api/v1/secrets/${w.b}/requests`, drill()], ['GET', `/api/v1/secrets/${w.b}/requests`],
      ['GET', '/api/v1/me'], ['PUT', '/api/v1/me', { name: 'App' }], ['GET', '/api/v1/me/billing'], ['POST', '/api/v1/secrets', { label: 'x', person: 'me' }],
      ['GET', `/api/v1/secrets/${w.a}`], ['GET', `/api/v1/secrets/${w.a}/audit`], ['GET', `/api/v1/secrets/${w.a}/documents`],
      ['POST', `/api/v1/secrets/${w.a}/checkin`, {}], ['POST', `/api/v1/secrets/${w.a}/requests/${digest}/release`, {}],
    ]) expect((await call(method, path, body)).body.code, `${method} ${path}`).toBe('resource_not_granted');
    expect((await call('POST', `/api/v1/secrets/${w.a}/requests/${digest}/cancel`)).body.state).toBe('cancelled');
  });

  it('a grant without resources keeps its meaning; a wildcard pattern covers matching secrets', async () => {
    const w = await world();
    const whole = await w.app({ actions: ['notjustme:request'] });
    expect((await whole('POST', `/api/v1/secrets/${w.b}/requests`, drill('reveal'))).status).toBe(200);
    expect((await whole('GET', '/api/v1/me')).status).toBe(200);
    const pattern = await w.app({ actions: ['notjustme:request'], resources: ['secret:sec_*'] });
    expect((await pattern('POST', `/api/v1/secrets/${w.b}/requests`, drill())).status).toBe(200);
    expect((await pattern('GET', '/api/v1/me')).body.code).toBe('resource_not_granted');
  });
});

describe('verified app origin (K2)', () => {
  it('shows the opening credential origin to another custodian and records it in the audit chain', async () => {
    const w = await world();
    const requestedBy = 'https://pages.hashbin.page';
    const call = await w.app({ actions: ['notjustme:request'], resources: [`secret:${w.a}`], requestedBy });
    const secret = `/api/v1/secrets/${w.a}`;
    const opened = await call('POST', `${secret}/requests`, { ...drill(), requested_by: 'https://body.example' }, { Origin: 'https://header.example' });
    expect(opened).toMatchObject({ status: 200, body: { requested_by: requestedBy } });
    const { digest } = opened.body;
    const view = await w.wife.call('GET', `${secret}/requests/${digest}`);
    expect(view).toMatchObject({ status: 200, body: { requested_by: requestedBy, me: 'wife' } });
    expect(view.body.request).not.toHaveProperty('requested_by');
    expect(requestDigest(view.body.request)).toBe(digest);
    const audit = await w.wife.call('GET', `${secret}/audit`);
    expect(audit.body.entries).toContainEqual(expect.objectContaining({ kind: 'request.opened', body: expect.objectContaining({ digest, requester: 'me', purpose: 'Quarterly drill', requested_by: requestedBy }) }));
  });

  it.each([undefined, 'https://pages.hashbin.page/path', 'http://pages.hashbin.page', 'null'])(
    'omits attribution without a valid signed origin (%s)', async (requestedBy) => {
      const w = await world();
      const call = await w.app({ actions: ['notjustme:request'], resources: [`secret:${w.a}`], requestedBy });
      const secret = `/api/v1/secrets/${w.a}`;
      const opened = await call('POST', `${secret}/requests`, { ...drill(), requested_by: 'https://body.example' }, { Origin: 'https://header.example' });
      expect(opened.status).toBe(200);
      const view = await w.wife.call('GET', `${secret}/requests/${opened.body.digest}`);
      expect(view.status).toBe(200);
      expect(view.body).not.toHaveProperty('requested_by');
      const audit = await w.wife.call('GET', `${secret}/audit`);
      expect(audit.body.entries.find((entry) => entry.kind === 'request.opened').body).not.toHaveProperty('requested_by');
    },
  );
});

describe('CORS preflight (K1)', () => {
  it('lets devicebasedauth.org send signed requests to API routes, and nothing else changes', async () => {
    const preflight = (path) => handle(new Request(`https://notjustme.us${path}`, { method: 'OPTIONS', headers: { origin: 'https://devicebasedauth.org', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, dpop, content-type' } }), env);
    const response = await preflight('/api/v1/secrets/sec_00000000000000000000/requests');
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods').split(', ').sort()).toEqual(['GET', 'POST']);
    expect(response.headers.get('access-control-allow-headers').split(', ')).toEqual(CORS_HEADERS);
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect((await preflight('/api/v1/nope')).status).toBe(404);
    expect((await preflight('/health')).status).toBe(404);
  });
});
