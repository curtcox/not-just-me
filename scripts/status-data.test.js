import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  currentPhase,
  escapeHtml,
  greenStreakDays,
  latestByEnvironment,
  mergeHistory,
  parseStatus,
  paritySummary,
  playwrightTotals,
  rewriteLink,
  slug,
  summarizePhase,
  vitestTotals,
  webFeaturesPending,
  webGate,
} from './status-data.mjs';

const STATUS = `# Work
## Phase 0: foundations
- [x] Lint ^F1
  A note, not a row.
- [/] CI ^F2 who:curt
  - [ ] A part, not a row ^F2a
## Other heading
- [ ] not a phase row ^X1
## Phase 1: spec
- [ ] Spike ^S1 after:F2
- [-] Dropped ^S9
`;

describe('parseStatus', () => {
  it('reads phases and their rows, ignoring tables under other headings', () => {
    const phases = parseStatus(STATUS);
    expect(phases.map((p) => [p.number, p.title, p.rows.map((r) => `${r.id}${r.state}`)])).toEqual([
      [0, 'foundations', ['F1✅', 'F2🟨']],
      [1, 'spec', ['S1⬜']],
    ]);
  });

  it('parses the active and archived tasks into phases 0–8 with rows', () => {
    const phases = parseStatus(readFileSync('TASKS.md', 'utf8'), readFileSync('TASKS-done.md', 'utf8'));
    expect(phases.map((p) => p.number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(phases.every((p) => p.rows.length > 0)).toBe(true);
    expect(phases.flatMap((p) => p.rows.map((r) => r.id))).toContain('PL8');
    expect(phases[0].rows).toContainEqual(expect.objectContaining({ id: 'F1', state: '✅' }));
    expect(summarizePhase(phases[4]).done).toBe(true);
    expect(summarizePhase(phases[5]).done).toBe(true);
  });

  it('summarizes and finds the current phase', () => {
    const phases = parseStatus(STATUS);
    expect(summarizePhase(phases[0])).toMatchObject({ total: 2, done: false });
    expect(currentPhase(phases).number).toBe(0);
    phases[0].rows[1].state = '✅';
    expect(summarizePhase(phases[0]).done).toBe(true);
    expect(currentPhase(phases).number).toBe(1);
  });
});

const day = (n) => new Date(Date.UTC(2026, 11, 1) + n * 86400000).toISOString();

describe('live-check history', () => {
  it('measures the unbroken green streak ending at the newest check', () => {
    const history = [
      { environment: 'production', ok: false, checked_at: day(0) },
      { environment: 'production', ok: true, checked_at: day(1) },
      { environment: 'staging', ok: false, checked_at: day(5) },
      { environment: 'production', ok: true, checked_at: day(16) },
    ];
    expect(greenStreakDays(history, 'production')).toBe(15);
    expect(greenStreakDays(history, 'staging')).toBe(0);
    expect(greenStreakDays([], 'production')).toBe(0);
  });

  it('merges, dedupes, sorts and drops entries older than 30 days', () => {
    const now = Date.parse(day(40));
    const a = { environment: 'production', checked_at: day(5) };
    const b = { environment: 'production', checked_at: day(20) };
    const c = { environment: 'staging', checked_at: day(39) };
    expect(mergeHistory([b, a], [c, b, null], { now })).toEqual([b, c]);
  });

  it('keeps the newest entry per environment', () => {
    const latest = latestByEnvironment([
      { environment: 'production', checked_at: day(2), ok: true },
      { environment: 'production', checked_at: day(1), ok: false },
    ]);
    expect(latest.production.ok).toBe(true);
  });
});

describe('webGate', () => {
  const features = { features: [{ id: 'a', web: 'live' }, { id: 'b', web: '—' }, { id: 'c', web: 'planned' }] };

  it('lists web features still pending', () => {
    expect(webFeaturesPending(features).map((f) => f.id)).toEqual(['c']);
  });

  it('is unmet on the real repository today, item by item', () => {
    const phases = parseStatus(readFileSync('TASKS.md', 'utf8'), readFileSync('TASKS-done.md', 'utf8'));
    const matrix = JSON.parse(readFileSync('status/features.json', 'utf8'));
    const gate = webGate({ phases, features: matrix, history: [], decisions: readFileSync('status/decisions.md', 'utf8'), drills: readFileSync('docs/ops/family-drill.md', 'utf8') });
    expect(gate).toHaveLength(6);
    expect(gate.every((item) => item.ok === false)).toBe(true);
  });

  it('is met only when every item is', () => {
    const allDone = Array.from({ length: 8 }, (_, number) => ({ number, title: '', rows: [{ id: `X${number}`, state: '✅' }] }));
    allDone[6].rows.push({ id: 'FL3', state: '✅' });
    // PL8 records that the gate passed, so the gate does not wait on it.
    allDone[7].rows.push({ id: 'PL5', state: '✅' }, { id: 'PL8', state: '🟨' });
    const history = [{ environment: 'production', ok: true, checked_at: day(0) }, { environment: 'production', ok: true, checked_at: day(14) }];
    const live = { features: [{ web: 'live' }, { web: '—' }] };
    const evidence = { decisions: 'x\nSigned off for the app stores by the owner on 2027-03-01.\n', drills: '### Public drill on 2027-02-20\n' };
    expect(webGate({ phases: allDone, features: live, history, ...evidence }).every((item) => item.ok)).toBe(true);
    expect(webGate({ phases: allDone, features, history, ...evidence }).filter((item) => !item.ok)).toHaveLength(1);
    expect(webGate({ phases: allDone, features: live, history, ...evidence, drills: '### Drill on 2027-02-20\n' }).filter((item) => !item.ok).map((item) => item.label)).toEqual(['The family drill and a public-user drill are recorded']);
    expect(webGate({ phases: allDone, features: live, history, drills: evidence.drills }).filter((item) => !item.ok)).toHaveLength(1);
  });
});

describe('reports', () => {
  it('reads Vitest and Playwright totals', () => {
    expect(vitestTotals({ numTotalTests: 3, numPassedTests: 2, numFailedTests: 1, testResults: [{}] })).toEqual({ total: 3, passed: 2, failed: 1, files: 1 });
    expect(vitestTotals(null)).toBeNull();
    expect(playwrightTotals({ stats: { expected: 2, unexpected: 1, flaky: 0, skipped: 4 } })).toEqual({ total: 7, passed: 2, failed: 1, flaky: 0, skipped: 4 });
    expect(playwrightTotals({})).toBeNull();
  });

  it('counts parity values per platform', () => {
    expect(paritySummary({ features: [{ web: 'live', ios: 'web', android: 'planned' }, { web: 'live', ios: '—', android: 'planned' }] })).toEqual({
      web: { live: 2 },
      ios: { web: 1, '—': 1 },
      android: { planned: 2 },
    });
  });
});

describe('rendering helpers', () => {
  const pages = { 'TASKS.md': 'status.html', 'status/decisions.md': 'decisions.html' };
  const repo = 'https://github.com/o/r';

  it('rewrites links to rendered pages or GitHub, leaving absolute links alone', () => {
    expect(rewriteLink('../TASKS.md', 'todo/master_plan.md', pages, repo)).toBe('status.html');
    expect(rewriteLink('../status/decisions.md#decided', 'docs/requirements.md', pages, repo)).toBe('decisions.html#decided');
    expect(rewriteLink('spec/frame.md', 'AGENTS.md', pages, repo)).toBe('https://github.com/o/r/blob/main/spec/frame.md');
    expect(rewriteLink('https://notjustme.us', 'TASKS.md', pages, repo)).toBe('https://notjustme.us');
    expect(rewriteLink('#x', 'TASKS.md', pages, repo)).toBe('#x');
  });

  it('makes GitHub-style anchors and escapes HTML', () => {
    expect(slug('10. GitHub Pages status site')).toBe('10-github-pages-status-site');
    expect(slug('Phase 0: foundations (F)')).toBe('phase-0-foundations-f');
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
