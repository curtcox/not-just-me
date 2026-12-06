import { describe, expect, it } from 'vitest';
import worker from './index.js';
import { ROUTES, PUBLIC, findRoute } from './router.js';

const call = (path, env = {}, method = 'GET') => worker.fetch(new Request(`https://notjustme.us${path}`, { method }), env);

describe('routes', () => {
  it('declares access and an existing handler for every route', async () => {
    for (const route of ROUTES) {
      expect([PUBLIC], `${route.path} access`).toContain(route.access);
      const response = await call(route.path, { DBA_ACCOUNT: 'acct_x' }, route.method);
      expect(response.status, route.path).toBeLessThan(500);
    }
  });

  it('answers HEAD for GET routes and 405 for other methods', () => {
    expect(findRoute('HEAD', '/health')?.handler).toBe('health');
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

it('returns JSON 404 for unknown paths', async () => {
  const response = await call('/nope');
  expect(response.status).toBe(404);
  expect((await response.json()).code).toBe('not_found');
});
