import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadData, renderMarkdown, writeSite } from './build-status-site.mjs';

const temp = mkdtempSync(join(tmpdir(), 'njm-site-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('status site', () => {
  it('builds every page from the repository alone', () => {
    const out = join(temp, 'bare');
    const written = writeSite(loadData({ root: '.', reports: join(temp, 'no-reports') }), { out, generatedAt: '2026-12-06T00:00:00Z', sha: 'abcdef1234' });
    for (const page of ['index.html', 'status.html', 'tasks-done.html', 'plan.html', 'decisions.html', 'requirements.html', 'parity.html', 'builds.html', 'live.html', 'gallery.html', 'site.css', '.nojekyll', 'status.json', 'live.json']) {
      expect(written).toContain(page);
    }
    const index = readFileSync(join(out, 'index.html'), 'utf8');
    expect(index).toContain('Phase 0: foundations');
    expect(index).toContain('Web gate');
    expect(index).toContain('no checks yet');
    expect(readFileSync(join(out, 'status.html'), 'utf8')).toContain('href="tasks-done.html"');
    expect(readFileSync(join(out, 'tasks-done.html'), 'utf8')).toContain('Phase 4: lifecycle and changes');
    const status = JSON.parse(readFileSync(join(out, 'status.json'), 'utf8'));
    expect(status.phases).toHaveLength(9);
    expect(status.web_gate.every((item) => item.ok === false)).toBe(true);
  });

  it('shows CI results, live checks and screenshots when present', () => {
    const reports = join(temp, 'reports');
    mkdirSync(join(reports, 'gallery'), { recursive: true });
    writeFileSync(join(reports, 'gallery', 'holding-page-phone.png'), 'png');
    writeFileSync(join(reports, 'checks.json'), JSON.stringify({ generated_at: 'now', checks: [{ name: 'Lint', ok: false, output: 'x.js <bad>' }, { name: 'File sizes', ok: true }] }));
    writeFileSync(join(reports, 'vitest.json'), JSON.stringify({ numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, testResults: [{ name: '/repo/src/a.test.js', assertionResults: [{ status: 'passed' }, { status: 'passed' }] }] }));
    writeFileSync(join(reports, 'live.json'), JSON.stringify({ history: [{ environment: 'production', url: 'https://notjustme.us', ok: true, status: 200, checked_at: '2026-12-06T00:00:00Z', git_sha: '0123456789' }] }));
    const architecture = { history: [
      { git_sha: 'new-revision', generated_at: '2026-12-06T00:00:00Z', metrics: { eslint: { findings: 0, baseline: {} } } },
      { git_sha: 'old-revision', generated_at: '2026-12-05T00:00:00Z', metrics: { eslint: { findings: 2, baseline: { one: 21, two: 22 } } } },
    ] };
    writeFileSync(join(reports, 'architecture.json'), JSON.stringify(architecture));
    const out = join(temp, 'full');
    writeSite(loadData({ root: '.', reports }), { out });
    const builds = readFileSync(join(out, 'builds.html'), 'utf8');
    expect(builds).toContain('src/a.test.js');
    expect(builds).toContain('x.js &lt;bad&gt;');
    expect(builds).toContain('href="architecture.json"');
    expect(builds).toContain('<code>new-revision</code></td><td>0 / 0</td>');
    expect(builds).toContain('<code>old-revision</code></td><td>2 / 2</td>');
    expect(JSON.parse(readFileSync(join(out, 'architecture.json'), 'utf8'))).toEqual(architecture);
    expect(readFileSync(join(out, 'live.html'), 'utf8')).toContain('0123456');
    expect(readFileSync(join(out, 'gallery.html'), 'utf8')).toContain('gallery/holding-page-phone.png');
    expect(readFileSync(join(out, 'gallery', 'holding-page-phone.png'), 'utf8')).toBe('png');
  });

  it('renders markdown with anchors and site-relative links', () => {
    const html = renderMarkdown('## 9. Web gate\n\nSee [status](../TASKS.md) and [spec](../spec/x.md).', 'todo/master_plan.md');
    expect(html).toContain('<h2 id="9-web-gate">');
    expect(html).toContain('href="status.html"');
    expect(html).toContain('href="https://github.com/curtcox/not-just-me/blob/main/spec/x.md"');
  });
});
