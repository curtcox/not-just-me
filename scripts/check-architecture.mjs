import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import { increases, tightenedBaseline } from './architecture-baseline.mjs';
import { exactClones, unusedExports } from './architecture-tools.mjs';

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
  for (const check of Object.keys(CHECKS)) {
    const entries = baseline[check];
    if (!entries || Array.isArray(entries) || typeof entries !== 'object' ||
      Object.values(entries).some((score) => !Number.isSafeInteger(score) || score < 1)) {
      throw new Error(`Invalid ${check} allowances in ${BASELINE_PATH}`);
    }
  }
  return baseline;
}

async function checkArchitecture(update) {
  const baseline = readBaseline();
  const problems = [];
  const stale = [];
  const next = {};
  for (const [name, check] of Object.entries(CHECKS)) {
    const { findings, errors, locations = [] } = await check();
    problems.push(...errors);
    const current = Object.fromEntries([...findings].map(([id, { score }]) => [id, score]));
    const allowance = baseline[name];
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
  return problems.length || (stale.length && !update) ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--update-baseline')) {
    console.error('Usage: npm run lint -- [--update-baseline]');
    process.exitCode = 2;
  } else {
    process.exitCode = await checkArchitecture(args.length === 1);
  }
}
