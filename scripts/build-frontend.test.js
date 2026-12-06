import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { build, importsOf } from './build-frontend.mjs';

describe('build-frontend', () => {
  it('finds static imports and re-exports', () => {
    expect(importsOf("import { a } from './a.js';\nexport { b } from \"@noble/hashes/sha2.js\";\nimport './side.js';\nconst x = 'from ./no.js';")).toEqual(['./a.js', '@noble/hashes/sha2.js', './side.js']);
  });
  it('copies core and the noble files it needs, but no tests', () => {
    expect(build()).toBeGreaterThan(20);
    expect(existsSync('frontend/lib/packages/core/vault-crypto.js')).toBe(true);
    expect(existsSync('frontend/lib/packages/core/vault-crypto.test.js')).toBe(false);
    expect(existsSync('frontend/lib/noble/curves/nist.js')).toBe(true);
    expect(existsSync('frontend/lib/noble/curves/bls12-381.js')).toBe(false);
    expect(readFileSync('frontend/lib/noble/hashes/LICENSE', 'utf8')).toMatch(/MIT/);
  });
});
