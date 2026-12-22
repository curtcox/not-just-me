import { describe, expect, it } from 'vitest';
import { increases, tightenedBaseline } from './architecture-baseline.mjs';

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
});
