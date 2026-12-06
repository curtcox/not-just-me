// Checks every conformance vector against packages/core directly, without the generator, the way a
// second implementation would (R8.7).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describeProcedure, effectiveTree, validateProcedure } from '../packages/core/src/procedure.js';
import { ORDER, coefficients, leaves, share } from '../packages/core/src/sharing.js';
import { open, seal } from '../packages/core/src/hpke.js';
import { deriveLeafKey, unwrapShare } from '../packages/core/src/keys.js';
import { verifyChain, entryHash } from '../packages/core/src/audit.js';
import { classifyChange } from '../packages/core/src/changes.js';
import { evaluateRequest } from '../packages/core/src/evaluate.js';
import { checkStatement, matchingNumber, requestDigest, validateRequest } from '../packages/core/src/statements.js';
import { requestState } from '../packages/core/src/requests.js';

const load = (name) => JSON.parse(readFileSync(new URL(`./vectors/${name}`, import.meta.url), 'utf8'));
const big = (h) => BigInt(`0x${h}`);

describe('procedure vectors', () => {
  for (const c of load('procedure.json').cases) {
    it(c.name, () => {
      expect(validateProcedure(c.procedure).map((p) => ({ path: p.path, code: p.code }))).toEqual(c.problems);
      if (!c.problems.length) {
        expect(leaves(effectiveTree(c.procedure))).toEqual(c.effective_leaves);
        expect(describeProcedure(c.procedure)).toEqual(c.description);
      }
    });
  }
});

describe('sharing vectors', () => {
  for (const c of load('sharing.json').cases) {
    it(c.name, () => {
      const random = c.random.map(big);
      let i = 0;
      const shares = share(c.tree, big(c.secret), { rng: () => random[i++] });
      expect(i).toBe(random.length);
      expect(Object.fromEntries([...shares].map(([p, v]) => [p, v.toString(16).padStart(64, '0')]))).toEqual(c.shares);
      for (const r of c.reconstruction) {
        const weights = coefficients(c.tree, r.available);
        if (r.coefficients === null) {
          expect(weights).toBeNull();
          continue;
        }
        expect(Object.fromEntries([...weights].map(([p, w]) => [p, w.toString(16).padStart(64, '0')]))).toEqual(r.coefficients);
        let sum = 0n;
        for (const [path, w] of Object.entries(r.coefficients)) sum = (sum + big(w) * big(c.shares[path])) % ORDER;
        expect(sum).toBe(big(c.secret));
      }
    });
  }
});

describe('key vectors', () => {
  const v = load('keys.json');
  it('derives the leaf key from the PRF output', () => {
    const key = deriveLeafKey(hexToBytes(v.leaf_key.prf_output), v.leaf_key.context);
    expect(bytesToHex(key.secretKey)).toBe(v.leaf_key.secret_key);
    expect(bytesToHex(key.publicKey)).toBe(v.leaf_key.public_key);
  });
  it('seals to the same bytes with the given ephemeral key, and opens', () => {
    const s = v.seal;
    const opts = { info: hexToBytes(s.info), aad: hexToBytes(s.aad) };
    expect(bytesToHex(seal(hexToBytes(s.recipient_public_key), hexToBytes(s.plaintext), { ...opts, ephemeralSecretKey: hexToBytes(s.ephemeral_secret_key) }))).toBe(s.sealed);
    expect(bytesToHex(open(hexToBytes(v.leaf_key.secret_key), hexToBytes(s.sealed), opts))).toBe(s.plaintext);
  });
  it('opens the wrapped share at its place only', () => {
    const w = v.wrapped_share;
    expect(unwrapShare(hexToBytes(w.recipient_secret_key), hexToBytes(w.wrapped), w.where)).toBe(big(w.share));
    expect(() => unwrapShare(hexToBytes(w.recipient_secret_key), hexToBytes(w.wrapped), { ...w.where, path: 'r.0' })).toThrow();
  });
});

describe('audit vectors', () => {
  it('hashes and chains every entry', () => {
    const { entries } = load('audit.json');
    for (const entry of entries) expect(entryHash(entry)).toBe(entry.hash);
    expect(verifyChain(entries).ok).toBe(true);
  });
  for (const c of load('audit.json').checks) {
    it(`checks a run: ${c.name}`, () => {
      const result = verifyChain(c.entries, c.known ? { known: c.known } : {});
      expect(result.ok).toBe(c.ok);
      if (c.ok) expect(result.head ? { seq: result.head.seq, hash: result.head.hash } : null).toEqual(c.head);
      else expect(result.index).toBe(c.index);
    });
  }
});

describe('change vectors', () => {
  for (const c of load('changes.json').cases) {
    it(c.name, () => {
      expect(classifyChange(c.before, c.after)).toMatchObject({ class: c.class, removed_people: c.removed_people, added_people: c.added_people });
    });
  }
});

describe('evaluation vectors', () => {
  for (const c of load('evaluate.json').cases) {
    it(c.name, () => {
      const result = evaluateRequest(c.procedure, c.evidence);
      expect(result.ok).toBe(c.ok);
      expect(result.failures.map((f) => ({ requirement: f.requirement, code: f.code }))).toEqual(c.failures);
    });
  }
});

describe('statement vectors', () => {
  const v = load('statements.json');
  it('validates and digests the request', () => {
    expect(validateRequest(v.request)).toEqual(v.request_problems);
    expect(requestDigest(v.request)).toBe(v.digest);
    expect(matchingNumber(v.digest)).toBe(v.matching_number);
  });
  for (const c of v.cases) it(c.name, () => expect(checkStatement(c.payload, v.context)).toEqual(c.result));
});

describe('request lifecycle vectors', () => {
  for (const c of load('requests.json').cases) {
    it(c.name, () => {
      const result = requestState({ procedure: c.procedure, request: c.request, statements: c.statements, now: c.now });
      expect(result.state).toBe(c.state);
      expect(result.expires_at).toBe(c.expires_at);
      expect(result.failures.map((f) => ({ requirement: f.requirement, code: f.code }))).toEqual(c.failures);
    });
  }
});
