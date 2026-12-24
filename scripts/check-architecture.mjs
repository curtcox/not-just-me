import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ESLint } from 'eslint';
import { increases, newAllowances, tightenedBaseline } from './architecture-baseline.mjs';
import { exactClones, runTool, unusedExports } from './architecture-tools.mjs';

const BASELINE_PATH = 'scripts/architecture-baseline.json';
const METRIC_MESSAGES = {
  complexity: /^(.*?) has a complexity of (\d+)\./,
  'max-statements': /^(.*?) has too many statements \((\d+)\)\./,
};

/** Lint sources and collect the scores of functions that exceed the two baselined limits. */
export async function lintSources() {
  const eslint = new ESLint();
  const results = await eslint.lintFiles(['.']);
  const findings = new Map();
  const errors = [];
  for (const result of results) {
    const path = relative(process.cwd(), result.filePath).replaceAll('\\', '/');
    const sourceLines = result.source?.split('\n');
    for (const message of result.messages) {
      const location = `${path}:${message.line ?? 1}:${message.column ?? 1}`;
      const finding = `${location} ${message.ruleId || 'parse'}: ${message.message}`;
      const metric = METRIC_MESSAGES[message.ruleId]?.exec(message.message);
      if (!metric) {
        if (message.severity === 2) errors.push(finding);
        else console.warn(finding);
        continue;
      }
      const [, subject, score] = metric;
      const named = subject.includes("'");
      const signature = named ? subject : sourceLines[message.line - 1].slice(0, message.endColumn - 1).trim().replace(/\s+/g, ' ');
      const id = `${path} | ${message.ruleId} | ${signature}`;
      if (findings.has(id)) {
        errors.push(`${finding} (ambiguous baseline identity, give the function a distinct name)`);
        continue;
      }
      findings.set(id, { score: Number(score), finding });
    }
  }
  return { findings, errors };
}

const CHECKS = { eslint: lintSources, jscpd: exactClones, knip: unusedExports };

function readBaseline() {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  if (Object.keys(baseline).some((name) => !Object.hasOwn(CHECKS, name))) {
    throw new Error(`Unknown check in ${BASELINE_PATH}`);
  }
  for (const check of Object.keys(CHECKS)) {
    const entries = baseline[check];
    if (!entries || Array.isArray(entries) || typeof entries !== 'object' ||
      Object.values(entries).some((score) => !Number.isSafeInteger(score) || score < 1)) {
      throw new Error(`Invalid ${check} allowances in ${BASELINE_PATH}`);
    }
  }
  return baseline;
}

async function checkArchitecture(update, reportPath) {
  const baseline = readBaseline();
  const problems = [];
  const stale = [];
  const next = {};
  const report = {};
  for (const [name, check] of Object.entries(CHECKS)) {
    const { findings, errors, locations = [] } = await check();
    problems.push(...errors);
    const current = Object.fromEntries([...findings].map(([id, { score }]) => [id, score]));
    const allowance = baseline[name];
    report[name] = { findings: findings.size + errors.length, baseline: allowance };
    for (const [id, score] of increases(current, allowance)) {
      problems.push(`${findings.get(id).finding} (allowed score ${allowance[id] ?? 0}, found ${score})`);
    }
    next[name] = tightenedBaseline(current, allowance);
    for (const [id, score] of increases(allowance, current)) {
      stale.push(`${id} decreased from ${score} to ${current[id] ?? 0}`);
    }
    console.log(`${name}: ${findings.size} baseline-eligible findings`);
    for (const location of locations) console.log(`  ${location}`);
    for (const [id, { score, finding }] of findings) {
      if (Object.hasOwn(allowance, id) && score <= allowance[id]) console.log(`  Known: ${finding}`);
    }
  }
  report.checkJs = { findings: 0, baseline: {} };
  try {
    runTool('typescript/bin/tsc', ['--project', 'tsconfig.checkjs.json', '--pretty', 'false']);
    console.log('checkJs: zero diagnostics');
  } catch (error) {
    problems.push(error.message);
    report.checkJs.findings = error.message.match(/^.*\berror TS\d+:/gm)?.length ?? null;
  }
  if (problems.length) console.error(problems.join('\n'));
  if (stale.length) {
    if (update && !problems.length) {
      writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
      console.log(`Lowered ${stale.length} allowances in ${BASELINE_PATH}`);
    } else {
      console.error(stale.join('\n'));
      console.error('Run npm run lint -- --update-baseline after fixing new findings.');
    }
  }
  if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return problems.length || (stale.length && !update) ? 1 : 0;
}

function checkBaselineAgainst(ref) {
  const baseline = readBaseline();
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const base = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
  if (!git('ls-tree', base, '--', BASELINE_PATH)) {
    console.log('Architecture baseline introduced after the base revision.');
    return 0;
  }
  const previous = JSON.parse(git('show', `${base}:${BASELINE_PATH}`));
  const additions = newAllowances(baseline, previous);
  if (additions.length) {
    console.error(additions.join('\n'));
    return 1;
  }
  console.log('Architecture baseline has no new or increased allowances.');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { values: { 'update-baseline': update, 'baseline-against': base, report } } = parseArgs({
      options: {
        'update-baseline': { type: 'boolean' },
        'baseline-against': { type: 'string' },
        report: { type: 'string' },
      },
    });
    if ([update, base, report].filter(Boolean).length > 1) throw new Error('Use only one of --update-baseline, --baseline-against and --report.');
    process.exitCode = base ? checkBaselineAgainst(base) : await checkArchitecture(update, report);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
