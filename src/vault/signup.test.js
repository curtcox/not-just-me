// The family launch is invite-only (D5, STATUS FL1): founders and anyone who has accepted an
// invitation may create secrets; anyone may accept one.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mayCreate } from './service.js';

describe('invite-only signup', () => {
  const env = { SIGNUP: 'invite', FOUNDERS: 'acct_owner, acct_spouse' };

  it('lets founders and invited people create secrets, and nobody else', () => {
    expect(mayCreate(env, 'acct_owner', { secrets: [] })).toBe(true);
    expect(mayCreate(env, 'acct_spouse', { secrets: [] })).toBe(true);
    expect(mayCreate(env, 'acct_cousin', { secrets: ['sec_0123456789abcdef0123'] })).toBe(true);
    expect(mayCreate(env, 'acct_stranger', { secrets: [] })).toBe(false);
    expect(mayCreate({ SIGNUP: 'invite' }, 'acct_stranger', { secrets: [] })).toBe(false);
  });

  it('lets nobody create secrets while closed for an incident', () => {
    expect(mayCreate({ ...env, SIGNUP: 'closed' }, 'acct_owner', { secrets: ['sec_0123456789abcdef0123'] })).toBe(false);
  });

  it('opens to everyone only once billing is on (PL7)', () => {
    expect(mayCreate({ ...env, SIGNUP: 'open', BILLING: 'on' }, 'acct_stranger', { secrets: [] })).toBe(true);
    expect(mayCreate({ ...env, SIGNUP: 'open' }, 'acct_stranger', { secrets: [] })).toBe(false);
    expect(mayCreate({ ...env, SIGNUP: 'open' }, 'acct_owner', { secrets: [] })).toBe(true);
  });

  it('is open where SIGNUP is not set (local development and tests)', () => {
    expect(mayCreate({}, 'acct_stranger', { secrets: [] })).toBe(true);
  });

  it('is on in production and staging', () => {
    const toml = readFileSync('wrangler.toml', 'utf8');
    expect(toml).toMatch(/\[vars\][^[]*SIGNUP = "invite"/);
    expect(toml).toMatch(/\[env\.staging\.vars\][^[]*SIGNUP = "invite"/);
    expect(toml).not.toMatch(/\[env\.local\.vars\][^[]*SIGNUP/);
  });
});
