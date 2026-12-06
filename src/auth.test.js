import { describe, expect, it } from 'vitest';
import { fakeDba } from '../test-utils/fake-dba.js';
import { ACCESS, authorize, dbaSettings, signsStatement, statementDigest, verifierFor } from './auth.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test' };
const URL_ = 'https://notjustme.us/api/v1/secrets';

async function setup(deviceOptions) {
  const dba = await fakeDba();
  const verifier = verifierFor(env, { fetch: dba.fetch });
  const device = await dba.device('acct_wife', deviceOptions);
  return { dba, verifier, device };
}

describe('authorize', () => {
  it('accepts a signed request and names the account and device', async () => {
    const { verifier, device } = await setup();
    const auth = await authorize(await device.request('GET', URL_), env, ACCESS.PERSON, verifier);
    expect(auth).toMatchObject({ ok: true, account: 'acct_wife', device: device.id });
  });
  it('refuses a request without a credential, and a replayed proof', async () => {
    const { verifier, device } = await setup();
    expect(await authorize(new Request(URL_), env, ACCESS.PERSON, verifier)).toMatchObject({ ok: false, status: 401, code: 'credential_required' });
    const request = await device.request('GET', URL_);
    expect((await authorize(request.clone(), env, ACCESS.PERSON, verifier)).ok).toBe(true);
    expect((await authorize(request, env, ACCESS.PERSON, verifier)).ok).toBe(false);
  });
  it('refuses a revoked device', async () => {
    const { dba, verifier, device } = await setup();
    dba.revoke(device);
    expect(await authorize(await device.request('GET', URL_), env, ACCESS.PERSON, verifier)).toMatchObject({ ok: false, code: 'revoked' });
  });
  it("checks the action against the credential's grants, in the environment's namespace", async () => {
    const { verifier, device } = await setup({ actions: ['notjustme:request'] });
    expect((await authorize(await device.request('POST', URL_), env, ACCESS.REQUEST, verifier)).ok).toBe(true);
    expect(await authorize(await device.request('POST', URL_), env, ACCESS.APPROVE, verifier)).toMatchObject({ ok: false, status: 403 });
    expect(dbaSettings({ ENVIRONMENT: 'staging' }).namespace).toBe('notjustme-staging');
  });
});

describe('statements signed by DPoP nonce', () => {
  it('binds the statement to the device key', async () => {
    const { verifier, device } = await setup();
    const payload = { typ: 'notjustme-answer/1', device: device.id, person: 'wife', answer: 'approve' };
    const auth = await authorize(await device.request('POST', URL_, { body: payload, nonce: statementDigest(payload) }), env, ACCESS.APPROVE, verifier);
    expect(signsStatement(auth, payload)).toBe(true);
    expect(signsStatement(auth, { ...payload, answer: 'deny' })).toBe(false);
    expect(signsStatement(auth, { ...payload, device: 'dev_other0000' })).toBe(false);
  });
});
