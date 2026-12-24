// What `npm run lint` checks, and how. Vendored and built files are not ours to fix.
import js from '@eslint/js';
import globals from 'globals';

const coreInternals = /(^|\/)packages\/core(?:\/?$|\/(?!index\.js$))/;
const coreEntryMessage = 'Import through packages/core/index.js.';
const coreDynamicImport = { selector: `ImportExpression[source.value=${coreInternals}]`, message: coreEntryMessage };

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
        patterns: [{ regex: coreInternals.source, message: coreEntryMessage }],
      }],
      'no-restricted-syntax': ['error', coreDynamicImport],
    },
  },
  {
    files: ['src/**/*.js'],
    // The other Durable Objects own their own storage. Tests can seed old record layouts directly.
    ignores: ['**/*.test.js', 'src/vault/{secret-store,billing,duress,person,person-email,reminders,usage}.js'],
    rules: {
      'no-restricted-syntax': ['error', coreDynamicImport, {
        selector: 'MemberExpression:matches([property.name="put"], [property.value="put"]):matches([object.name="storage"], [object.property.name="storage"], [object.property.value="storage"])',
        message: 'Write secret records through the named SecretStore operations.',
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
