// Procedure changes end to end (task L1, D10, P4): every weakening path is delayed, announced and
// can be vetoed; removing an approver cannot be vetoed by that approver alone; strengthening needs
// no wait. Real DBA credentials from a fake issuer, records over memory storage.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';
import { cellAt, openPlace, placeDefinition, weakPlace } from '../../packages/core/src/place.js';

const DAY = 86400e3;
const people = (...ids) => ids.map((person) => ({ person }));
const proc = (require, extra = {}) => ({ format: 'notjustme-procedure/1', id: 'main', require, ...extra });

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

  it('moves to a smaller private place with its sealed copies, as a strengthening (R5.4)', async () => {
    const w = await world();
    const two = { threshold: 2, of: people('me', 'wife', 'brother') };
    const old = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 1000 });
    const first = proc(two, { place: { strength: 'weak', who: 'requester', weak: weakPlace(old) } });
    const add = await w.proposeChange(w.p.me, w.id, first, { place: old });
    expect(add.body.proposal.class).toBe('strengthening');
    await w.approve(w.p.wife, w.id, add.body.digest);
    const added = await w.reshare(w.p.me, w.id, add);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const before = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body.place;
    // The proposer keeps the old salt and grid, so the smaller circle's cells are among the old ones.
    const smaller = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 400 }, { like: old });
    const next = proc(two, { place: { strength: 'weak', who: 'requester', weak: weakPlace(smaller) } });
    expect((await w.proposeChange(w.p.me, w.id, next)).body.code).toBe('bad_place_seals');
    const change = await w.proposeChange(w.p.me, w.id, next, { place: smaller });
    expect(change.body.proposal).toMatchObject({ class: 'strengthening', strengthens: expect.arrayContaining(['the place area is smaller']) });
    expect(JSON.stringify(change.body)).not.toContain('place_seals');
    await w.approve(w.p.wife, w.id, change.body.digest);
    // Changes are judged under the procedure in force, so the proposer shows they are at the place.
    const here = { lat: 41.8782, lon: -87.6297 };
    await w.statement(w.p.me, w.id, change.body.digest, { typ: 'notjustme-place/1', person: 'me', cell: cellAt(old, here), accuracy_m: 20 });
    const moved = await w.reshare(w.p.me, w.id, change);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect(after.place.digest).not.toBe(before.digest);
    expect(openPlace(w.p.wife.leaf.secretKey, after.place.seals[w.p.wife.keyId], { secret: w.id, weak: after.procedure.place.weak })).toEqual(smaller);
    // Removing the place drops the sealed copies.
    const none = await w.proposeChange(w.p.me, w.id, proc(two));
    await w.approve(w.p.wife, w.id, none.body.digest);
    await w.later(7 * DAY + 60e3);
    await w.statement(w.p.me, w.id, none.body.digest, { typ: 'notjustme-place/1', person: 'me', cell: cellAt(smaller, here), accuracy_m: 20 });
    const removed = await w.reshare(w.p.me, w.id, none);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body.place).toBeNull();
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

  it('a time witness enforces the change wait itself and contributes to the re-sharing (L2)', async () => {
    const timed = proc({ threshold: 2, of: people('me', 'wife', 'brother') }, { time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '23:59' }] } });
    const w = await world(timed, '2026-12-07T16:00:00Z');
    const looser = { ...timed, require: { any: people('me', 'wife', 'brother') } };
    const change = await w.proposeChange(w.p.me, w.id, looser);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    await w.approve(w.p.wife, w.id, change.body.digest);
    await w.approve(w.p.brother, w.id, change.body.digest);
    // A weakening waits 7 days by the witness's clock too: it will not contribute before then.
    expect((await w.reshare(w.p.me, w.id, change)).body).toMatchObject({ code: 'not_ready' });
    await w.later(7 * DAY + 60e3);
    // Nobody sees the value: the witness contributes its share, and holds version 2 under the new procedure.
    const applied = await w.reshare(w.p.me, w.id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.procedure).toEqual(looser);
    // One approval now suffices, and the witness releases its re-shared share.
    const opened = await w.openRequest(w.p.me, w.id);
    await w.approve(w.p.wife, w.id, opened.body.digest);
    expect((await w.reveal(w.p.me, w.id, opened)).value).toBe('4921');
  });

  it('adds and removes a time witness by re-sharing, the proposer signing the version it holds', async () => {
    const w = await world(proc({ threshold: 2, of: people('me', 'wife', 'brother') }), '2026-12-07T16:00:00Z');
    const time = { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '23:59' }] };
    const timed = proc({ threshold: 2, of: people('me', 'wife', 'brother') }, { time });
    const adding = await w.proposeChange(w.p.me, w.id, timed);
    await w.approve(w.p.wife, w.id, adding.body.digest);
    // Without the proposer's version statement the witness would never hold the version.
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/requests/${adding.body.digest}/reshare`)).body.code).toBe('version_not_signed');
    const added = await w.reshare(w.p.me, w.id, adding);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const removing = await w.proposeChange(w.p.wife, w.id, proc({ threshold: 2, of: people('me', 'wife', 'brother') }));
    await w.approve(w.p.me, w.id, removing.body.digest);
    await w.later(7 * DAY + 60e3);
    const removed = await w.reshare(w.p.wife, w.id, removing);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.procedure.time).toBeUndefined();
    const opened = await w.openRequest(w.p.me, w.id);
    await w.approve(w.p.wife, w.id, opened.body.digest);
    await w.approve(w.p.brother, w.id, opened.body.digest);
    expect((await w.reveal(w.p.me, w.id, opened)).value).toBe('4921');
  });
});
