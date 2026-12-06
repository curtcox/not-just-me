import { describe, expect, it } from 'vitest';
import { checkList, tail } from './collect-checks.mjs';

describe('collect-checks', () => {
  it('runs the same checks as CI, with browser tests optional', () => {
    expect(checkList().map((c) => c.name)).toEqual(['File sizes', 'Lint', 'Unit and integration tests', 'Conformance vectors current', 'Second implementation (Python) passes the vectors', 'Dependency audit', 'Browser tests']);
    expect(checkList({ skipE2e: true }).map((c) => c.name)).not.toContain('Browser tests');
    expect(checkList().at(-1).env.GALLERY_DIR).toBe('build-reports/gallery');
  });

  it('keeps the last lines of output', () => {
    expect(tail('a\nb\nc\n', 2)).toBe('c');
    expect(tail('a\nb\nc', 2)).toBe('b\nc');
  });
});
