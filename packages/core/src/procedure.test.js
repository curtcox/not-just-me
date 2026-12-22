import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeProcedure, effectiveTree, formatDuration, holdersOf, validateProcedure } from './procedure.js';
import { conditionRows } from './procedure-schema.js';

const people = (...ids) => ids.map((person) => ({ person }));
const base = (require, extra = {}) => ({ format: 'notjustme-procedure/1', id: 'everyday', require, ...extra });

export const OWNER_EXAMPLE = base(
  { all: people('me', 'wife', 'brother') },
  {
    time: { witness: 'chicago-clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] },
    place: { strength: 'witnessed', anchor: 'parents-house', who: 'requester' },
  },
);

const codes = (procedure) => validateProcedure(procedure).map((p) => p.code);

describe('validateProcedure', () => {
  it('keeps the specification conditions table in sync with the schema', () => {
    const spec = readFileSync('spec/procedure.md', 'utf8');
    const table = spec.split('## 3. Conditions\n')[1].split('### 3.1')[0];
    const rows = table.split('\n').filter((line) => line.startsWith('| `'));
    expect(rows).toEqual(conditionRows());
  });

  it("accepts the owner's example and builds its effective tree", () => {
    expect(validateProcedure(OWNER_EXAMPLE)).toEqual([]);
    const tree = effectiveTree(OWNER_EXAMPLE);
    expect(tree.k).toBe(4);
    expect([...holdersOf(tree)]).toEqual(['vault', 'time:chicago-clock', 'place:parents-house', 'person:me', 'person:wife', 'person:brother']);
  });

  it('always adds the vault policy holder exactly once', () => {
    const tree = effectiveTree(base({ person: 'me' }));
    expect(tree).toEqual({ type: 'threshold', k: 2, children: [{ type: 'leaf', holder: 'vault', key: 'vault' }, { type: 'leaf', holder: 'person:me', key: 'person:me' }] });
  });

  it('normalizes all, any and threshold, and gives factor leaves their own keys', () => {
    const tree = effectiveTree(base({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { person: 'd', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] } }] }));
    const require = tree.children[1];
    expect(require.k).toBe(1);
    expect(require.children[0].k).toBe(2);
    expect(require.children[1]).toEqual({ type: 'threshold', k: 2, factors: true, children: [{ type: 'leaf', holder: 'person:d', key: 'person:d#phone' }, { type: 'leaf', holder: 'person:d', key: 'person:d#key' }] });
  });

  it('refuses a holder that could count twice (R3.3), but allows repeats across any', () => {
    expect(codes(base({ all: [{ any: people('me', 'wife') }, { any: people('me', 'brother') }] }))).toContain('holder_counted_twice');
    expect(codes(base({ threshold: 2, of: [{ person: 'me' }, { all: people('me', 'wife') }] }))).toContain('holder_counted_twice');
    expect(codes(base({ any: [{ all: people('me', 'wife') }, { all: people('me', 'brother') }] }))).toEqual([]);
    // A person's own factors share their holder, under one child.
    expect(codes(base({ all: [{ person: 'me', factors: { all: [{ authenticator: 'a' }, { authenticator: 'b' }] } }, { person: 'wife' }] }))).toEqual([]);
  });

  it('reports structural problems with paths', () => {
    const problems = validateProcedure(base({ threshold: 4, of: people('a', 'b', 'c'), extra: 1 }, { colour: 'red' }));
    expect(problems.map((p) => `${p.path}:${p.code}`)).toEqual(['colour:unknown_member', 'require.extra:unknown_member', 'require.threshold:invalid_threshold']);
    expect(codes(base({ all: [] }))).toEqual(['invalid_children']);
    expect(codes(base({ person: 'Not An Id' }))).toEqual(['invalid_id']);
    expect(codes({ ...base({ person: 'me' }), format: 'v0' })).toEqual(['invalid_format']);
    expect(codes(null)).toEqual(['invalid_procedure']);
  });

  it('limits depth, children and holders', () => {
    let deep = { person: 'me' };
    for (let i = 0; i < 9; i++) deep = { all: [deep] };
    expect(codes(base(deep))).toContain('too_deep');
    expect(codes(base({ any: people(...Array.from({ length: 17 }, (_, i) => `p${i}`)) }))).toEqual(['invalid_children']);
    const wide = { any: Array.from({ length: 5 }, (_, i) => ({ any: people(...Array.from({ length: 13 }, (_, j) => `p${i}-${j}`)) })) };
    expect(codes(base(wide))).toEqual(['too_many_holders']);
  });

  it('checks time conditions', () => {
    const withTime = (time) => codes(base({ person: 'me' }, { time }));
    expect(withTime({ witness: 'w', tz: 'Mars/Olympus', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }] })).toEqual(['invalid_zone']);
    expect(withTime({ witness: 'w', tz: 'America/Chicago', windows: [{ days: ['mon'], from: '22:00', to: '02:00' }] })).toEqual(['invalid_window']);
    expect(withTime({ witness: 'w', tz: 'America/Chicago', windows: [{ days: ['mon', 'mon'], from: '09:00', to: '10:00' }] })).toEqual(['invalid_days']);
    expect(withTime({ witness: 'w', tz: 'America/Chicago' })).toEqual(['empty_time']);
    expect(withTime({ witness: 'w', tz: 'America/Chicago', not_before: '2027-01-01T00:00:00Z', not_after: '2026-01-01T00:00:00Z' })).toEqual(['invalid_instant']);
    expect(withTime({ witness: 'w', tz: 'America/Chicago', not_after: '2027-01-01T00:00:00Z', exceptions: [{ date: '2026-12-25', closed: true }] })).toEqual([]);
  });

  it('checks place, wait, rate, purpose and self approval', () => {
    expect(codes(base({ person: 'me' }, { place: { strength: 'weak', who: 'requester', weak: { radius_m: 10, cells: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] } } }))).toEqual(['invalid_place']);
    expect(codes(base({ person: 'me' }, { place: { strength: 'weak', who: 'requester', weak: { lat_e6: 41900000, lon_e6: -87600000, radius_m: 200 } } }))).toEqual(['invalid_place']);
    expect(codes(base({ person: 'me' }, { place: { strength: 'witnessed', who: 'nobody', anchor: 'h' } }))).toEqual(['invalid_value']);
    expect(codes(base({ person: 'me' }, { wait: { min_seconds: -1 } }))).toEqual(['invalid_wait']);
    expect(codes(base({ person: 'me' }, { rate: { max: 0, per_days: 30 } }))).toEqual(['invalid_rate']);
    expect(codes(base({ person: 'me' }, { purpose: 'maybe', self_approval: 'yes' }))).toEqual(['invalid_value', 'invalid_value']);
  });
});

describe('describeProcedure', () => {
  it("describes the owner's example in plain language", () => {
    expect(describeProcedure(OWNER_EXAMPLE, { me: 'Me', wife: 'Wife', brother: 'Brother' })).toEqual([
      'Me, Wife and Brother must all approve.',
      'Only Monday to Friday, 09:00–17:00 (America/Chicago), checked by chicago-clock, for each approval and for the release.',
      'The requester must be at parents-house, as witnessed by a device kept there.',
      'A purpose must be given.',
    ]);
  });

  it('describes thresholds, alternatives, factors, waits and limits', () => {
    const procedure = base(
      { any: [{ threshold: 2, of: people('a', 'b', 'c') }, { person: 'd', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] } }] },
      { wait: { min_seconds: 259200 }, rate: { max: 2, per_days: 30 }, purpose: 'optional', self_approval: true, place: { strength: 'weak', who: 'everyone', weak: { radius_m: 200, cells: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] } } },
    );
    expect(describeProcedure(procedure)).toEqual([
      'Approval is needed from one of (any 2 of a, b and c) or d (using all of phone and key).',
      'Everyone must be together within 200 m of the chosen place, by phone location (weak evidence).',
      'The secret is released no sooner than 3 days after the request, during which any custodian can stop it.',
      'At most 2 times every 30 days.',
      "The requester's own approval counts, with a different factor from the one used to ask.",
      'A purpose may be given.',
    ]);
  });

  it('formats durations', () => {
    expect([formatDuration(60), formatDuration(7200), formatDuration(86400), formatDuration(90)]).toEqual(['1 minute', '2 hours', '1 day', '90 seconds']);
  });
});
