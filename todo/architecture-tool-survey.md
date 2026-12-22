# Architecture checks survey

Measured 2026-12-22 on `d3fdfea` with Node 26.15.1 and ESLint 10.17.0 on macOS. The comparison
tree is `69beba9`, before the architecture cleanup. The survey used temporary installs and
configurations. CI integration and its baselines are tracked under `^arch-tools-ci`.

## Running the gates

`npm run lint` runs ESLint, jscpd, Knip, and the four-file TypeScript pilot. It lists known
findings and fails on new or larger findings. Worker deep imports, excessive nesting, unresolved
imports, and pilot type diagnostics fail with zero exceptions. The starting allowances in
[`scripts/architecture-baseline.json`](../scripts/architecture-baseline.json) are 20 ESLint
scores, one clone fingerprint, and 68 unused export identities.

When an existing finding is fixed or its score drops, run `npm run lint -- --update-baseline`
and commit the result with the fix. That command can only lower or remove an allowance. CI
also compares the committed baseline with the pull request base or the previous pushed tip and
rejects added or increased allowances.

## Results and thresholds

| Check | Findings | Recommendation |
|---|---|---|
| ESLint `no-restricted-imports` | 88 deep imports before, zero now. Includes Worker tests. | Enable for `src/` and `witness/src/`. Require zero imports from `packages/core/src/` in these directories. [Rule documentation](https://eslint.org/docs/latest/rules/no-restricted-imports) |
| ESLint `complexity` | 15 functions above 20 before, 13 now. Procedure validation previously scored 45. The current highest scores are 54 for the browser request view and 49 for the core evaluator. | Keep a per-function baseline above 20 and reject new or increased findings. [Rule documentation](https://eslint.org/docs/latest/rules/complexity) |
| ESLint `max-depth` | Zero findings above 4 on both trees. | Enable at 4 with zero exceptions. [Rule documentation](https://eslint.org/docs/latest/rules/max-depth) |
| ESLint `max-statements` | Seven functions above 30 on both trees. The release operation, for example, has 35 statements. | Keep a per-function baseline above 30 and reject new or increased findings. [Rule documentation](https://eslint.org/docs/latest/rules/max-statements) |
| ESLint `no-magic-numbers` | 1,143 findings before, 825 now. It caught the old annual billing duration and also reports ordinary size multipliers, HTTP status entries and format constants. | Defer a general gate. Use the report during focused constant cleanups. [Rule documentation](https://eslint.org/docs/latest/rules/no-magic-numbers) |
| dependency-cruiser 18.9.1 | 62 resolved deep imports before, zero now, with tests excluded. One cycle, between vault billing and usage, on both trees. The current graph contains 87 modules and 308 dependency edges. | Defer a separate graph gate. The built-in ESLint rule covers the current Worker entry-point policy. Revisit dependency-cruiser when cross-layer or cycle policy is needed. [Project documentation](https://github.com/sverweij/dependency-cruiser) |
| eslint-plugin-boundaries 7.4.5 | 88 deep imports before, zero now. The file-category policy matched the built-in rule on both trees. | Defer an overlapping lint rule. Revisit it if multiple file categories need distinct import policies. [Rule documentation](https://www.jsboundaries.dev/docs/rules/dependencies/) |
| jscpd 5.4.4 | One exact clone on each tree, covering eight lines of VaultError serialization in the vault and witness Durable Objects. The current run scanned 92 files and reported 0.07% duplicated lines. | Start at 8 lines and 70 tokens. Baseline the existing clone fingerprint and require zero new fingerprints. Reject baseline additions and fail if the scan covers no files. [Tool documentation](https://jscpd.dev/) |
| Knip 6.57.0 | 68 candidate unused exports and zero unresolved imports with the entry points and browser paths below. Candidates include router helpers and compatibility re-exports. | Start with `exports,unresolved`. Triage public and indirect callers before removing exports. Require zero new unused exports and zero unresolved imports. [Issue types](https://knip.dev/reference/issue-types) |
| TypeScript 7.1.2 `checkJs` | 2,807 diagnostics with the compiler's default strictness. With `strict: false`, 397 diagnostics remain, including 63 in imported vendor code. Local examples include incomplete request-input JSDoc and the live/purged metadata union. A four-file pilot passed with zero diagnostics. | Gate the zero-diagnostic pilot and expand by module. Keep the broad scan advisory until Worker and browser types and imported vendor declarations are accounted for. [checkJs documentation](https://www.typescriptlang.org/tsconfig/checkJs.html) |

The numeric, complexity, depth and statement rules covered first-party runtime JavaScript in
`src/`, `witness/src/`, `packages/` and `frontend/js/`, excluding unit tests. The Worker import
rules also included tests. Test fixtures, tooling, generated browser copies and vendored code
were outside that lint probe. Use the listed findings as an initial measurement and recapture
each baseline on the integration commit. Preserve finding identities so one fix cannot mask
a new finding elsewhere. Keep measurement scope and thresholds versioned alongside the gate.

## Reproducing the measurements

Install the listed tool versions in a temporary npm prefix. Run each against the repository root
and use a temporary output directory for reports. For the older tree, extract `git archive 69beba9`
into a temporary directory and use that directory as the working root. The existing ESLint
installation can run against either tree through its Node API with `cwd` set to that tree.

Use these ESLint rule options for the runtime files. The Node API probe passed the options as
flat-config overrides and counted findings by rule ID.

```js
{
  'no-magic-numbers': ['error', {
    ignore: [-1, 0, 1, 2], ignoreArrayIndexes: true,
    ignoreDefaultValues: true, enforceConst: true,
  }],
  complexity: ['error', 20],
  'max-depth': ['error', 4],
  'max-statements': ['error', 30],
}
```

For the Worker import probe, use a separate entry with `files: ['src/**/*.js', 'witness/src/**/*.js']`
and `'no-restricted-imports': ['error', { patterns: [{ regex: '(^|/)packages/core/src/' }] }]`.
For the Boundaries comparison, use the same files, set `boundaries/root-path` to the measured
root, tag the two Worker globs with category `worker` and `packages/core/src/**/*.js` with
category `core-internal` in `boundaries/files`. Use `boundaries/dependencies` with `default: 'allow'`,
`checkUnknownLocals: true`, and the policy below. The file categories avoid matching a generic
`src` folder to both a Worker and the private core implementation.

```js
{
  from: { file: { categories: 'worker' } },
  disallow: { to: { file: { categories: 'core-internal' } } },
}
```

Run `depcruise --config <config.cjs> --output-type json src witness/src packages`. Exclude
`\.test\.js$` and avoid following `^(node_modules|vendor)/`. Check resolved edges from
`^(src|witness/src)/` to `^packages/core/src/` and circular edges from
`^(src|witness/src|packages)/`. Count each violation by rule name.

```sh
jscpd --mode weak --kind exact --min-lines 8 --min-tokens 70 \
  --ignore '**/*.test.js' --reporters json --output "$survey_output" \
  src witness/src packages frontend/js
```

For integration, use a committed clone baseline and `--fail-on-new-clones=0 --fail-on-empty`.
Both the one-fingerprint baseline and a repeat run with zero new fingerprints were verified.
Review baseline edits by fingerprint and permit removals only.

For Knip run `knip --no-progress --config <config.json> --include exports,unresolved --reporter json`.
The measured configuration recognizes the browser's HTML entry, Worker entry points, test runners
and the core/client copies created by `scripts/build-frontend.mjs`.

```json
{
  "entry": [
    "src/index.js", "witness/src/index.js", "frontend/js/app/main.js",
    "scripts/*.mjs", "**/*.test.js", "frontend/tests/*.spec.js", "mobile/screenshots/*.spec.js"
  ],
  "project": [
    "src/**/*.js", "witness/src/**/*.js", "packages/**/*.js", "frontend/js/**/*.js",
    "scripts/*.mjs", "test-utils/*.js", "mobile/*.mjs", "pricing/generated/*.js"
  ],
  "paths": {
    "/lib/packages/core/*": ["packages/core/src/*"],
    "/lib/packages/client/*": ["packages/client/src/*"]
  }
}
```

For the broad TypeScript probe use `tsc --project <temporary-tsconfig.json> --pretty false`.
Set `allowJs`, `checkJs`, `noEmit` and `skipLibCheck` to true, `target` to `ES2024` and `module` to
`NodeNext`. Set `types` to `["node"]` and point `typeRoots` at the temporary `@types` installation
(`@types/node@26.6.12` in the probe). Include the same four runtime directories as ESLint and
exclude `**/*.test.js`. Map the same browser aliases as Knip. Paths in this temporary config are
absolute. Count lines containing `error TS` and compare with a second run using `--strict false`.

The zero-diagnostic pilot uses the following explicit entry files. Pin types for the CI Node
version when turning it on and confirm the pilot still passes there.

```sh
tsc --ignoreConfig --allowJs --checkJs --noEmit --strict false --skipLibCheck \
  --target ES2024 --module NodeNext --types node \
  packages/core/src/durations.js src/vault/error-codes.js src/vault/errors.js src/vault/secret-store.js
```
