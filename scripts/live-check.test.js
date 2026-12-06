import { describe, expect, it } from 'vitest';
import { checkEnvironment } from './live-check.mjs';

const respond = (routes) => async (url) => {
  const body = routes[new URL(url).pathname];
  if (body instanceof Error) throw body;
  return body === undefined ? new Response('no', { status: 404 }) : Response.json(body);
};
let clock = 1_000;
const now = () => (clock += 5);

describe('checkEnvironment', () => {
  it('is up when health matches the environment, and records the commit and what else fails', async () => {
    const entry = await checkEnvironment('staging', 'https://s', { fetcher: respond({ '/health': { ok: true, environment: 'staging' }, '/version': { git_sha: 'abc' } }), now });
    expect(entry).toMatchObject({ environment: 'staging', up: true, ok: false, status: 200, git_sha: 'abc', failed: ['config', 'witness configured', 'app page', 'dba domain file'] });
    expect(entry.ms).toBe(5);
  });

  it('is green when the config, the witness, the app page and the domain file all check out', async () => {
    const routes = {
      '/health': { ok: true, environment: 'production' }, '/version': { git_sha: 'abc' },
      '/api/v1/config': { environment: 'production', vault: { key_id: 'vault_0123456789abcdef' }, witnesses: [{ id: 'clock', url: 'https://w' }] },
      '/.well-known/devicebasedauth.json': { account: 'acct_owner' },
    };
    const fetcher = async (url) => {
      const { origin, pathname } = new URL(url);
      if (origin === 'https://w') return Response.json({ ok: true });
      if (pathname === '/app/') return new Response('<html>', { headers: { 'content-security-policy': "default-src 'self'" } });
      return routes[pathname] ? Response.json(routes[pathname]) : new Response('no', { status: 404 });
    };
    expect(await checkEnvironment('production', 'https://p', { fetcher, now })).toMatchObject({ up: true, ok: true, failed: [] });
    const witnessDown = async (url) => (new URL(url).origin === 'https://w' ? new Response('down', { status: 503 }) : fetcher(url));
    expect(await checkEnvironment('production', 'https://p', { fetcher: witnessDown, now })).toMatchObject({ ok: false, failed: ['witness clock'] });
  });

  it('is down when health names another environment', async () => {
    const entry = await checkEnvironment('production', 'https://p', { fetcher: respond({ '/health': { ok: true, environment: 'staging' } }), now });
    expect(entry).toMatchObject({ ok: false, error: 'unexpected health response' });
  });

  it('records HTTP errors and network failures without throwing', async () => {
    expect(await checkEnvironment('production', 'https://p', { fetcher: respond({}), now })).toMatchObject({ ok: false, status: 404 });
    const failed = await checkEnvironment('production', 'https://p', { fetcher: respond({ '/health': new Error('getaddrinfo ENOTFOUND') }), now });
    expect(failed).toMatchObject({ ok: false, status: 0, error: 'getaddrinfo ENOTFOUND' });
  });
});
