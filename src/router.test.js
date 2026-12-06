import { describe, expect, it } from 'vitest';
import worker from './index.js';
import { ROUTES, PUBLIC, findRoute, readBody } from './router.js';
import { ACCESS } from './auth.js';
import { VAULT_HANDLERS } from './vault/service.js';

const call = (path, env = {}, method = 'GET') => worker.fetch(new Request(`https://notjustme.us${path}`, { method }), env);

describe('routes', () => {
  it('declares access and an existing handler for every route', async () => {
    for (const route of ROUTES) {
      expect([PUBLIC, ...Object.values(ACCESS)], `${route.path} access`).toContain(route.access);
      const path = route.path.replace(':id', 'sec_00000000000000000000').replace(':digest', 'd');
      const response = await call(path, { DBA_ACCOUNT: 'acct_x', VAULT_HPKE_SECRET: '11'.repeat(32) }, route.method);
      // Unconfigured optional services answer 503 not_configured; nothing else may fail.
      if (response.status === 503) expect((await response.clone().json()).code, route.path).toBe('not_configured');
      else expect(response.status, route.path).toBeLessThan(500);
      // Without a DBA credential, only public routes answer.
      if (route.access !== PUBLIC) expect(response.status, route.path).toBe(401);
    }
  });

  it('answers HEAD for GET routes and 405 for other methods', () => {
    expect(findRoute('HEAD', '/health')?.route.handler).toBe('health');
    expect(findRoute('GET', '/api/v1/secrets/sec_1/requests/abc')).toMatchObject({ route: { handler: 'request-get' }, params: { id: 'sec_1', digest: 'abc' } });
    expect(Object.keys(VAULT_HANDLERS).every((h) => ROUTES.some((r) => r.handler === h))).toBe(true);
    return call('/health', {}, 'POST').then((r) => expect(r.status).toBe(405));
  });
});

describe('health and version', () => {
  it('reports the environment and deployed commit', async () => {
    expect(await (await call('/health', { ENVIRONMENT: 'staging' })).json()).toEqual({ ok: true, service: 'not-just-me', environment: 'staging' });
    const version = await (await call('/version', { ENVIRONMENT: 'production', GIT_SHA: 'abc123' })).json();
    expect(version).toMatchObject({ environment: 'production', git_sha: 'abc123' });
  });

  it('is never cached', async () => {
    expect((await call('/health')).headers.get('cache-control')).toBe('no-store');
  });
});

describe('DBA domain verification', () => {
  it('publishes the configured DBA account', async () => {
    const response = await call('/.well-known/devicebasedauth.json', { DBA_ACCOUNT: 'acct_123' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ account: 'acct_123' });
  });

  it('is 404 until an account is configured', async () => {
    const response = await call('/.well-known/devicebasedauth.json');
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('not_configured');
  });
});

it('says when the vault key is not configured', async () => {
  const response = await call('/api/v1/config');
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe('not_configured');
});

it('returns JSON 404 for unknown paths', async () => {
  const response = await call('/nope');
  expect(response.status).toBe(404);
  expect((await response.json()).code).toBe('not_found');
});

describe('request bodies', () => {
  it('counts bytes, not characters, and stops a body with no length at the limit', async () => {
    const post = (body) => new Request('https://notjustme.us/x', { method: 'POST', body, duplex: 'half' });
    expect(await readBody(post(JSON.stringify({ a: 'é' })), 11)).toEqual({ a: 'é' });
    await expect(readBody(post(JSON.stringify({ a: 'éé' })), 11)).rejects.toMatchObject({ code: 'too_large' });
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024)); } });
    await expect(readBody(post(stream), 4096)).rejects.toMatchObject({ code: 'too_large' });
    expect(await readBody(post(''), 10)).toBeUndefined();
    await expect(readBody(post('{nope'), 10)).rejects.toMatchObject({ code: 'bad_json' });
  });
});

describe('app link files (PL6)', () => {
  const get = (path, env) => worker.fetch(new Request(`https://notjustme.us${path}`), env, { waitUntil: () => {} });
  it('are 404 until the apps are configured', async () => {
    expect((await get('/.well-known/apple-app-site-association', {})).status).toBe(404);
    expect((await get('/.well-known/assetlinks.json', {})).status).toBe(404);
  });
  it('name the apps once configured', async () => {
    const env = { APPLE_APP_IDS: 'ABCDE12345.us.notjustme.app', ANDROID_PACKAGE: 'us.notjustme.app', ANDROID_CERT_SHA256: 'AA:BB, CC:DD' };
    const apple = await get('/.well-known/apple-app-site-association', env);
    expect(apple.headers.get('content-type')).toContain('application/json');
    expect(await apple.json()).toMatchObject({ applinks: { details: [{ appIDs: ['ABCDE12345.us.notjustme.app'], components: [{ '/': '/app/*' }] }] } });
    expect((await (await get('/.well-known/assetlinks.json', env)).json())[0].target).toEqual({ namespace: 'android_app', package_name: 'us.notjustme.app', sha256_cert_fingerprints: ['AA:BB', 'CC:DD'] });
  });
});
