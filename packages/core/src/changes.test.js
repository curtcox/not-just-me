import { describe, expect, it } from 'vitest';
import { CHANGE_RULES, CONDITION_CHANGE_RULES, changeRules, classifyChange, requiredWaitDays } from './changes.js';
import { validateProcedure } from './procedure.js';
import { PROCEDURE_SCHEMA } from './procedure-schema.js';
import { placeDefinition, weakPlace } from './place.js';

const people = (...ids) => ids.map((person) => ({ person }));
const p = (require, extra = {}) => {
  const procedure = { format: 'notjustme-procedure/1', id: 'x', require, ...extra };
  expect(validateProcedure(procedure)).toEqual([]);
  return procedure;
};
const cls = (a, b) => classifyChange(a, b).class;
const week = (from, to, days = ['mon', 'tue', 'wed', 'thu', 'fri']) => ({ witness: 'clock', tz: 'America/Chicago', windows: [{ days, from, to }] });

it('classifies every member declared in the procedure schema', () => {
  expect(Object.keys(CHANGE_RULES).sort()).toEqual(Object.keys(PROCEDURE_SCHEMA).sort());
  const conditions = Object.entries(PROCEDURE_SCHEMA).filter(([, field]) => field.members);
  expect(Object.keys(CONDITION_CHANGE_RULES).sort()).toEqual(conditions.map(([key]) => key).sort());
  for (const [key, { members }] of conditions) {
    expect(Object.keys(CONDITION_CHANGE_RULES[key]).sort()).toEqual(Object.keys(members).sort());
  }
});

describe('classifyChange: people', () => {
  const three = p({ all: people('me', 'wife', 'brother') });
  const two = p({ all: people('me', 'wife') });

  it('is neutral for identical procedures and label changes', () => {
    expect(cls(three, three)).toBe('neutral');
    expect(cls(three, { ...three, label: 'Renamed' })).toBe('neutral');
    // Same meaning, different shape: threshold 3 of 3 is all.
    expect(cls(three, p({ threshold: 3, of: people('me', 'wife', 'brother') }))).toBe('neutral');
  });

  it('adding an approver strengthens; removing one weakens and needs 30 days', () => {
    const added = classifyChange(two, three);
    expect(added).toMatchObject({ class: 'strengthening', added_people: ['brother'], removed_people: [] });
    expect(requiredWaitDays(added)).toBe(0);
    const removed = classifyChange(three, two);
    expect(removed).toMatchObject({ class: 'weakening', removed_people: ['brother'] });
    expect(requiredWaitDays(removed)).toBe(30);
  });

  it('raising a threshold strengthens; lowering it weakens (7 days)', () => {
    const t2 = p({ threshold: 2, of: people('a', 'b', 'c') });
    const t3 = p({ threshold: 3, of: people('a', 'b', 'c') });
    expect(cls(t2, t3)).toBe('strengthening');
    const lowered = classifyChange(t3, t2);
    expect(lowered.class).toBe('weakening');
    expect(requiredWaitDays(lowered)).toBe(7);
  });

  it('replacing an approver is weakening (it both adds and removes)', () => {
    const result = classifyChange(two, p({ all: people('me', 'sister') }));
    expect(result).toMatchObject({ class: 'weakening', removed_people: ['wife'], added_people: ['sister'] });
    expect(result.strengthens.length).toBeGreaterThan(0);
  });

  it('removing someone is weakening even when the rest is stricter (D10)', () => {
    const r = classifyChange(p({ threshold: 2, of: people('me', 'wife', 'brother') }), p({ all: people('me', 'brother') }));
    expect(r).toMatchObject({ class: 'weakening', removed_people: ['wife'] });
    expect(r.weakens).toContain('wife would no longer be asked');
    expect(requiredWaitDays(r)).toBe(30);
  });

  it('adding an alternative weakens', () => {
    expect(cls(two, p({ any: [{ all: people('me', 'wife') }, { all: people('me', 'brother') }] }))).toBe('weakening');
  });
});

describe('classifyChange: factors', () => {
  const f = (factors) => p({ all: [{ person: 'me', ...(factors ? { factors } : {}) }, { person: 'wife' }] });
  const any = { any: [{ authenticator: 'phone' }, { authenticator: 'key' }] };
  const all = { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] };

  it('requiring both authenticators strengthens; allowing either weakens (T3, P3)', () => {
    expect(cls(f(any), f(all))).toBe('strengthening');
    expect(cls(f(all), f(any))).toBe('weakening');
    expect(cls(f(null), f(all))).toBe('strengthening');
    expect(cls(f(all), f(null))).toBe('weakening');
  });
});

describe('classifyChange: conditions', () => {
  const base = { all: people('me', 'wife') };

  it('narrowing a window strengthens; widening or shifting it weakens', () => {
    const nine = p(base, { time: week('09:00', '17:00') });
    expect(cls(nine, p(base, { time: week('10:00', '16:00') }))).toBe('strengthening');
    expect(cls(nine, p(base, { time: week('08:00', '17:00') }))).toBe('weakening');
    expect(cls(nine, p(base, { time: week('10:00', '18:00') }))).toBe('weakening');
    expect(cls(nine, p(base, { time: week('09:00', '17:00', ['mon', 'tue', 'wed', 'thu', 'fri', 'sat']) }))).toBe('weakening');
  });

  it('treats a change of witness or zone as weakening, and removing time as weakening', () => {
    const nine = p(base, { time: week('09:00', '17:00') });
    expect(cls(nine, p(base, { time: { ...week('09:00', '17:00'), witness: 'other' } }))).toBe('weakening');
    expect(cls(nine, p(base, { time: { ...week('09:00', '17:00'), tz: 'Europe/Paris' } }))).toBe('weakening');
    expect(cls(nine, p(base))).toBe('weakening');
    expect(cls(p(base), nine)).toBe('strengthening');
  });

  it('handles closed dates, scope and validity periods', () => {
    const t = { witness: 'clock', tz: 'America/Chicago', not_after: '2030-01-01T00:00:00Z' };
    expect(cls(p(base, { time: t }), p(base, { time: { ...t, exceptions: [{ date: '2026-12-25', closed: true }] } }))).toBe('strengthening');
    expect(cls(p(base, { time: t }), p(base, { time: { ...t, not_after: '2031-01-01T00:00:00Z' } }))).toBe('weakening');
    expect(cls(p(base, { time: t }), p(base, { time: { ...t, not_before: '2027-01-01T00:00:00Z' } }))).toBe('strengthening');
    expect(cls(p(base, { time: week('09:00', '17:00') }), p(base, { time: { ...week('09:00', '17:00'), applies_to: 'release' } }))).toBe('weakening');
  });

  it("classifies dead man's switch changes", () => {
    const l = (after_days, person = 'me') => ({ liveness: { person, after_days } });
    expect(cls(p(base), p(base, l(30)))).toBe('strengthening');
    expect(cls(p(base, l(30)), p(base))).toBe('weakening');
    expect(cls(p(base, l(30)), p(base, l(10)))).toBe('weakening');
    expect(cls(p(base, l(10)), p(base, l(30)))).toBe('strengthening');
    expect(cls(p(base, l(30)), p(base, l(30, 'wife')))).toBe('weakening');
  });

  it('classifies place changes', () => {
    const witnessed = { strength: 'witnessed', anchor: 'house', who: 'requester' };
    // Weak places are salted cells (spec/procedure.md §3.1); a change made from the old place keeps its grid.
    const first = placeDefinition({ lat_e6: 41900000, lon_e6: -87600000, radius_m: 500 }, { salt: 'ab'.repeat(32) });
    const def = (lat, radius_m) => placeDefinition({ lat_e6: Math.round(lat * 1e6), lon_e6: -87600000, radius_m }, { like: first });
    const weak = (lat, radius_m) => ({ strength: 'weak', who: 'requester', weak: weakPlace(def(lat, radius_m)) });
    expect(cls(p(base, { place: witnessed }), p(base, { place: weak(41.9, 100) }))).toBe('weakening');
    expect(cls(p(base, { place: weak(41.9, 100) }), p(base, { place: witnessed }))).toBe('strengthening');
    expect(cls(p(base, { place: witnessed }), p(base, { place: { ...witnessed, anchor: 'new-house' } }))).toBe('weakening');
    expect(cls(p(base, { place: weak(41.9, 500) }), p(base, { place: weak(41.9, 200) }))).toBe('strengthening');
    expect(classifyChange(p(base, { place: weak(41.9, 500) }), p(base, { place: weak(41.9, 200) })).strengthens).toContain('the place area is smaller');
    expect(cls(p(base, { place: weak(41.9, 200) }), p(base, { place: weak(41.95, 200) }))).toBe('weakening');
    expect(cls(p(base, { place: weak(41.9, 200) }), p(base, { place: weak(41.9, 500) }))).toBe('weakening');
    expect(cls(p(base, { place: weak(41.9, 200) }), p(base, { place: weak(41.9, 200) }))).toBe('neutral');
    // The same circle under a new salt shares no cell names, so it reads as moved: weakening.
    const resalted = { strength: 'weak', who: 'requester', weak: weakPlace(placeDefinition({ lat_e6: 41900000, lon_e6: -87600000, radius_m: 200 })) };
    expect(cls(p(base, { place: weak(41.9, 200) }), p(base, { place: resalted }))).toBe('weakening');
    expect(cls(p(base, { place: witnessed }), p(base, { place: { ...witnessed, who: 'everyone' } }))).toBe('strengthening');
    expect(cls(p(base, { place: witnessed }), p(base))).toBe('weakening');
  });

  it('classifies waits, vetoes, rates, purpose and self approval', () => {
    const b = p(base, { wait: { min_seconds: 3600 }, rate: { max: 2, per_days: 30 } });
    expect(cls(b, p(base, { wait: { min_seconds: 7200 }, rate: { max: 2, per_days: 30 } }))).toBe('strengthening');
    expect(cls(b, p(base, { wait: { min_seconds: 60 }, rate: { max: 2, per_days: 30 } }))).toBe('weakening');
    expect(cls(b, p(base, { wait: { min_seconds: 3600, veto: 'none' }, rate: { max: 2, per_days: 30 } }))).toBe('weakening');
    expect(cls(b, p(base, { wait: { min_seconds: 3600 }, rate: { max: 1, per_days: 30 } }))).toBe('strengthening');
    expect(cls(b, p(base, { wait: { min_seconds: 3600 } }))).toBe('weakening');
    expect(cls(p(base), p(base, { purpose: 'optional' }))).toBe('weakening');
    expect(cls(p(base), p(base, { self_approval: true }))).toBe('weakening');
    expect(cls(p(base, { self_approval: true }), p(base))).toBe('strengthening');
  });

  it('a change that strengthens one thing and weakens another is weakening', () => {
    const result = classifyChange(p(base, { time: week('09:00', '17:00') }), p({ all: people('me', 'wife', 'brother') }));
    expect(result.class).toBe('weakening');
    expect(result.strengthens).toContain('some sets of people that satisfied the procedure no longer do');
    expect(result.weakens).toContain('the time condition was removed');
  });
});

describe('changeRules', () => {
  const current = p({ threshold: 2, of: people('me', 'wife', 'brother') });
  it('judges a strengthening under the current version with no wait', () => {
    const r = changeRules(current, p({ all: people('me', 'wife', 'brother') }));
    expect(r).toMatchObject({ class: 'strengthening', wait_seconds: 0 });
    expect(r.procedure).toEqual({ ...current, self_approval: true });
  });
  it('makes a weakening wait 7 days with vetoes', () => {
    const r = changeRules(current, p({ any: people('me', 'wife', 'brother') }));
    expect(r).toMatchObject({ class: 'weakening', wait_seconds: 7 * 86400 });
    expect(r.procedure.wait).toEqual({ min_seconds: 7 * 86400, veto: 'any_custodian' });
  });
  it("lets the remaining people approve a removal, and ignores the removed person's veto", () => {
    const proposed = p({ any: people('me', 'wife') });
    const r = changeRules(current, proposed);
    expect(r).toMatchObject({ class: 'weakening', wait_seconds: 30 * 86400, removed_people: ['brother'] });
    expect(r.procedure.require).toEqual(proposed.require);
    const vetoes = [{ typ: 'notjustme-veto/1', person: 'brother' }, { typ: 'notjustme-veto/1', person: 'wife' }];
    expect(r.statements(vetoes, { requester: 'me', opened_at: 5 })).toEqual([{ typ: 'notjustme-answer/1', person: 'me', answer: 'approve', iat: 5, jti: 'proposal' }, vetoes[1]]);
  });
});
