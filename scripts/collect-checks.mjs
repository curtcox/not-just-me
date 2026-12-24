#!/usr/bin/env node
/**
 * Runs the repository's checks and records each result in build-reports/checks.json for the status
 * site. It always exits 0, so the site still publishes when a check fails and shows the failure;
 * CI (ci.yml) is what blocks merges.
 *
 *   node scripts/collect-checks.mjs [--skip-e2e]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readHistory } from './live-check.mjs';

const REPORTS = 'build-reports';
const ARCHITECTURE_CURRENT = join(REPORTS, 'architecture-current.json');

/** The checks, in order. `env` adds variables for that command. */
export function checkList({ skipE2e = false } = {}) {
  const checks = [
    { name: 'File sizes', command: ['npm', 'run', 'check:file-sizes'] },
    { name: 'Lint', command: ['npm', 'run', 'lint', '--', '--report', ARCHITECTURE_CURRENT] },
    { name: 'Unit and integration tests', command: ['npx', 'vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${REPORTS}/vitest.json`] },
    { name: 'Conformance vectors current', command: ['npm', 'run', 'vectors:check'] },
    { name: 'Second implementation (Python) passes the vectors', command: ['npm', 'run', 'test:python'] },
    { name: 'Dependency audit', command: ['npm', 'audit', '--omit=dev'] },
  ];
  if (!skipE2e) {
    checks.push({
      name: 'Browser tests',
      command: ['npx', 'playwright', 'test', '--reporter=list,json', '--trace', 'off'],
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: `${REPORTS}/playwright.json`, GALLERY_DIR: `${REPORTS}/gallery` },
    });
  }
  return checks;
}

/**
 * The last lines of a command's output, for the builds page.
 * @param {string} text
 * @param {number} [lines]
 */
export function tail(text, lines = 40) {
  return text.split('\n').slice(-lines).join('\n').trim();
}

/** Keeps the latest collection for each of the 30 most recently checked revisions. */
export function mergeArchitectureHistory(previous, current) {
  const revisions = new Map();
  for (const entry of [...previous, current]) {
    if (entry?.git_sha && typeof entry.generated_at === 'string' && entry.metrics) revisions.set(entry.git_sha, entry);
  }
  return [...revisions.values()].sort((a, b) => b.generated_at.localeCompare(a.generated_at)).slice(0, 30);
}

async function main(argv) {
  mkdirSync(join(REPORTS, 'gallery'), { recursive: true });
  rmSync(ARCHITECTURE_CURRENT, { force: true });
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_SHA: sha } = process.env;
  const [owner, repository] = (repo || '').split('/');
  const historyURL = owner && repository && `https://${owner}.github.io/${repository}/architecture.json`;
  const previous = sha && historyURL ? await readHistory(historyURL) : [];
  const results = [];
  for (const check of checkList({ skipE2e: argv.includes('--skip-e2e') })) {
    const run = spawnSync(check.command[0], check.command.slice(1), { encoding: 'utf8', env: { ...process.env, ...check.env }, maxBuffer: 64 * 1024 * 1024 });
    const ok = run.status === 0;
    console.log(`${ok ? '✓' : '✗'} ${check.name}`);
    results.push({ name: check.name, ok, ...(ok ? {} : { output: tail(`${run.stdout || ''}\n${run.stderr || ''}`) }) });
  }
  const report = { generated_at: new Date().toISOString(), git_sha: sha || null, run_url: server && repo && run ? `${server}/${repo}/actions/runs/${run}` : null, checks: results };
  writeFileSync(join(REPORTS, 'checks.json'), `${JSON.stringify(report, null, 2)}\n`);
  const current = existsSync(ARCHITECTURE_CURRENT)
    ? { generated_at: report.generated_at, git_sha: sha || 'local', metrics: JSON.parse(readFileSync(ARCHITECTURE_CURRENT, 'utf8')) }
    : null;
  const history = mergeArchitectureHistory(previous, current);
  writeFileSync(join(REPORTS, 'architecture.json'), `${JSON.stringify({ history })}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main(process.argv.slice(2));
