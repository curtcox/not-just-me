#!/usr/bin/env node
/**
 * Compares the attestation roots in src/vault/attestation-roots.js with what Google and Apple
 * publish (STATUS M1, spec/native.md §2). Exits 1 if they differ, printing each published root's
 * subject, dates and SHA-256 fingerprint, and the line to put in the file. With --write it rewrites
 * the file; review the diff before committing it.
 *
 *   node scripts/check-attestation-roots.mjs [--write]
 */
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { GOOGLE_ROOTS, APPLE_ROOTS } from '../src/vault/attestation-roots.js';

const FILE = new URL('../src/vault/attestation-roots.js', import.meta.url);
const GOOGLE = 'https://android.googleapis.com/attestation/root';
const APPLE = 'https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem';

const body = (pem) => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');

/** What a source publishes, or null if it cannot be fetched from here. */
async function fetched(url, parse) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parse(await response.text());
  } catch (error) {
    console.error(`✗ could not fetch ${url}: ${error.cause?.message || error.message}`);
    return null;
  }
}

function describe(b64) {
  const der = Buffer.from(b64, 'base64');
  const cert = new X509Certificate(der);
  return `${cert.subject.replaceAll('\n', ', ')}; ${cert.validFrom} to ${cert.validTo}; SHA-256 ${createHash('sha256').update(der).digest('hex')}`;
}

const google = await fetched(GOOGLE, (text) => JSON.parse(text).map(body));
const apple = await fetched(APPLE, (text) => [body(text)]);
const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
let ok = !!(google && apple);
for (const [name, mine, theirs] of [['GOOGLE_ROOTS', GOOGLE_ROOTS, google], ['APPLE_ROOTS', APPLE_ROOTS, apple]]) {
  if (!theirs) continue;
  if (same(mine, theirs)) {
    console.log(`✓ ${name} matches what is published (${theirs.length})`);
    continue;
  }
  ok = false;
  console.error(`✗ ${name} differs from what is published:`);
  for (const b64 of theirs) console.error(`  ${describe(b64)}\n  '${b64}',`);
}
if (!ok && process.argv.includes('--write')) {
  let text = readFileSync(FILE, 'utf8');
  const list = (roots) => `[\n${roots.map((r) => `  '${r}',`).join('\n')}\n]`;
  if (google) text = text.replace(/export const GOOGLE_ROOTS = \[[^\]]*\]/, `export const GOOGLE_ROOTS = ${list(google)}`);
  if (apple) text = text.replace(/export const APPLE_ROOTS = \[[^\]]*\]/, `export const APPLE_ROOTS = ${list(apple)}`);
  writeFileSync(FILE, text);
  console.log('Rewrote src/vault/attestation-roots.js. Review the diff before committing.');
} else if (!ok) {
  process.exit(1);
}
