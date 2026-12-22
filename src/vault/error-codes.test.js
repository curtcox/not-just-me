import { globSync, readFileSync } from 'node:fs';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { apiErrorCodes, errorCode } from './error-codes.js';
import { check, VaultError } from './errors.js';

describe('API error codes', () => {
  it('keeps the HTTP status, code and details of a failed check', () => {
    const details = { expected: 2 };
    expect(() => check(true, 'conflicting_contribution', 'Try again', details)).not.toThrow();
    expect(() => check(false, 'conflicting_contribution', 'Try again', details)).toThrow(
      expect.objectContaining({ status: 409, code: 'bad_contribution', message: 'Try again', details }),
    );
    expect(() => check(false, 'bad_contribution', 'Invalid contribution')).toThrow(VaultError);
    expect(errorCode('bad_contribution')).toEqual({ status: 400, code: 'bad_contribution' });
    expect(() => check(false, 'bad_contributon', 'Try again')).toThrow(TypeError);
  });

  it('requires a listed key at every local error call site', () => {
    const argsByName = { check: 1, apiError: 0, errorCode: 0, respondError: 1 };
    const rule = {
      create(context) {
        return {
          CallExpression(node) {
            const name = node.callee.name;
            if (!Object.hasOwn(argsByName, name)) return;
            const key = node.arguments[argsByName[name]];
            try {
              errorCode(key?.type === 'Literal' ? key.value : undefined);
            } catch {
              context.report({ node, message: 'Use a literal key from the API error table.' });
            }
          },
        };
      },
    };
    const linter = new Linter();
    const config = [{ plugins: { api: { rules: { 'known-error': rule } } }, rules: { 'api/known-error': 'error' } }];
    const files = globSync(['src/**/*.js', 'witness/src/**/*.js'], { exclude: ['**/*.test.js', 'src/vault/errors.js', 'src/vault/error-codes.js'] });
    const reports = files.flatMap((filename) => linter.verify(readFileSync(filename, 'utf8'), config, { filename })
      .map(({ line, message }) => `${filename}:${line} ${message}`));
    expect(reports).toEqual([]);
  });

  it('documents the current wire codes and their HTTP statuses', () => {
    const markdown = readFileSync('spec/api-errors.md', 'utf8');
    const documented = Array.from(markdown.matchAll(/^\| `(\w+)` \| ([\d, ]+) \|$/gm), ([, code, statuses]) =>
      statuses.split(', ').map((status) => ({ code, status: Number(status) }))).flat();
    expect(documented.toSorted(compare)).toEqual(apiErrorCodes().toSorted(compare));
  });
});

function compare(a, b) {
  return a.code.localeCompare(b.code) || a.status - b.status;
}
