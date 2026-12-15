#!/usr/bin/env node
/**
 * Opens a share with a key made in a real Secure Enclave (spike S4, done/spike-s4-native-keys.md).
 * Run by hand on a Mac with one (Apple silicon or T2) and Xcode's tools: node scripts/enclave/check.mjs
 * The key is temporary: only its encrypted handle leaves the Enclave, and nothing keeps it.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { encapsulations, openShare, wrapShare } from '../../packages/core/src/keys.js';

const script = fileURLToPath(new URL('./enclave.swift', import.meta.url));
const enclave = (...args) => JSON.parse(execFileSync('swift', [script, ...args], { encoding: 'utf8' }));

const made = enclave('create');
if (made.available === false) {
  console.error('This Mac has no Secure Enclave.');
  process.exit(1);
}
const publicKey = hexToBytes(made.publicKey);
const where = { secret: 'sec_enclave', version: 1 };
const share = { path: '0', key: 'person:me#phone' };
share.wrapped = bytesToHex(wrapShare(publicKey, 42n, { ...where, ...share }));

const [enc] = encapsulations(share);
const { secret } = enclave('agree', made.handle, enc);
const opened = openShare({ publicKey, dh: () => hexToBytes(secret) }, share, where);
if (opened !== 42n) throw new Error(`opened ${opened}, not 42`);
console.log('✓ a share sealed by packages/core opened with a Secure Enclave key, in a second process');

// Another Enclave key must not open it.
const other = enclave('create');
const wrong = enclave('agree', other.handle, enc).secret;
let refused = false;
try { openShare({ publicKey, dh: () => hexToBytes(wrong) }, share, where); } catch { refused = true; }
if (!refused) throw new Error('another key opened the share');
console.log('✓ another Secure Enclave key does not open it');
