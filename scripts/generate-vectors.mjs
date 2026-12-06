#!/usr/bin/env node
/**
 * Writes the conformance vectors in spec/vectors/ from packages/core (R8.7). Every implementation,
 * this one included (spec/vectors.test.js), must reproduce them exactly.
 *
 *   node scripts/generate-vectors.mjs           rewrite the files
 *   node scripts/generate-vectors.mjs --check   exit 1 if the files differ from what core computes
 *
 * Inputs are fixed, so the output is deterministic: randomness is given as explicit sequences.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describeProcedure, effectiveTree, validateProcedure } from '../packages/core/src/procedure.js';
import { coefficients, leaves, share } from '../packages/core/src/sharing.js';
import { seal } from '../packages/core/src/hpke.js';
import { deriveLeafKey, wrapShare } from '../packages/core/src/keys.js';
import { appendEntry } from '../packages/core/src/audit.js';
import { classifyChange } from '../packages/core/src/changes.js';
import { evaluateRequest } from '../packages/core/src/evaluate.js';

const people = (...ids) => ids.map((person) => ({ person }));
const P = (require, extra = {}) => ({ format: 'notjustme-procedure/1', id: 'p', require, ...extra });
const WEEKDAYS = { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] };
const OWNER = P({ all: people('me', 'wife', 'brother') }, { time: WEEKDAYS, place: { strength: 'witnessed', anchor: 'parents-house', who: 'requester' }, self_approval: true });
const hex = (n) => n.toString(16).padStart(64, '0');
/** A fixed "random" sequence: SHA-256-free, just distinct large constants. */
const sequence = (seed, count) => Array.from({ length: count }, (_, i) => (BigInt(seed) * 0x9e3779b97f4a7c15n + BigInt(i) * 0xc2b2ae3d27d4eb4fn) ** 3n % 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n);

function procedureVectors() {
  const cases = [
    ['owner example', OWNER],
    ['threshold with factors', P({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { person: 'd', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] } }] }, { wait: { min_seconds: 259200 }, rate: { max: 2, per_days: 30 } })],
    ['holder counted twice', P({ all: [{ any: people('me', 'wife') }, { any: people('me', 'brother') }] })],
    ['bad threshold', P({ threshold: 4, of: people('a', 'b', 'c') })],
    ['overnight window', P({ person: 'me' }, { time: { ...WEEKDAYS, windows: [{ days: ['mon'], from: '22:00', to: '02:00' }] } })],
  ];
  return cases.map(([name, procedure]) => {
    const problems = validateProcedure(procedure).map((p) => ({ path: p.path, code: p.code }));
    const out = { name, procedure, problems };
    if (!problems.length) {
      out.effective_leaves = leaves(effectiveTree(procedure));
      out.description = describeProcedure(procedure);
    }
    return out;
  });
}

function sharingVectors() {
  const owner = effectiveTree(OWNER);
  const nested = effectiveTree(P({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { all: people('d', 'e') }] }));
  const cases = [
    { name: 'owner example', tree: owner, secret: sequence(1, 1)[0], rng: sequence(2, 12), subsets: [['r.0', 'r.1', 'r.2', 'r.3.0', 'r.3.1', 'r.3.2'], ['r.0', 'r.1', 'r.3.0', 'r.3.1', 'r.3.2']] },
    { name: 'nested threshold', tree: nested, secret: sequence(3, 1)[0], rng: sequence(4, 12), subsets: [['r.0', 'r.1.0.0', 'r.1.0.2'], ['r.0', 'r.1.1.0', 'r.1.1.1'], ['r.0', 'r.1.0.1', 'r.1.1.1'], ['r.1.0.0', 'r.1.0.1', 'r.1.0.2']] },
  ];
  return cases.map(({ name, tree, secret, rng, subsets }) => {
    let i = 0;
    const shares = share(tree, secret, { rng: () => rng[i++] });
    return {
      name,
      tree,
      secret: hex(secret),
      random: rng.slice(0, i).map(hex),
      shares: Object.fromEntries([...shares].map(([path, value]) => [path, hex(value)])),
      reconstruction: subsets.map((subset) => {
        const weights = coefficients(tree, subset);
        return { available: subset, coefficients: weights ? Object.fromEntries([...weights].map(([p, w]) => [p, hex(w)])) : null };
      }),
    };
  });
}

function hpkeVectors() {
  const recipient = deriveLeafKey(hexToBytes('11'.repeat(32)));
  const ephemeral = hexToBytes(hex(sequence(5, 1)[0]));
  const info = utf8ToBytes('notjustme-share/1');
  const aad = utf8ToBytes('vector');
  const plaintext = utf8ToBytes('a share or a data key');
  const where = { secret: 'sec_vector', version: 1, path: 'r.3.1', key: 'person:wife' };
  return {
    leaf_key: { prf_output: '11'.repeat(32), context: 'leaf', secret_key: bytesToHex(recipient.secretKey), public_key: bytesToHex(recipient.publicKey) },
    seal: { recipient_public_key: bytesToHex(recipient.publicKey), ephemeral_secret_key: bytesToHex(ephemeral), info: bytesToHex(info), aad: bytesToHex(aad), plaintext: bytesToHex(plaintext), sealed: bytesToHex(seal(recipient.publicKey, plaintext, { info, aad, ephemeralSecretKey: ephemeral })) },
    // Wrapping uses fresh randomness, so this vector is checked by opening, not by bytes.
    wrapped_share: { where, share: hex(sequence(6, 1)[0]), recipient_secret_key: bytesToHex(recipient.secretKey), wrapped: bytesToHex(wrapShare(recipient.publicKey, sequence(6, 1)[0], where)) },
  };
}

function auditVectors() {
  const events = [
    { at: '2026-12-07T16:00:00Z', kind: 'request.opened', body: { request: 'req_1', purpose: 'Pay the property tax' } },
    { at: '2026-12-07T16:05:00Z', kind: 'approval.received', body: { request: 'req_1', person: 'wife', answer: 'approve' } },
    { at: '2026-12-07T16:30:00Z', kind: 'share.released', body: { request: 'req_1', holder: 'vault' } },
  ];
  const entries = [];
  for (const event of events) entries.push(appendEntry(entries.at(-1) || null, event));
  return { entries };
}

function changeVectors() {
  const two = P({ all: people('me', 'wife') });
  const three = P({ all: people('me', 'wife', 'brother') });
  const cases = [
    ['add an approver', two, three],
    ['remove an approver', three, two],
    ['lower a threshold', P({ threshold: 3, of: people('a', 'b', 'c') }), P({ threshold: 2, of: people('a', 'b', 'c') })],
    ['narrow a window', P(two.require, { time: WEEKDAYS }), P(two.require, { time: { ...WEEKDAYS, windows: [{ days: ['mon'], from: '10:00', to: '12:00' }] } })],
    ['shorten a wait', P(two.require, { wait: { min_seconds: 86400 } }), P(two.require, { wait: { min_seconds: 3600 } })],
    ['relabel', two, { ...two, label: 'Everyday' }],
  ];
  return cases.map(([name, before, after]) => {
    const result = classifyChange(before, after);
    return { name, before, after, class: result.class, removed_people: result.removed_people, added_people: result.added_people };
  });
}

function evaluateVectors() {
  const evidence = {
    now: '2026-12-07T16:30:00Z',
    opened_at: '2026-12-07T16:00:00Z',
    requester: 'me',
    purpose: 'Pay the property tax',
    approvals: ['me', 'wife', 'brother'].map((person, i) => ({ person, answer: 'approve', at: `2026-12-07T16:0${i + 1}:00Z` })),
    place: { anchor: true },
  };
  const cases = [
    ['all conditions hold', OWNER, evidence],
    ['after hours (DST-aware)', OWNER, { ...evidence, now: '2026-12-07T23:30:00Z' }],
    ['brother denies', OWNER, { ...evidence, approvals: [...evidence.approvals, { person: 'brother', answer: 'deny', at: '2026-12-07T16:20:00Z' }] }],
    ['no anchor proof', OWNER, { ...evidence, place: {} }],
    ['within the minimum wait', { ...OWNER, wait: { min_seconds: 86400 } }, evidence],
  ];
  return cases.map(([name, procedure, ev]) => {
    const result = evaluateRequest(procedure, ev);
    return { name, procedure, evidence: ev, ok: result.ok, failures: result.failures.map((f) => ({ requirement: f.requirement, code: f.code })) };
  });
}

/** Every vector file: name -> content. */
export function buildVectors() {
  return {
    'procedure.json': { format: 'notjustme-vectors/1', spec: 'spec/procedure.md', cases: procedureVectors() },
    'sharing.json': { format: 'notjustme-vectors/1', spec: 'spec/sharing.md', note: 'Field elements are 32-byte big-endian hex. "random" lists the values the dealer draws, in order.', cases: sharingVectors() },
    'keys.json': { format: 'notjustme-vectors/1', spec: 'spec/keys.md', ...hpkeVectors() },
    'audit.json': { format: 'notjustme-vectors/1', spec: 'packages/core/src/audit.js', ...auditVectors() },
    'changes.json': { format: 'notjustme-vectors/1', spec: 'spec/changes.md', cases: changeVectors() },
    'evaluate.json': { format: 'notjustme-vectors/1', spec: 'packages/core/src/evaluate.js', cases: evaluateVectors() },
  };
}

function main(argv) {
  const vectors = buildVectors();
  let stale = 0;
  for (const [name, content] of Object.entries(vectors)) {
    const path = `spec/vectors/${name}`;
    const text = `${JSON.stringify(content, null, 2)}\n`;
    if (argv.includes('--check')) {
      let current = '';
      try {
        current = readFileSync(path, 'utf8');
      } catch {
        // Missing counts as stale.
      }
      // keys.json holds one value sealed with fresh randomness; compare it without that field.
      const strip = (t) => (name === 'keys.json' ? t.replace(/"wrapped": "[0-9a-f]+"/, '') : t);
      if (strip(current) !== strip(text)) {
        console.error(`✗ ${path} differs from what packages/core computes`);
        stale++;
      }
    } else writeFileSync(path, text);
  }
  if (stale) return 1;
  console.log(argv.includes('--check') ? '✓ vectors are current' : `Wrote ${Object.keys(vectors).length} vector files to spec/vectors/.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = main(process.argv.slice(2));
