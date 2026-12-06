// Drills and path health (STATUS L4, R9.8): a drill asks each holder to prove it can open its
// share, so a dead path is found before the secret is needed (phase 4 exit). Dependency warnings
// name the people without whom nobody could open the secret (T5).
import { describe, expect, it } from 'vitest';
import { generateKeyPair } from '../../packages/core/src/hpke.js';
import { proveShare } from '../../packages/core/src/possession.js';
import { world } from '../../test-utils/vault-world.js';

const people = (...ids) => ids.map((person) => ({ person }));
const proc = (require) => ({ format: 'notjustme-procedure/1', id: 'main', require });

/** Brother loses the device his leaf key was on: he signs in again with a new key. */
function loseDevice(w) {
  w.p.brother = { ...w.p.brother, leaf: generateKeyPair() };
}

describe('drills and path health', () => {
  it('a drill finds a dead path: a holder who can no longer open their share', async () => {
    const w = await world(proc({ any: [{ all: people('me', 'wife') }, { person: 'brother' }] }));
    const secret = async () => (await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect((await secret()).health).toMatchObject({ proven_paths: false, depends_on: [] });

    loseDevice(w);
    const drill = await w.openRequest(w.p.me, w.id, { kind: 'drill', purpose: 'Yearly drill' });
    const { digest } = drill.body;
    const view = await w.view(digest);
    // Me and Wife prove they can open their shares; Brother's old share no longer opens with his key.
    expect((await w.prove(w.p.me, w.id, digest, view)).status).toBe(200);
    expect((await w.approve(w.p.wife, w.id, digest)).status).toBe(200);
    await expect(w.approve(w.p.brother, w.id, digest)).rejects.toThrow();
    // A proof made without the share does not check out.
    const share = view.my_shares.find((s) => s.holder === 'person:me');
    const forged = { [share.path]: proveShare({ commitments: view.commitments, path: share.path, share: 1n, digest }) };
    const bad = await w.statement(w.p.brother, w.id, digest, { typ: 'notjustme-possession/1', holder: 'person:brother', proofs: forged });
    expect(bad.body.code).toBe('not_your_share');

    const { released } = await w.reveal(w.p.me, w.id, drill);
    expect(released.body).toMatchObject({ kind: 'drill', releases: [], drill: { proven: ['me', 'wife'], unproven: ['brother'], would_open: true } });
    expect((await secret()).health).toMatchObject({
      proven_paths: true,
      people: [{ person: 'me', proven_at: expect.any(String) }, { person: 'wife', proven_at: expect.any(String) }, { person: 'brother', proven_at: null }],
    });
  });

  it('says when the proven people could not open it, and whom it depends on', async () => {
    const w = await world(proc({ all: [{ person: 'me' }, { any: people('wife', 'brother') }] }));
    loseDevice(w);
    const drill = await w.openRequest(w.p.wife, w.id, { kind: 'drill' });
    const { digest } = drill.body;
    await w.approve(w.p.me, w.id, digest);
    // Brother approves, but with his device lost he cannot prove his share; Wife does not try.
    await w.statement(w.p.brother, w.id, digest, { typ: 'notjustme-answer/1', person: 'brother', answer: 'approve' });
    expect((await w.reveal(w.p.wife, w.id, drill)).released.body.drill).toMatchObject({ proven: ['me'], unproven: ['wife', 'brother'], would_open: false });
    const health = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body.health;
    expect(health).toMatchObject({ proven_paths: false, depends_on: ['me'] });
  });

  it('refuses possession proofs outside a drill and proofs that do not check out', async () => {
    const w = await world();
    const opened = await w.openRequest(w.p.me, w.id);
    const view = await w.view(opened.body.digest);
    expect((await w.prove(w.p.me, w.id, opened.body.digest, view)).body.code).toBe('not_a_drill');
    const drill = await w.openRequest(w.p.wife, w.id, { kind: 'drill' });
    const seen = await w.view(drill.body.digest, 'wife');
    const share = seen.my_shares.find((s) => s.holder === 'person:wife');
    const proof = proveShare({ commitments: seen.commitments, path: share.path, share: 7n, digest: drill.body.digest });
    const out = await w.statement(w.p.wife, w.id, drill.body.digest, { typ: 'notjustme-possession/1', holder: 'person:wife', proofs: { [share.path]: proof } });
    expect(out.body.code).toBe('bad_proof');
  });
});
