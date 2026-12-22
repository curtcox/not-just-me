import { describe, expect, it } from 'vitest';
import { increases, newAllowances, tightenedBaseline } from './architecture-baseline.mjs';

describe('architecture baselines', () => {
  it('rejects a new finding even when another finding was removed', () => {
    expect(increases({ 'new.js | export': 1 }, { 'old.js | export': 1 }))
      .toEqual([['new.js | export', 1]]);
  });

  it('rejects an increase to a known score', () => {
    expect(increases({ functionA: 26 }, { functionA: 25 })).toEqual([['functionA', 26]]);
    expect(increases({ functionA: 25 }, { functionA: 25 })).toEqual([]);
  });

  it('lowers scores and removes fixed findings without accepting new ones', () => {
    const before = { removed: 31, improved: 25, grew: 25 };
    expect(tightenedBaseline({ improved: 24, grew: 26, newFinding: 1 }, before))
      .toEqual({ improved: 24, grew: 25 });
  });

  it('rejects manual additions and increases against the base revision', () => {
    const previous = { eslint: { request: 28, release: 35 }, jscpd: { existing: 1 }, knip: { unused: 1 } };
    const current = { eslint: { request: 29 }, jscpd: { added: 1 }, knip: {} };
    expect(newAllowances(current, previous)).toEqual([
      'eslint | request: allowed score increased from 28 to 29',
      'jscpd | added: allowed score increased from 0 to 1',
    ]);
    expect(newAllowances({ ...previous, eslint: { request: 27 } }, previous)).toEqual([]);
  });
});
