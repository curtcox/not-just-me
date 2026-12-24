import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();

async function messages(source, filePath) {
  const [result] = await eslint.lintText(source, { filePath });
  return result.messages.map(({ message }) => message);
}

describe('architecture boundaries', () => {
  it.each([
    'storage.put(key, value)',
    'record.storage.put(key, value)',
    'record["storage"]["put"](key, value)',
  ])('rejects %s outside the storage owners', async (write) => {
    expect(await messages(`export function save(storage, record, key, value) { ${write}; }`, 'src/vault/regression.js'))
      .toEqual(expect.arrayContaining(['Write secret records through the named SecretStore operations.']));
  });

  it.each(['secret-store', 'person'])('allows %s to write to the storage it owns', async (file) => {
    expect(await messages('export function save(storage, key, value) { storage.put(key, value); }', `src/vault/${file}.js`))
      .toEqual([]);
  });

  it.each([
    'export * from "../../packages/core/src/procedure.js";',
    'export const core = import("../../packages/core/src/procedure.js");',
  ])('rejects bypassing the core entry point with %s', async (source) => {
    expect(await messages(source, 'src/vault/regression.js'))
      .toEqual([expect.stringContaining('Import through packages/core/index.js.')]);
  });

  it('allows Workers to import through the core entry point', async () => {
    expect(await messages('export * from "../../packages/core/index.js";', 'src/vault/regression.js')).toEqual([]);
  });
});
