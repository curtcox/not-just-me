// Procedure changes end to end (STATUS L1, D10, P4): every weakening path is delayed, announced and
// can be vetoed; removing an approver cannot be vetoed by that approver alone; strengthening needs
// no wait. Real DBA credentials from a fake issuer, records over memory storage.
import { describe, expect, it } from 'vitest';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
const DAY = 86400e3;
const people = (...ids) => ids.map((person) => ({ person }));
const proc = (require, extra = {}) => ({ format: 'notjustme-procedure/1', id: 'main', require, ...extra });
const twoOfThree = proc({ threshold: 2, of: people('me', 'wife', 'brother') });

async function world(procedure = twoOfThree, start = '2026-12-07T16:00:00Z') {
  let clock = Date.parse(start);
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const witness = localWitness({ verifier, now: () => clock });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witness.client }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    vault,
    witness: witness.client,
  };
  const c = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds });
  const p = { me: await c.person('acct_me', 'Me'), wife: await c.person('acct_wife', 'Wife'), brother: await c.person('acct_brother', 'Brother') };
  const { id, committed } = await c.createSecret(p.me, { wife: p.wife, brother: p.brother }, { procedure, value: '4921' });
  expect(committed.status, JSON.stringify(committed.body)).toBe(200);
  /** Moves the clocks on; DBA credentials last a day, so everyone's device signs in again. */
  const later = async (ms) => {
    clock += ms;
    for (const [k, who] of Object.entries(p)) {
      const device = await dba.device(who.account);
      p[k] = { ...who, device, call: (...args) => c.call(device, ...args) };
    }
  };
  const view = async (digest, who = 'me') => (await p[who].call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
  const veto = (who, digest) => c.statement(p[who], id, digest, { typ: 'notjustme-veto/1', person: who });
  return { ...c, p, id, later, view, veto };
}

describe('procedure changes', () => {
  it('applies a strengthening once approved under the current version, with no wait', async () => {
    const w = await world();
    const all = proc({ all: people('me', 'wife', 'brother') });
    const change = await w.proposeChange(w.p.me, w.id, all);
    expect(change.body).toMatchObject({ state: 'open', proposal: { class: 'strengthening', wait_seconds: 0, description: expect.arrayContaining([expect.stringMatching(/Me, wife and brother must all approve/)]) } });
    await w.approve(w.p.wife, w.id, change.body.digest);
    await w.approve(w.p.brother, w.id, change.body.digest);
    const applied = await w.reshare(w.p.me, w.id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body).toMatchObject({ version: 2, procedure: all });
    // The new version is in force: Me's request now needs all three, which it can never have (P1).
    const opened = await w.openRequest(w.p.wife, w.id);
    await w.approve(w.p.brother, w.id, opened.body.digest);
    expect((await w.view(opened.body.digest)).failures).toContainEqual(expect.objectContaining({ requirement: 'people' }));
  });

  it('holds a weakening for 7 announced days, during which anyone can veto it', async () => {
    const w = await world();
    const any = proc({ any: people('me', 'wife', 'brother') });
    const first = await w.proposeChange(w.p.me, w.id, any);
    expect(first.body.proposal).toMatchObject({ class: 'weakening', wait_seconds: 7 * 86400 });
    await w.approve(w.p.wife, w.id, first.body.digest);
    await w.approve(w.p.brother, w.id, first.body.digest);
    // Approved, but the 7 days have not passed: the refusal names the wait (R2.8).
    expect((await w.view(first.body.digest)).failures).toContainEqual(expect.objectContaining({ requirement: 'wait' }));
    expect((await w.reveal(w.p.me, w.id, first)).released.body.code).toBe('not_ready');
    // Another change cannot be proposed meanwhile (R7.8).
    expect((await w.proposeChange(w.p.wife, w.id, proc({ person: 'wife' }))).body.code).toBe('change_pending');
    await w.later(3 * DAY);
    expect((await w.veto('brother', first.body.digest)).body.state).toBe('vetoed');

    const second = await w.proposeChange(w.p.me, w.id, any);
    await w.approve(w.p.wife, w.id, second.body.digest);
    await w.approve(w.p.brother, w.id, second.body.digest);
    await w.later(7 * DAY + 60e3);
    const applied = await w.reshare(w.p.me, w.id, second);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.procedure).toEqual(any);
    // Re-shared: nobody saw the value, and it opens under the new procedure.
    const opened = await w.openRequest(w.p.wife, w.id);
    await w.approve(w.p.brother, w.id, opened.body.digest);
    expect((await w.reveal(w.p.wife, w.id, opened)).value).toBe('4921');
  });

  it('removes an approver after 30 days with the others approving, whatever the removed one says', async () => {
    const w = await world();
    const withoutBrother = proc({ any: people('me', 'wife') });
    const change = await w.proposeChange(w.p.me, w.id, withoutBrother, { purpose: 'Brother has died' });
    expect(change.body.proposal).toMatchObject({ class: 'weakening', wait_seconds: 30 * 86400, removed_people: ['brother'] });
    await w.approve(w.p.wife, w.id, change.body.digest);
    // Brother denies and vetoes; neither stops a removal on its own (D10).
    await w.approve(w.p.brother, w.id, change.body.digest, { answer: 'deny' });
    await w.later(10 * DAY);
    expect((await w.veto('brother', change.body.digest)).body.state).toBe('open');
    await w.later(21 * DAY);
    expect((await w.view(change.body.digest)).state).toBe('ready');
    const applied = await w.reshare(w.p.me, w.id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.procedure).toEqual(withoutBrother);
    // Me and Wife can open it; the version Brother held a share of is retired.
    const opened = await w.openRequest(w.p.me, w.id);
    await w.approve(w.p.wife, w.id, opened.body.digest);
    expect((await w.reveal(w.p.me, w.id, opened)).value).toBe('4921');
    const audit = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries;
    expect(audit.find((e) => e.kind === 'version.committed' && e.body?.version === 2)?.body).toMatchObject({ reason: expect.stringMatching(/re-shared/), people: ['me', 'wife'] });
  });

  it('refuses changes that could never be applied, and re-sharing before approval or by reveal', async () => {
    const w = await world(proc({ all: people('me', 'wife', 'brother') }));
    // Without brother the current version cannot be opened, so removing him would lose the secret.
    expect((await w.proposeChange(w.p.me, w.id, proc({ all: people('me', 'wife') }))).body.code).toBe('would_lose_secret');
    expect((await w.proposeChange(w.p.me, w.id, proc({ all: people('me', 'wife', 'brother') }))).body.code).toBe('no_change');
    expect((await w.proposeChange(w.p.me, w.id, proc({ all: people('me', 'wife', 'sister') }))).body.code).toBe('not_custodian');

    const strong = proc({ all: people('me', 'wife', 'brother') }, { rate: { max: 1, per_days: 30 } });
    const change = await w.proposeChange(w.p.wife, w.id, strong);
    await w.approve(w.p.me, w.id, change.body.digest);
    await w.approve(w.p.brother, w.id, change.body.digest);
    // Re-shared, so nobody may recover the value to apply it, and it needs approval first.
    expect((await w.reshare(w.p.me, w.id, change)).body.code).toBe('not_allowed');
    expect((await w.reveal(w.p.wife, w.id, change)).released.body.code).toBe('reshare_instead');
    const early = await w.proposeChange(w.p.wife, w.id, strong);
    expect(early.body.code).toBe('change_pending');
    expect((await w.reshare(w.p.wife, w.id, change)).status).toBe(200);
    const later = await w.proposeChange(w.p.wife, w.id, proc({ all: people('me', 'wife', 'brother') }, { rate: { max: 1, per_days: 60 } }));
    expect((await w.reshare(w.p.wife, w.id, later)).body.code).toBe('not_ready');
  });

  it('a time witness enforces the change wait itself and accepts only the approved procedure', async () => {
    const timed = proc({ threshold: 2, of: people('me', 'wife', 'brother') }, { time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '23:59' }] } });
    const w = await world(timed, '2026-12-07T16:00:00Z');
    const looser = { ...timed, require: { any: people('me', 'wife', 'brother') } };
    const change = await w.proposeChange(w.p.me, w.id, looser);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    await w.approve(w.p.wife, w.id, change.body.digest);
    await w.approve(w.p.brother, w.id, change.body.digest);
    await w.later(7 * DAY + 60e3);
    // With a time witness the change cannot be re-shared yet: the proposer recovers and deals the
    // proposal, and nothing else.
    expect((await w.reshare(w.p.me, w.id, change)).body.code).toBe('not_reshared');
    const sneaky = { ...change, procedure: { ...timed, require: { any: people('me', 'brother') } } };
    expect((await w.applyChange(w.p.me, w.id, sneaky)).body.code).toBe('not_the_proposal');
    const applied = await w.commitVersion(w.p.me, 'me', `/api/v1/secrets/${w.id}/requests/${change.body.digest}/change`, { id: w.id, version: 2, procedure: looser, value: new TextEncoder().encode('4921') });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    // The witness now holds version 2 under the new procedure: one approval suffices.
    const opened = await w.openRequest(w.p.me, w.id);
    await w.approve(w.p.wife, w.id, opened.body.digest);
    expect((await w.reveal(w.p.me, w.id, opened)).value).toBe('4921');
  });
});
