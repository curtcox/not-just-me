import { describe, expect, it } from 'vitest';
import { checkList, mergeArchitectureHistory, tail } from './collect-checks.mjs';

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

  it('keeps recent architecture results and replaces repeat checks of the same commit', () => {
    const previous = Array.from({ length: 30 }, (_, i) => ({
      git_sha: `commit-${i}`, generated_at: new Date(Date.UTC(2026, 11, i + 1)).toISOString(), metrics: {},
    }));
    const current = { ...previous[0], generated_at: '2026-12-31T00:00:00.000Z', metrics: { checkJs: { findings: 0, baseline: {} } } };
    const history = mergeArchitectureHistory(previous, current);
    expect(history).toHaveLength(30);
    expect(history[0]).toEqual(current);
    expect(history.at(-1)).toEqual(previous[1]);
    expect(mergeArchitectureHistory(history, null)).toEqual(history);
    expect(mergeArchitectureHistory(history, { ...current, git_sha: 'new' })).not.toContain(previous[1]);
  });
});
