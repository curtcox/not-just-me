// What `npm run lint` checks, and how. Vendored and built files are not ours to fix.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['**/.wrangler/', '_site/', '_screenshots/', 'build-reports/', 'test-results/', 'playwright-report/', 'frontend/lib/', 'vendor/', 'mobile/node_modules/', 'mobile/www/', 'mobile/android/', 'mobile/ios/'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
    rules: {
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.js', 'witness/src/**/*.js'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '(^|/)packages/core/src/', message: 'Import through packages/core/index.js.' }],
      }],
    },
  },
  {
    files: ['src/**/*.js', 'witness/src/**/*.js', 'packages/**/*.js', 'frontend/js/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: {
      complexity: ['error', 20],
      'max-depth': ['error', 4],
      'max-statements': ['error', 30],
    },
  },
];
