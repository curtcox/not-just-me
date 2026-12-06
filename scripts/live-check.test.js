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
  it('is up when health matches the environment, and records the commit', async () => {
    const entry = await checkEnvironment('staging', 'https://s', { fetcher: respond({ '/health': { ok: true, environment: 'staging' }, '/version': { git_sha: 'abc' } }), now });
    expect(entry).toMatchObject({ environment: 'staging', ok: true, status: 200, git_sha: 'abc' });
    expect(entry.ms).toBe(5);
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
