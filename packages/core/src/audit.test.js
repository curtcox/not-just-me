import { describe, expect, it } from 'vitest';
import { GENESIS, appendEntry, canonicalJson, verifyChain } from './audit.js';

const build = (n) => {
  const entries = [];
  for (let i = 0; i < n; i++) entries.push(appendEntry(entries.at(-1) || null, { at: `2026-12-06T10:0${i}:00Z`, kind: 'request.opened', body: { request: `req_${i}` } }));
  return entries;
};

describe('canonicalJson', () => {
  it('sorts keys, drops whitespace and refuses non-integers', () => {
    expect(canonicalJson({ b: [1, true, null], a: { d: 'x', c: 'é' } })).toBe('{"a":{"c":"é","d":"x"},"b":[1,true,null]}');
    expect(() => canonicalJson({ a: 1.5 })).toThrow(TypeError);
    expect(() => canonicalJson({ a: undefined })).toThrow(TypeError);
  });
});

describe('audit chain', () => {
  it('chains entries from the genesis value', () => {
    const entries = build(3);
    expect(entries[0]).toMatchObject({ seq: 0, prev: GENESIS });
    expect(entries[2].prev).toBe(entries[1].hash);
    expect(verifyChain(entries)).toEqual({ ok: true, head: entries[2] });
  });

  it('detects edited, reordered and dropped entries', () => {
    const entries = build(4);
    const edited = entries.map((e) => ({ ...e }));
    edited[1].body = { request: 'forged' };
    expect(verifyChain(edited)).toMatchObject({ ok: false, index: 1 });
    expect(verifyChain([entries[0], entries[2], entries[3]])).toMatchObject({ ok: false, index: 1 });
    expect(verifyChain([entries[1], entries[0]])).toMatchObject({ ok: false });
  });

  it('detects a rewritten history against a remembered head', () => {
    const entries = build(4);
    const known = { seq: 1, hash: entries[1].hash };
    expect(verifyChain(entries.slice(2), { known }).ok).toBe(true);
    expect(verifyChain(entries, { known }).ok).toBe(true);
    // The operator replaces entry 1 and re-hashes everything after it.
    const rewritten = [entries[0]];
    for (let i = 1; i < 4; i++) rewritten.push(appendEntry(rewritten.at(-1), { at: entries[i].at, kind: 'request.opened', body: { request: `other_${i}` } }));
    expect(verifyChain(rewritten).ok).toBe(true);
    expect(verifyChain(rewritten, { known })).toMatchObject({ ok: false, reason: 'does not extend the head this client remembered' });
    expect(verifyChain(rewritten.slice(2), { known }).ok).toBe(false);
  });

  it('refuses time going backwards', () => {
    const a = appendEntry(null, { at: '2026-12-06T10:00:00Z', kind: 'k', body: {} });
    const b = appendEntry(a, { at: '2026-12-06T09:00:00Z', kind: 'k', body: {} });
    expect(verifyChain([a, b])).toMatchObject({ ok: false, reason: 'time goes backwards' });
  });
});
