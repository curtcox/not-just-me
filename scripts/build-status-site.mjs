#!/usr/bin/env node
/**
 * Builds the GitHub Pages status site (master plan §10) into _site/.
 *
 *   node scripts/build-status-site.mjs [--out _site] [--reports build-reports]
 *
 * Inputs: TASKS.md, TASKS-done.md, status/decisions.md, status/features.json, todo/master_plan.md,
 * docs/requirements.md, and, when present, build-reports/checks.json (scripts/collect-checks.mjs),
 * build-reports/architecture.json, build-reports/live.json and build-reports/gallery/*.png.
 * It never reads production data: only repository files, CI results and public health endpoints.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Marked } from 'marked';
import {
  STATES,
  currentPhase,
  escapeHtml,
  latestByEnvironment,
  greenStreakDays,
  parseStatus,
  paritySummary,
  playwrightTotals,
  rewriteLink,
  slug,
  summarizePhase,
  vitestTotals,
  webGate,
} from './status-data.mjs';

export const REPO_URL = 'https://github.com/curtcox/not-just-me';

/** Repository markdown files rendered as pages: path -> page. */
export const MARKDOWN_PAGES = {
  'TASKS.md': 'status.html',
  'TASKS-done.md': 'tasks-done.html',
  'todo/master_plan.md': 'plan.html',
  'status/decisions.md': 'decisions.html',
  'docs/requirements.md': 'requirements.html',
};

const NAV = [
  ['index.html', 'Overview'],
  ['status.html', 'Status'],
  ['plan.html', 'Plan'],
  ['decisions.html', 'Decisions'],
  ['requirements.html', 'Requirements'],
  ['parity.html', 'Parity'],
  ['builds.html', 'Builds'],
  ['live.html', 'Live checks'],
  ['gallery.html', 'UI gallery'],
];

const CSS = `:root{color-scheme:light dark;--fg:#1d1d1f;--bg:#fbfbf8;--muted:#666;--line:#ddd;--ok:#1d7a3a;--bad:#b3261e;--accent:#24577a}
@media (prefers-color-scheme:dark){:root{--fg:#eee;--bg:#16181a;--muted:#aaa;--line:#333;--ok:#6fd08c;--bad:#ff8a80;--accent:#8cc4ea}}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}
header{border-bottom:1px solid var(--line);padding:.75rem 1.25rem}header strong{margin-right:1rem}
nav a{margin-right:.9rem;color:var(--accent);text-decoration:none}nav a[aria-current]{font-weight:700;text-decoration:underline}
main{max-width:64rem;margin:0 auto;padding:1.5rem 1.25rem 4rem}a{color:var(--accent)}
table{border-collapse:collapse;margin:1rem 0;display:block;overflow-x:auto}th,td{border:1px solid var(--line);padding:.3rem .6rem;text-align:left;vertical-align:top}
pre{overflow-x:auto;border:1px solid var(--line);padding:.75rem}code{font-size:.92em}
.ok{color:var(--ok)}.bad{color:var(--bad)}.muted{color:var(--muted)}
.bar{display:flex;height:.8rem;width:14rem;border:1px solid var(--line)}.bar span{display:block}
.s-done{background:var(--ok)}.s-progress{background:#d9a400}.s-blocked{background:var(--bad)}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));gap:1rem}.gallery img{width:100%;border:1px solid var(--line)}
footer{color:var(--muted);font-size:.85rem;margin-top:3rem}`;

/**
 * A complete page.
 * @param {{file: string, title: string, body: string, generatedAt: string, sha?: string}} page
 */
export function layout({ file, title, body, generatedAt, sha }) {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === file ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const commit = sha ? ` from <a href="${REPO_URL}/commit/${escapeHtml(sha)}">${escapeHtml(sha.slice(0, 7))}</a>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Not Just Me status</title><link rel="stylesheet" href="site.css"></head>
<body><header><strong>Not Just Me · build and status</strong><nav>${nav}</nav></header>
<main>${body}<footer>Generated ${escapeHtml(generatedAt)}${commit}. Build and status information only: no user data, procedures or places (master plan §10). The product is at <a href="https://notjustme.us">notjustme.us</a>.</footer></main>
</body></html>
`;
}

/**
 * Renders a repository markdown file, rewriting links to other rendered pages or to GitHub.
 * @param {string} markdown
 * @param {string} fromPath
 */
export function renderMarkdown(markdown, fromPath) {
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === 'link') token.href = rewriteLink(token.href, fromPath, MARKDOWN_PAGES, REPO_URL);
    },
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        return `<h${depth} id="${slug(html)}">${html}</h${depth}>\n`;
      },
    },
  });
  return marked.parse(markdown);
}

function badge(ok, yes = 'pass', no = 'fail') {
  return ok ? `<span class="ok">✓ ${yes}</span>` : `<span class="bad">✗ ${no}</span>`;
}

function progressBar(summary) {
  const width = (n) => (summary.total ? (100 * n) / summary.total : 0);
  return `<div class="bar" role="img" aria-label="${summary.counts['✅']} of ${summary.total} done"><span class="s-done" style="width:${width(summary.counts['✅'])}%"></span><span class="s-progress" style="width:${width(summary.counts['🟨'])}%"></span><span class="s-blocked" style="width:${width(summary.counts['⛔'])}%"></span></div>`;
}

function phaseTable(phases) {
  const rows = phases.map(summarizePhase).map((s) => `<tr><td>${s.number}</td><td>${escapeHtml(s.title)}</td><td>${progressBar(s)}</td><td>${s.counts['✅']} / ${s.total}${s.counts['🟨'] ? `, ${s.counts['🟨']} in progress` : ''}${s.counts['⛔'] ? `, <span class="bad">${s.counts['⛔']} blocked</span>` : ''}</td></tr>`);
  return `<table><thead><tr><th>Phase</th><th>Name</th><th>Progress</th><th>Done</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function gateList(gate) {
  return `<ul>${gate.map((item) => `<li>${badge(item.ok, 'met', 'not met')} ${escapeHtml(item.label)} <span class="muted">(${escapeHtml(item.detail)})</span></li>`).join('')}</ul>`;
}

function environmentTable(latest) {
  const envs = ['production', 'staging'];
  const rows = envs.map((env) => {
    const entry = latest[env];
    if (!entry) return `<tr><td>${env}</td><td colspan="4" class="muted">no checks yet</td></tr>`;
    const sha = entry.git_sha ? `<a href="${REPO_URL}/commit/${escapeHtml(entry.git_sha)}">${escapeHtml(entry.git_sha.slice(0, 7))}</a>` : '<span class="muted">none</span>';
    return `<tr><td>${env}</td><td><a href="${escapeHtml(entry.url)}">${escapeHtml(entry.url)}</a></td><td>${badge(entry.ok, 'up', escapeHtml(entry.error || `HTTP ${entry.status}`))}</td><td>${sha}</td><td>${escapeHtml(entry.checked_at)}</td></tr>`;
  });
  return `<table><thead><tr><th>Environment</th><th>URL</th><th>Health</th><th>Deployed commit</th><th>Checked</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function checksSummary(checks) {
  if (!checks) return '<p class="muted">No CI results in this build.</p>';
  const items = checks.checks.map((c) => `<li>${badge(c.ok)} ${escapeHtml(c.name)}</li>`).join('');
  const run = checks.run_url ? ` <a href="${escapeHtml(checks.run_url)}">workflow run</a>` : '';
  return `<ul>${items}</ul><p class="muted">Collected ${escapeHtml(checks.generated_at)}.${run}</p>`;
}

/** @param {any} data */
function overviewPage(data) {
  const phase = currentPhase(data.phases);
  const now = phase ? `Phase ${phase.number}: ${escapeHtml(phase.title)} (${phase.counts['✅']} of ${phase.total} done)` : 'All phases done';
  return `<h1>Overview</h1><p><strong>Now:</strong> ${now}</p>
<h2>Phases</h2>${phaseTable(data.phases)}
<h2>Web gate (before any app-store release)</h2>${gateList(data.gate)}
<h2>Environments</h2>${environmentTable(data.latest)}
<h2>Latest checks</h2>${checksSummary(data.checks)}
<h2>Coming to this site</h2><p class="muted">Conformance vectors (phase 1), witness key fingerprints (phase 3), security review log (phase 6), mobile builds (phase 8).</p>`;
}

/** @param {any} data */
function statusPage(data) {
  return `${phaseTable(data.phases)}${renderMarkdown(data.markdown['TASKS.md'], 'TASKS.md')}`;
}

/** @param {any} data */
function parityPage(data) {
  const summary = paritySummary(data.features);
  const counts = (platform) => Object.entries(summary[platform]).map(([value, n]) => `${escapeHtml(value)}: ${n}`).join(', ');
  const cell = (value) => (value === 'live' ? `<span class="ok">live</span>` : escapeHtml(value));
  const rows = data.features.features.map((f) => `<tr><td>${escapeHtml(f.name)}</td><td>${cell(f.web)}</td><td>${cell(f.ios)}</td><td>${cell(f.android)}</td></tr>`).join('');
  return `<h1>Web, iOS and Android parity</h1><p>From <a href="${REPO_URL}/blob/main/status/features.json">status/features.json</a>. “web” in a native column means the app uses the web implementation unchanged; “—” means not possible or not offered there.</p>
<ul><li>Web: ${counts('web')}</li><li>iOS: ${counts('ios')}</li><li>Android: ${counts('android')}</li></ul>
<table><thead><tr><th>Feature</th><th>Web</th><th>iOS</th><th>Android</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** @param {any} data */
function architectureHistory(report) {
  if (!report?.history.length) return '<p class="muted">No architecture results yet.</p>';
  const tools = ['eslint', 'jscpd', 'knip', 'checkJs'];
  const rows = report.history.map(({ generated_at: date, git_sha: sha, metrics }) => {
    const cells = tools.map((tool) => {
      const metric = metrics[tool];
      return `<td>${escapeHtml(metric?.findings ?? '—')} / ${Object.keys(metric?.baseline ?? {}).length}</td>`;
    });
    return `<tr><td>${escapeHtml(date)}</td><td><code>${escapeHtml(sha.slice(0, 12))}</code></td>${cells.join('')}</tr>`;
  });
  return `<p>Findings / baseline entries for up to 30 checked revisions. <a href="architecture.json">Download full baseline history</a>.</p>
<table><thead><tr><th>Collected</th><th>Commit</th><th>ESLint</th><th>jscpd</th><th>Knip</th><th>checkJs</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

/** @param {any} data */
function buildsPage(data) {
  const checks = data.checks;
  let body = `<h1>Builds</h1>${checksSummary(checks)}`;
  const unit = vitestTotals(data.reports.vitest);
  const e2e = playwrightTotals(data.reports.playwright);
  const totals = (label, t) => (t ? `<tr><td>${label}</td><td>${t.total}</td><td class="ok">${t.passed}</td><td class="${t.failed ? 'bad' : ''}">${t.failed}</td></tr>` : `<tr><td>${label}</td><td colspan="3" class="muted">not run</td></tr>`);
  body += `<h2>Tests</h2><table><thead><tr><th>Suite</th><th>Total</th><th>Passed</th><th>Failed</th></tr></thead><tbody>${totals('Unit and integration (Vitest)', unit)}${totals('Browser (Playwright)', e2e)}</tbody></table>`;
  if (data.reports.vitest?.testResults) {
    const files = data.reports.vitest.testResults.map((file) => {
      const name = file.name.replace(/^.*?\/(src|scripts|packages|spec)\//, '$1/');
      const failed = file.assertionResults.filter((a) => a.status === 'failed').length;
      return `<tr><td>${escapeHtml(name)}</td><td>${file.assertionResults.length}</td><td class="${failed ? 'bad' : ''}">${failed}</td></tr>`;
    });
    body += `<h2>Test files</h2><table><thead><tr><th>File</th><th>Tests</th><th>Failed</th></tr></thead><tbody>${files.join('')}</tbody></table>`;
  }
  if (checks) {
    for (const check of checks.checks.filter((c) => !c.ok && c.output)) body += `<h2>${escapeHtml(check.name)} output</h2><pre>${escapeHtml(check.output)}</pre>`;
  }
  body += `<h2>Architecture checks</h2>${architectureHistory(data.architecture)}`;
  return body;
}

/** @param {any} data */
function livePage(data) {
  const streak = (env) => greenStreakDays(data.history, env).toFixed(1);
  const recent = [...data.history].reverse().slice(0, 96);
  const rows = recent.map((e) => `<tr><td>${escapeHtml(e.checked_at)}</td><td>${escapeHtml(e.environment)}</td><td>${badge(e.ok, 'ok', escapeHtml(e.failed?.length ? `failing: ${e.failed.join(', ')}` : e.error || `HTTP ${e.status}`))}</td><td>${e.ms ?? ''}</td><td>${escapeHtml((e.git_sha || '').slice(0, 7))}</td></tr>`);
  return `<h1>Live checks</h1><p>Hourly checks of each environment, kept for 30 days: <code>/health</code>, <code>/version</code>, the config's vault key and time witness, the witness itself, the app page's security policy and the DBA domain file. Green means all of them.</p>
<ul><li>Production green streak: ${streak('production')} days (the web gate needs 14)</li><li>Staging green streak: ${streak('staging')} days</li></ul>
${environmentTable(data.latest)}<h2>Recent checks</h2>${rows.length ? `<table><thead><tr><th>Checked</th><th>Environment</th><th>Health</th><th>ms</th><th>Commit</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p class="muted">No checks yet.</p>'}`;
}

/** @param {any} data */
function galleryPage(data) {
  if (!data.gallery.length) return '<h1>UI gallery</h1><p class="muted">No screenshots in this build.</p>';
  const items = data.gallery.map((name) => `<figure><a href="gallery/${escapeHtml(name)}"><img src="gallery/${escapeHtml(name)}" alt="${escapeHtml(name)}" loading="lazy"></a><figcaption>${escapeHtml(name.replace(/\.png$/, ''))}</figcaption></figure>`).join('');
  return `<h1>UI gallery</h1><p>Every screen and state, captured by Playwright on each build, at phone and desktop sizes.</p><div class="gallery">${items}</div>`;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Reads every input. Missing CI reports are allowed; missing repository files are not.
 * @param {{root: string, reports: string}} dirs
 */
export function loadData({ root, reports }) {
  const markdown = Object.fromEntries(Object.keys(MARKDOWN_PAGES).map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  const phases = parseStatus(markdown['TASKS.md'], markdown['TASKS-done.md']);
  const features = JSON.parse(readFileSync(join(root, 'status/features.json'), 'utf8'));
  const history = readJson(join(reports, 'live.json'))?.history || [];
  const galleryDir = join(reports, 'gallery');
  const gallery = existsSync(galleryDir) ? readdirSync(galleryDir).filter((name) => name.endsWith('.png')).sort() : [];
  return {
    markdown,
    phases,
    features,
    history,
    latest: latestByEnvironment(history),
    gate: webGate({ phases, features, history, decisions: markdown['status/decisions.md'], drills: readFileSync(join(root, 'docs/ops/family-drill.md'), 'utf8') }),
    checks: readJson(join(reports, 'checks.json')),
    architecture: readJson(join(reports, 'architecture.json')),
    reports: { vitest: readJson(join(reports, 'vitest.json')), playwright: readJson(join(reports, 'playwright.json')) },
    gallery,
    galleryDir,
  };
}

/**
 * Writes the site.
 * @param {ReturnType<typeof loadData>} data
 * @param {{out: string, generatedAt?: string, sha?: string}} options
 * @returns {string[]} files written
 */
export function writeSite(data, { out, generatedAt = new Date().toISOString(), sha }) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const pages = {
    'index.html': ['Overview', overviewPage(data)],
    'status.html': ['Status', statusPage(data)],
    'tasks-done.html': ['Completed tasks', renderMarkdown(data.markdown['TASKS-done.md'], 'TASKS-done.md')],
    'plan.html': ['Plan', renderMarkdown(data.markdown['todo/master_plan.md'], 'todo/master_plan.md')],
    'decisions.html': ['Decisions', renderMarkdown(data.markdown['status/decisions.md'], 'status/decisions.md')],
    'requirements.html': ['Requirements', renderMarkdown(data.markdown['docs/requirements.md'], 'docs/requirements.md')],
    'parity.html': ['Parity', parityPage(data)],
    'builds.html': ['Builds', buildsPage(data)],
    'live.html': ['Live checks', livePage(data)],
    'gallery.html': ['UI gallery', galleryPage(data)],
  };
  const written = [];
  const write = (name, content) => {
    writeFileSync(join(out, name), content);
    written.push(name);
  };
  for (const [file, [title, body]] of Object.entries(pages)) write(file, layout({ file, title, body, generatedAt, sha }));
  write('site.css', CSS);
  write('.nojekyll', '');
  // Machine-readable copies. live.json is also where the next build's live check reads history.
  const phaseSummaries = data.phases.map(summarizePhase).map((s) => ({ ...s, counts: Object.fromEntries(Object.entries(s.counts).map(([k, v]) => [STATES[k], v])) }));
  write('status.json', `${JSON.stringify({ generated_at: generatedAt, git_sha: sha || null, phases: phaseSummaries, web_gate: data.gate, latest: data.latest }, null, 2)}\n`);
  write('live.json', `${JSON.stringify({ history: data.history })}\n`);
  if (data.checks) write('checks.json', `${JSON.stringify(data.checks, null, 2)}\n`);
  if (data.architecture) write('architecture.json', `${JSON.stringify(data.architecture)}\n`);
  if (data.gallery.length) {
    mkdirSync(join(out, 'gallery'));
    for (const name of data.gallery) copyFileSync(join(data.galleryDir, name), join(out, 'gallery', name));
  }
  return written;
}

function main(argv) {
  const option = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const out = option('--out', '_site');
  const data = loadData({ root: '.', reports: option('--reports', 'build-reports') });
  const written = writeSite(data, { out, sha: process.env.GITHUB_SHA });
  console.log(`Status site: ${written.length} files in ${out}/ (${data.gallery.length} screenshots, ${data.history.length} live checks).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main(process.argv.slice(2));
