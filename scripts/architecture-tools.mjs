import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs a pinned package's CLI with the same Node executable as the lint runner. */
export function runTool(entry, args) {
  const result = spawnSync(process.execPath, [join('node_modules', entry), ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const summary = `${entry} exited with ${result.signal ?? result.status}`;
    throw new Error([summary, result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n'));
  }
  return result.stdout;
}

/** Measures exact clones with jscpd's native fingerprints and occurrence counts. */
export function exactClones() {
  const output = mkdtempSync(join(tmpdir(), 'njm-clones-'));
  try {
    const baseline = join(output, 'clones.json');
    runTool('jscpd/run-jscpd.js', [
      '--mode', 'weak', '--kind', 'exact', '--min-lines', '8', '--min-tokens', '70', '--fail-on-empty',
      '--ignore', '**/*.test.js', '--reporters', 'json', '--output', output,
      '--baseline', baseline, '--update-baseline', 'src', 'witness/src', 'packages', 'frontend/js',
    ]);
    const { version, fingerprints } = JSON.parse(readFileSync(baseline, 'utf8'));
    if (version !== 2 || !fingerprints) throw new Error('Unexpected jscpd fingerprint format');
    const { duplicates } = JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8'));
    return {
      findings: new Map(Object.entries(fingerprints).map(([id, score]) => [
        id, { score, finding: `exact clone ${id} (${score} matching pairs)` },
      ])),
      errors: [],
      locations: duplicates.map(({ firstFile, secondFile, lines }) =>
        `${firstFile.name}:${firstFile.start} and ${secondFile.name}:${secondFile.start} (${lines} duplicate lines)`),
    };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

/** Measures unused exports by file and symbol, and reports unresolved imports as errors. */
export function unusedExports() {
  const report = runTool('knip/bin/knip.js', [
    '--no-progress', '--config', 'knip.json', '--include', 'exports,unresolved',
    '--reporter', 'json', '--no-exit-code',
  ]);
  const { issues } = JSON.parse(report);
  const findings = new Map();
  const errors = [];
  for (const { file, exports, unresolved } of issues) {
    for (const { name, line } of exports) {
      const id = `${file} | ${name}`;
      const score = (findings.get(id)?.score ?? 0) + 1;
      findings.set(id, { score, finding: `${file}:${line} unused export ${name}` });
    }
    for (const { name, line } of unresolved) errors.push(`${file}:${line} unresolved import ${name}`);
  }
  return { findings, errors };
}
