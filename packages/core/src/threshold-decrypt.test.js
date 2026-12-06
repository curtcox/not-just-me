import { describe, expect, it } from 'vitest';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { effectiveTree } from './procedure.js';
import { leaves, randomElement } from './sharing.js';
import { commitmentsToJson, dealVerifiable } from './vss.js';
import { BadPartialError, encryptTo, partialDecrypt, partialFromBytes, partialToBytes, publicKeyOf, thresholdDecrypt, verifyPartial } from './threshold-decrypt.js';

const people = (...ids) => ids.map((person) => ({ person }));
const procedure = { format: 'notjustme-procedure/1', id: 'x', require: { all: [{ person: 'me' }, { threshold: 2, of: people('a', 'b', 'c') }] } };
const digest = 'D'.repeat(43);

function setup() {
  const tree = effectiveTree(procedure);
  const { shares, commitments } = dealVerifiable(tree, randomElement());
  const json = commitmentsToJson(commitments);
  const paths = Object.fromEntries(leaves(tree).map((l) => [l.holder, l.path]));
  return { shares, commitments: json, paths, publicKey: publicKeyOf(json) };
}

const partialsOf = ({ shares, commitments, paths }, holders, e) => holders.map((h) => ({ path: paths[h], partial: partialDecrypt({ commitments, path: paths[h], share: shares.get(paths[h]), e, digest }) }));

describe('threshold decryption', () => {
  it('opens a ciphertext from a qualifying set of partial decryptions, without the key', () => {
    const s = setup();
    const aad = utf8ToBytes('doc-1');
    const ciphertext = encryptTo(s.publicKey, utf8ToBytes('the deed'), aad);
    const partials = partialsOf(s, ['vault', 'person:me', 'person:a', 'person:c'], ciphertext.e);
    expect(new TextDecoder().decode(thresholdDecrypt({ procedure, commitments: s.commitments, digest, partials, ciphertext, aad }))).toBe('the deed');
    // Bound to its associated data.
    expect(() => thresholdDecrypt({ procedure, commitments: s.commitments, digest, partials, ciphertext, aad: utf8ToBytes('doc-2') })).toThrow();
  });

  it('refuses a set that does not satisfy the procedure', () => {
    const s = setup();
    const ciphertext = encryptTo(s.publicKey, utf8ToBytes('x'));
    expect(() => thresholdDecrypt({ procedure, commitments: s.commitments, digest, partials: partialsOf(s, ['vault', 'person:me', 'person:a'], ciphertext.e), ciphertext })).toThrow(/do not satisfy/);
  });

  it('names a holder whose partial does not match its share, or another request', () => {
    const s = setup();
    const ciphertext = encryptTo(s.publicKey, utf8ToBytes('x'));
    const partials = partialsOf(s, ['vault', 'person:me', 'person:a', 'person:b'], ciphertext.e);
    // A partial made with the wrong share.
    const wrong = partialDecrypt({ commitments: s.commitments, path: s.paths['person:b'], share: 5n, e: ciphertext.e, digest });
    expect(verifyPartial({ commitments: s.commitments, path: s.paths['person:b'], e: ciphertext.e, digest, partial: wrong })).toBe(false);
    const swapped = partials.map((p) => (p.path === s.paths['person:b'] ? { ...p, partial: wrong } : p));
    expect(() => thresholdDecrypt({ procedure, commitments: s.commitments, digest, partials: swapped, ciphertext })).toThrow(BadPartialError);
    // A good partial is bound to its request digest.
    expect(verifyPartial({ commitments: s.commitments, path: partials[0].path, e: ciphertext.e, digest: 'E'.repeat(43), partial: partials[0].partial })).toBe(false);
  });

  it('round-trips a partial through bytes', () => {
    const s = setup();
    const { e } = encryptTo(s.publicKey, utf8ToBytes('x'));
    const [{ partial }] = partialsOf(s, ['person:me'], e);
    expect(partialFromBytes(partialToBytes(partial))).toEqual(partial);
  });
});
