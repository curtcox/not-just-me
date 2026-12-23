import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, importsOf } from './build-frontend.mjs';

describe('build-frontend', () => {
  it('finds static imports and re-exports', () => {
    expect(importsOf("import { a } from './a.js';\nexport { b } from \"@noble/hashes/sha2.js\";\nimport './side.js';\nconst x = 'from ./no.js';")).toEqual(['./a.js', '@noble/hashes/sha2.js', './side.js']);
  });
  it('copies core and the noble files it needs, but no tests', () => {
    // Built elsewhere: emptying frontend/lib here would race mobile/bundle.test.js, which copies it.
    const out = mkdtempSync(join(tmpdir(), 'njm-lib-'));
    try {
      expect(build({ out })).toBeGreaterThan(20);
      expect(existsSync(join(out, 'packages/core/vault-crypto.js'))).toBe(true);
      expect(existsSync(join(out, 'packages/core/vault-crypto.test.js'))).toBe(false);
      expect(existsSync(join(out, 'noble/curves/nist.js'))).toBe(true);
      expect(existsSync(join(out, 'noble/curves/bls12-381.js'))).toBe(false);
      expect(readFileSync(join(out, 'subetha-reports/reports.js'))).toEqual(readFileSync('vendor/subetha-reports/reports.js'));
      expect(readFileSync(join(out, 'noble/hashes/LICENSE'), 'utf8')).toMatch(/MIT/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
