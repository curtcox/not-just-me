import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildRequest, validateAudience } from './register-audience.mjs';

const config = JSON.parse(readFileSync('config/dba-audience.json', 'utf8'));

describe('DBA audience definitions', () => {
  it('pass the rules DBA enforces, with distinct namespaces', () => {
    expect(validateAudience(config.production)).toEqual([]);
    expect(validateAudience(config.staging)).toEqual([]);
    expect(config.production.namespace).not.toBe(config.staging.namespace);
  });

  it('never let an approval or a management action pass on timeout', () => {
    for (const audience of [config.production, config.staging]) {
      for (const entry of audience.catalog) expect(entry.gates.fail_open, entry.action).toBe(false);
      for (const verb of ['approve', 'manage']) expect(audience.catalog.find((e) => e.action.endsWith(`:${verb}`)).gates.require).toBe(true);
    }
  });

  it('catches mistakes before a billed call', () => {
    expect(validateAudience({ name: 'Bad Name', namespace: 'x', catalog: [{ action: 'y:go', gates: { kinds: ['totp'], other: 1 } }] })).toEqual([
      'name must be a lower-case domain',
      'catalog[0].action must look like "x:verb"',
      'catalog[0].gates.other is not a gate policy member',
      'catalog[0].gates.kinds only applies with require: true',
    ]);
  });
});

describe('buildRequest', () => {
  it('registers with POST and updates with PATCH, authenticating with an API key', () => {
    const post = buildRequest(config.production, { origin: 'https://dba.test', apiKey: 'dbak_x' });
    expect(post.url).toBe('https://dba.test/api/v1/audiences');
    expect(post.init.headers.authorization).toBe('ApiKey dbak_x');
    expect(JSON.parse(post.init.body)).toMatchObject({ name: 'notjustme.us', namespace: 'notjustme' });
    const patch = buildRequest(config.production, { origin: 'https://dba.test', apiKey: 'dbak_x', update: true });
    expect(patch.init.method).toBe('PATCH');
    expect(patch.url).toBe('https://dba.test/api/v1/audiences/notjustme.us');
    expect(JSON.parse(patch.init.body)).not.toHaveProperty('namespace');
  });
});
