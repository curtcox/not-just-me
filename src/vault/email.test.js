// Notices by email (task V3): SES requests signed with SigV4, an address confirmed by a code, and
// notices sent to it, priced apart from push.
import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { verifierFor } from '../auth.js';
import { world as vaultWorld } from '../../test-utils/vault-world.js';
import { handle } from '../router.js';
import { PRICES } from './billing.js';
import { cleanEmailAddress, emailLine, noticeEmail, signAwsV4 } from './email.js';
import { MemoryStorage } from './memory-storage.js';
import { CODES_A_DAY } from './person-email.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const SES = { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDTEST', SES_SECRET_ACCESS_KEY: 'secret', EMAIL_FROM: 'notices@notjustme.us' };
const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };

/** A world whose SES records what it is asked to send, answering with `status`. */
async function world(extra = {}) {
  const mail = [];
  const status = { value: 200 };
  const EMAIL_FETCH = async (url, init) => {
    const body = JSON.parse(init.body);
    mail.push({ url, init, to: body.Destination.ToAddresses[0], subject: body.Content.Simple.Subject.Data, text: body.Content.Simple.Body.Text.Data });
    return new Response('{}', { status: status.value });
  };
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), ...SES, EMAIL_FETCH, ...extra };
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
  return { ...client, env, deps, mail, status, settle: () => Promise.all(pending.splice(0)) };
}

/** Adds and confirms an address for `who`, reading the code from the email. */
async function confirmed(w, who, address) {
  expect((await w.call(who.device, 'POST', '/api/v1/me/email', { body: { address } })).body).toEqual({ pending: address });
  const code = w.mail.at(-1).subject.match(/\d{6}/)[0];
  return w.call(who.device, 'POST', '/api/v1/me/email/confirm', { body: { code } });
}

describe('signing for SES', () => {
  it('matches the AWS Signature Version 4 test suite', async () => {
    const base = { region: 'us-east-1', service: 'service', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: Date.parse('2015-08-30T12:36:00Z') };
    const sig = async (method, url) => (await signAwsV4({ ...base, method, url })).authorization.split('Signature=')[1];
    expect(await sig('GET', 'https://example.amazonaws.com/')).toBe('5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    expect(await sig('POST', 'https://example.amazonaws.com/')).toBe('5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b');
    expect(await sig('GET', 'https://example.amazonaws.com/?Param2=value2&Param1=value1')).toBe('b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500');
  });

  it('takes one plain mailbox, and keeps subjects on one line', () => {
    expect(cleanEmailAddress(' a.b+c@example.co.uk ')).toBe('a.b+c@example.co.uk');
    for (const bad of ['a@b', 'a b@example.com', 'a@example.com, b@example.com', 'A <a@example.com>', 'a@example.com\r\nBcc: x@y.z', 42, null]) expect(cleanEmailAddress(bad)).toBeNull();
    expect(emailLine('Bank\r\nBcc: x@y.z ‮')).toBe('Bank Bcc: x@y.z');
    const mail = noticeEmail({}, { title: 'Not Just Me', body: 'Me asks to use Bank PIN', url: '/app/#/s/x' });
    expect(mail.subject).toBe('Me asks to use Bank PIN');
    expect(mail.text).toContain('Open: https://notjustme.us/app/#/s/x');
  });
});

describe('an address for notices', () => {
  it('is used only once the code sent to it is typed back', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    expect((await w.call(me.device, 'GET', '/api/v1/me')).body).toMatchObject({ email: null, email_available: true });
    expect((await w.call(me.device, 'POST', '/api/v1/me/email', { body: { address: 'not an address' } })).body.code).toBe('bad_address');
    await w.call(me.device, 'POST', '/api/v1/me/email', { body: { address: 'me@example.com' } });
    expect(w.mail[0]).toMatchObject({ url: 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails', to: 'me@example.com' });
    expect(w.mail[0].init.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/us-east-1\/ses\/aws4_request, /);
    // The person sees what is pending, never the code or its hash.
    const me1 = (await w.call(me.device, 'GET', '/api/v1/me')).body;
    expect([me1.email, me1.email_pending]).toEqual([null, 'me@example.com']);
    const exported = JSON.stringify((await w.call(me.device, 'GET', '/api/v1/me/export')).body);
    expect(exported).not.toMatch(/hash|email_codes/);
    expect((await w.call(me.device, 'POST', '/api/v1/me/email/confirm', { body: { code: 'nope' } })).body.code).toBe('wrong_code');
    const code = w.mail[0].subject.match(/\d{6}/)[0];
    expect((await w.call(me.device, 'POST', '/api/v1/me/email/confirm', { body: { code } })).body).toEqual({ address: 'me@example.com', confirmed: true });
    expect((await w.call(me.device, 'GET', '/api/v1/me')).body.email).toEqual({ address: 'me@example.com', confirmed: true });
    expect((await w.call(me.device, 'DELETE', '/api/v1/me/email')).status).toBe(200);
    expect((await w.call(me.device, 'GET', '/api/v1/me')).body.email).toBe(null);
  });

  it('gives a few tries and a few codes a day, and is not offered without SES', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    await w.call(me.device, 'POST', '/api/v1/me/email', { body: { address: 'me@example.com' } });
    for (let i = 0; i < 5; i += 1) await w.call(me.device, 'POST', '/api/v1/me/email/confirm', { body: { code: 'x' } });
    const code = w.mail[0].subject.match(/\d{6}/)[0];
    expect((await w.call(me.device, 'POST', '/api/v1/me/email/confirm', { body: { code } })).body.code).toBe('no_code');
    for (let i = 1; i < CODES_A_DAY; i += 1) await w.call(me.device, 'POST', '/api/v1/me/email', { body: { address: 'me@example.com' } });
    expect((await w.call(me.device, 'POST', '/api/v1/me/email', { body: { address: 'me@example.com' } })).body.code).toBe('too_many_codes');
    w.status.value = 400;
    const other = await w.person('acct_other', 'Other');
    expect((await w.call(other.device, 'POST', '/api/v1/me/email', { body: { address: 'bad@example.com' } })).body.code).toBe('email_failed');

    const off = await world({ EMAIL_PROVIDER: undefined });
    const you = await off.person('acct_you', 'You');
    expect((await off.call(you.device, 'GET', '/api/v1/me')).body.email_available).toBe(false);
    expect((await off.call(you.device, 'POST', '/api/v1/me/email', { body: { address: 'you@example.com' } })).status).toBe(503);
  });
});

describe('notices by email', () => {
  it('sends each notice to confirmed addresses, records it, and charges it apart', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    await confirmed(w, wife, 'wife@example.com');
    await w.call(brother.device, 'POST', '/api/v1/me/email', { body: { address: 'brother@example.com' } }); // never confirmed
    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    w.mail.length = 0;
    const opened = await w.openRequest(me, id, { purpose: 'Something private' });
    await w.settle();
    expect(w.mail.map((m) => m.to)).toEqual(['wife@example.com']);
    expect(w.mail[0].subject).toBe('Me asks to use Bank PIN');
    expect(w.mail[0].text).toContain(`https://notjustme.us/app/#/s/${id}/r/${opened.body.digest}`);
    expect(w.mail[0].text).not.toContain('Something private');
    const entries = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.filter((e) => e.kind.startsWith('notice.'));
    expect(entries.map((e) => [e.kind, e.body.person, e.body.sent, e.body.email])).toEqual([['notice.delivered', 'wife', 1, true], ['notice.failed', 'brother', 0, undefined]]);
    expect(JSON.stringify(entries)).not.toContain('@example.com');
  });

  it('records an email that failed', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    await confirmed(w, wife, 'wife@example.com');
    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    w.status.value = 500;
    await w.openRequest(me, id);
    await w.settle();
    const failed = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.find((e) => e.kind.startsWith('notice.') && e.body.person === 'wife');
    expect(failed).toMatchObject({ kind: 'notice.failed', body: { sent: 0, failed: 1, email: false, statuses: [500] } });
  });

  it('charges each email to the secret\'s owner, apart from push', async () => {
    const w = await vaultWorld(undefined, new Date(Math.floor(Date.now() / 1000) * 1000).toISOString());
    const mail = [];
    Object.assign(w.env, { BILLING: 'on', ...SES, EMAIL_FETCH: async (url, init) => { mail.push(JSON.parse(init.body)); return new Response('{}'); } });
    w.tally.fund('acct_me', 1_000_000);
    await w.p.wife.call('POST', '/api/v1/me/email', { body: { address: 'wife@example.com' } });
    const code = mail[0].Content.Simple.Subject.Data.match(/\d{6}/)[0];
    await w.p.wife.call('POST', '/api/v1/me/email/confirm', { body: { code } });
    expect((await w.openRequest(w.p.me, w.id)).status).toBe(200);
    // Notices are sent in the background.
    await new Promise((done) => setTimeout(done, 50));
    expect(mail.map((m) => m.Destination.ToAddresses[0])).toEqual(['wife@example.com', 'wife@example.com']);
    const { entries } = await w.deps.person('acct_me').ledger('acct_me');
    expect(entries.filter((e) => e.kind === 'email_notice')).toMatchObject([{ amount: -PRICES.email_notice, units: 1 }]);
  });
});
