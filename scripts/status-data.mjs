/**
 * Pure functions that turn the repository's status files, CI reports and live-check history into
 * the data the GitHub Pages status site shows (master plan §10). No I/O here, so it is all tested.
 */

import { DAY_MS } from '../packages/core/src/durations.js';

export const STATES = { '⬜': 'not started', '🟨': 'in progress', '✅': 'done', '⛔': 'blocked' };

/** Tasklines boxes and the states they show as. A dropped task (`[-]`) is not a row. */
const BOXES = { ' ': '⬜', '/': '🟨', x: '✅', X: '✅' };

/**
 * Phases and rows from Tasklines documents. Matching phase headings share one row list.
 * Parts (indented tasks) and notes are not rows.
 * @param {string} markdown
 * @param {string} [archive]
 * @returns {{number: number, title: string, rows: {id: string, item: string, state: string}[]}[]}
 */
export function parseStatus(markdown, archive = '') {
  const phases = new Map();
  let current = null;
  for (const line of `${markdown}\n## Archive\n${archive}`.split('\n')) {
    const heading = /^##\s+Phase\s+(\d+):\s*(.+?)\s*$/.exec(line);
    if (heading) {
      const number = Number(heading[1]);
      current = phases.get(number) ?? { number, title: heading[2], rows: [] };
      phases.set(number, current);
      continue;
    }
    if (/^##\s/.test(line)) current = null;
    if (!current) continue;
    const task = /^- \[(.)\] (.*?) \^([A-Za-z0-9_.-]+)(?:\s|$)/.exec(line);
    if (task && BOXES[task[1]]) current.rows.push({ id: task[3], item: task[2], state: BOXES[task[1]] });
  }
  return [...phases.values()].sort((a, b) => a.number - b.number);
}

/**
 * Counts per state and whether the phase is done (every row ✅).
 * @param {ReturnType<typeof parseStatus>[number]} phase
 */
export function summarizePhase(phase) {
  const counts = Object.fromEntries(Object.keys(STATES).map((symbol) => [symbol, 0]));
  for (const row of phase.rows) counts[row.state] += 1;
  const total = phase.rows.length;
  return { number: phase.number, title: phase.title, total, counts, done: total > 0 && counts['✅'] === total };
}

/**
 * The phase being worked on: the first one that is not done.
 * @param {ReturnType<typeof parseStatus>} phases
 */
export function currentPhase(phases) {
  return phases.map(summarizePhase).find((summary) => !summary.done) || null;
}

/** @param {ReturnType<typeof parseStatus>} phases @param {string} id */
function rowDone(phases, id) {
  return phases.some((phase) => phase.rows.some((row) => row.id === id && row.state === '✅'));
}

/**
 * Features the web gate still waits for: web value not '—' and not 'live'.
 * @param {{features: {id: string, name: string, web: string}[]}} matrix
 */
export function webFeaturesPending(matrix) {
  return matrix.features.filter((feature) => feature.web !== '—' && feature.web !== 'live');
}

/**
 * How long an environment's live checks have been green without a break, in days, ending at the
 * newest check. Zero when the newest check failed or there is none.
 * @param {{environment: string, ok: boolean, checked_at: string}[]} history
 * @param {string} environment
 */
export function greenStreakDays(history, environment) {
  const checks = history.filter((entry) => entry.environment === environment).sort((a, b) => b.checked_at.localeCompare(a.checked_at));
  if (!checks.length || !checks[0].ok) return 0;
  let oldest = checks[0];
  for (const check of checks) {
    if (!check.ok) break;
    oldest = check;
  }
  return (Date.parse(checks[0].checked_at) - Date.parse(oldest.checked_at)) / DAY_MS;
}

/**
 * The web gate checklist (master plan §9). Every item is computed from repository files or the
 * live-check history, so the site never claims more than the evidence shows.
 * PL8 (the gate passes) is left out of "phases 0–7 are done", which it would otherwise wait on.
 * @param {{phases: ReturnType<typeof parseStatus>, features: {features: object[]}, history: object[], decisions?: string, drills?: string}} input
 *   decisions: status/decisions.md; drills: docs/ops/family-drill.md
 * @returns {{label: string, ok: boolean, detail: string}[]}
 */
export function webGate({ phases, features, history, decisions = '', drills = '' }) {
  const pending = webFeaturesPending(features);
  const early = phases.filter((phase) => phase.number <= 7).map((phase) => summarizePhase({ ...phase, rows: phase.rows.filter((row) => row.id !== 'PL8') }));
  const notDone = early.filter((summary) => !summary.done);
  const streak = greenStreakDays(history, 'production');
  const publicDrill = /^### Public drill on \d{4}-\d{2}-\d{2}/m.test(drills);
  const signedOff = /^Signed off for the app stores by the owner on (\d{4}-\d{2}-\d{2})/m.exec(decisions);
  return [
    { label: 'Every web-possible feature is live on notjustme.us', ok: pending.length === 0, detail: pending.length ? `${pending.length} not live yet` : 'all live' },
    { label: 'Phases 0–7 are done', ok: early.length > 0 && notDone.length === 0, detail: notDone.length ? `waiting for phase ${notDone.map((s) => s.number).join(', ')}` : 'done' },
    { label: 'Production live checks green for 14 days', ok: streak >= 14, detail: `${streak.toFixed(1)} days` },
    { label: 'External security review closed (PL5)', ok: rowDone(phases, 'PL5'), detail: rowDone(phases, 'PL5') ? 'done' : 'not done' },
    { label: 'The family drill and a public-user drill are recorded', ok: rowDone(phases, 'FL3') && publicDrill, detail: `family drill ${rowDone(phases, 'FL3') ? 'done' : 'not done'}; public-user drill ${publicDrill ? 'recorded' : 'not recorded'}` },
    { label: 'The owner has signed off in status/decisions.md', ok: !!signedOff, detail: signedOff ? `on ${signedOff[1]}` : 'not signed off' },
  ];
}

/**
 * Counts of feature values per platform for the parity page.
 * @param {{features: {web: string, ios: string, android: string}[]}} matrix
 */
export function paritySummary(matrix) {
  const summary = {};
  for (const platform of ['web', 'ios', 'android']) {
    summary[platform] = {};
    for (const feature of matrix.features) summary[platform][feature[platform]] = (summary[platform][feature[platform]] || 0) + 1;
  }
  return summary;
}

/**
 * Appends new live-check entries to the earlier history and drops entries older than `keepDays`.
 * @param {object[]} previous
 * @param {object[]} added
 * @param {{now?: number, keepDays?: number}} [options]
 */
export function mergeHistory(previous, added, { now = Date.now(), keepDays = 30 } = {}) {
  const cutoff = now - keepDays * DAY_MS;
  const seen = new Set();
  return [...previous, ...added]
    .filter((entry) => entry && typeof entry.checked_at === 'string' && Date.parse(entry.checked_at) >= cutoff)
    .filter((entry) => {
      const key = `${entry.environment}@${entry.checked_at}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.checked_at.localeCompare(b.checked_at));
}

/**
 * The newest check per environment.
 * @param {{environment: string, checked_at: string}[]} history
 */
export function latestByEnvironment(history) {
  const latest = {};
  for (const entry of history) {
    if (!latest[entry.environment] || latest[entry.environment].checked_at < entry.checked_at) latest[entry.environment] = entry;
  }
  return latest;
}

/**
 * Test totals from a Vitest JSON report, or null.
 * @param {any} report
 */
export function vitestTotals(report) {
  if (!report || typeof report.numTotalTests !== 'number') return null;
  return { total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, files: report.testResults?.length ?? 0 };
}

/**
 * Test totals from a Playwright JSON report, or null.
 * @param {any} report
 */
export function playwrightTotals(report) {
  const stats = report?.stats;
  if (!stats || typeof stats.expected !== 'number') return null;
  const failed = stats.unexpected || 0;
  return { total: stats.expected + failed + (stats.flaky || 0) + (stats.skipped || 0), passed: stats.expected, failed, flaky: stats.flaky || 0, skipped: stats.skipped || 0 };
}

/**
 * Where a link in one of the rendered markdown files should point on the status site.
 * @param {string} href the link as written
 * @param {string} fromPath repository path of the file containing the link
 * @param {Record<string, string>} pages repository path -> page file on the site
 * @param {string} repoUrl e.g. https://github.com/curtcox/not-just-me
 */
export function rewriteLink(href, fromPath, pages, repoUrl) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return href;
  const [pathPart, hash] = href.split('#');
  const base = fromPath.split('/').slice(0, -1);
  for (const segment of pathPart.split('/')) {
    if (segment === '..') base.pop();
    else if (segment && segment !== '.') base.push(segment);
  }
  const resolved = base.join('/');
  const suffix = hash ? `#${hash}` : '';
  if (pages[resolved]) return `${pages[resolved]}${suffix}`;
  return `${repoUrl}/blob/main/${resolved}${suffix}`;
}

/**
 * GitHub-style heading anchor.
 * @param {string} text
 */
export function slug(text) {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

/**
 * Escapes text for HTML.
 * @param {unknown} value
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
