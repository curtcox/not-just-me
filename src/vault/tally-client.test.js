// Pins the vendored tally client to the published release (vendor/tally-client/README.md). To update
// it, run tally's client:sync into that directory and change the hashes here.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const dir = new URL('../../vendor/tally-client/', import.meta.url);
const HASHES = {
  'index.d.ts': 'c286dd33679d638371ae7d9d1bc70cc2f14ab9c42d6e2253b9ec1ee13faa86fd',
  'index.js': 'e31a27bb137b1d1a17b014b15ad0339b61d5ba09d23790942eca2ba17f544f6a',
  'local.js': 'de98fcfef9340ad80f7dc6b8220cc2c11ec161adc8c4b833ae65f771f5a19512',
  'memory-storage.js': '027dd8d6598ff42a73b0328d0595e1c660155d627ade9ae1a7ee86ccabb2a89a',
  'meter.js': 'bc297260695afbe0890f8300cad4f96c1e96e01241b8acbdccc58bcb98952de9',
};

it('is exactly client-v0.1.1', () => {
  expect(readdirSync(dir).sort()).toEqual(['README.md', ...Object.keys(HASHES)].sort());
  for (const [name, hash] of Object.entries(HASHES)) expect(createHash('sha256').update(readFileSync(new URL(name, dir))).digest('hex'), name).toBe(hash);
  expect(readFileSync(new URL('README.md', dir), 'utf8')).toContain('client-v0.1.1');
});
