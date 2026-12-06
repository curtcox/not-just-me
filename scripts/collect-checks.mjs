#!/usr/bin/env node
/**
 * Runs the repository's checks and records each result in build-reports/checks.json for the status
 * site. It always exits 0, so the site still publishes when a check fails and shows the failure;
 * CI (ci.yml) is what blocks merges.
 *
 *   node scripts/collect-checks.mjs [--skip-e2e]
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPORTS = 'build-reports';

/** The checks, in order. `env` adds variables for that command. */
export function checkList({ skipE2e = false } = {}) {
  const checks = [
    { name: 'File sizes', command: ['npm', 'run', 'check:file-sizes'] },
    { name: 'Lint', command: ['npm', 'run', 'lint'] },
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

function main(argv) {
  mkdirSync(join(REPORTS, 'gallery'), { recursive: true });
  const results = [];
  for (const check of checkList({ skipE2e: argv.includes('--skip-e2e') })) {
    const run = spawnSync(check.command[0], check.command.slice(1), { encoding: 'utf8', env: { ...process.env, ...check.env }, maxBuffer: 64 * 1024 * 1024 });
    const ok = run.status === 0;
    console.log(`${ok ? '✓' : '✗'} ${check.name}`);
    results.push({ name: check.name, ok, ...(ok ? {} : { output: tail(`${run.stdout || ''}\n${run.stderr || ''}`) }) });
  }
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_SHA: sha } = process.env;
  const report = { generated_at: new Date().toISOString(), git_sha: sha || null, run_url: server && repo && run ? `${server}/${repo}/actions/runs/${run}` : null, checks: results };
  writeFileSync(join(REPORTS, 'checks.json'), `${JSON.stringify(report, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main(process.argv.slice(2));
