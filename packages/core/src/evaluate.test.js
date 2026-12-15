import { describe, expect, it } from 'vitest';
import { checkTime, evaluateRequest, localTime } from './evaluate.js';

const people = (...ids) => ids.map((person) => ({ person }));
const OWNER = {
  format: 'notjustme-procedure/1',
  id: 'everyday',
  require: { all: people('me', 'wife', 'brother') },
  time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] },
  place: { strength: 'witnessed', anchor: 'parents-house', who: 'requester' },
  // The owner asks and also approves, so their own approval must count (P1).
  self_approval: true,
};
// Monday 2026-12-07, 10:00 in Chicago (CST, UTC−6) is 16:00Z.
const ok = (overrides = {}) => ({
  now: '2026-12-07T16:30:00Z',
  opened_at: '2026-12-07T16:00:00Z',
  requester: 'me',
  purpose: 'Pay the property tax',
  approvals: [
    { person: 'me', answer: 'approve', at: '2026-12-07T16:01:00Z' },
    { person: 'wife', answer: 'approve', at: '2026-12-07T16:05:00Z' },
    { person: 'brother', answer: 'approve', at: '2026-12-07T16:10:00Z' },
  ],
  place: { anchor: true },
  ...overrides,
});
const codes = (result) => result.failures.map((f) => `${f.requirement}:${f.code}`);

describe('time in a zone', () => {
  it('follows daylight saving time in America/Chicago (R4.1)', () => {
    const time = OWNER.time;
    // Friday 2026-03-06 is CST (UTC−6); Monday 2026-03-09 is CDT (UTC−5).
    expect(checkTime(time, '2026-03-06T15:30:00Z').ok).toBe(true); // 09:30 CST
    expect(checkTime(time, '2026-03-06T14:30:00Z').ok).toBe(false); // 08:30 CST
    expect(checkTime(time, '2026-03-09T14:30:00Z').ok).toBe(true); // 09:30 CDT
    expect(checkTime(time, '2026-03-09T22:30:00Z').ok).toBe(false); // 17:30 CDT
    expect(localTime('2026-03-09T14:30:00Z', 'America/Chicago')).toEqual({ day: 'mon', date: '2026-03-09', minute: 570 });
  });

  it('applies closed dates and validity periods', () => {
    const time = { ...OWNER.time, exceptions: [{ date: '2026-12-25', closed: true }], not_after: '2027-06-01T00:00:00Z' };
    expect(checkTime(time, '2026-12-25T16:00:00Z')).toEqual({ ok: false, reason: '2026-12-25 is a closed date' });
    expect(checkTime(time, '2027-06-02T16:00:00Z').ok).toBe(false);
  });
});

describe('evaluateRequest', () => {
  it("allows the owner's example when everything holds, and lists every holder", () => {
    const result = evaluateRequest(OWNER, ok());
    expect(result).toMatchObject({ ok: true, failures: [] });
    expect(result.holders.sort()).toEqual(['person:brother', 'person:me', 'person:wife', 'time:clock', 'place:parents-house', 'vault'].sort());
  });

  it("does not count the requester's own approval unless allowed (P1)", () => {
    const strict = { ...OWNER, self_approval: false };
    const result = evaluateRequest(strict, ok());
    expect(result.ok).toBe(false);
    expect(result.failures).toContainEqual({ requirement: 'people', code: 'approvals_missing', message: 'Waiting for approval from me' });
    // Someone else asking: the owner's approval counts as an ordinary approval.
    expect(evaluateRequest(strict, ok({ requester: 'nephew' })).ok).toBe(true);
  });

  it('names the failed requirement: time, place, purpose (R2.8)', () => {
    expect(codes(evaluateRequest(OWNER, ok({ now: '2026-12-07T23:30:00Z' })))).toEqual(['time:outside_time']);
    expect(codes(evaluateRequest(OWNER, ok({ place: {} })))).toEqual(['place:not_at_place']);
    expect(codes(evaluateRequest(OWNER, ok({ purpose: '  ' })))).toEqual(['purpose:purpose_missing']);
  });

  it('ignores approvals given outside the window, before the request or after the decision (R2.9)', () => {
    const early = ok({ approvals: [...ok().approvals.slice(0, 2), { person: 'brother', answer: 'approve', at: '2026-12-07T13:00:00Z' }], opened_at: '2026-12-07T12:00:00Z' });
    expect(codes(evaluateRequest(OWNER, early))).toEqual(['time:approval_outside_time', 'people:approvals_missing']);
    const stale = ok({ approvals: [...ok().approvals.slice(0, 2), { person: 'brother', answer: 'approve', at: '2026-12-06T16:00:00Z' }] });
    expect(evaluateRequest(OWNER, stale).ok).toBe(false);
    const future = ok({ approvals: [...ok().approvals.slice(0, 2), { person: 'brother', answer: 'approve', at: '2026-12-07T17:00:00Z' }] });
    expect(evaluateRequest(OWNER, future).ok).toBe(false);
    // With applies_to: release, approval times are not window-checked.
    expect(evaluateRequest({ ...OWNER, time: { ...OWNER.time, applies_to: 'release' } }, early).ok).toBe(true);
  });

  it("uses each person's latest answer: a later denial withdraws an approval (R3.7)", () => {
    const withdrawn = ok({ approvals: [...ok().approvals, { person: 'wife', answer: 'deny', at: '2026-12-07T16:20:00Z' }] });
    const result = evaluateRequest(OWNER, withdrawn);
    expect(result.ok).toBe(false);
    expect(result.failures[0]).toEqual({ requirement: 'people', code: 'denied', message: 'Denied by wife' });
  });

  it('enforces minimum waits and vetoes', () => {
    const waiting = { ...OWNER, wait: { min_seconds: 86400 } };
    expect(codes(evaluateRequest(waiting, ok()))).toEqual(['wait:waiting']);
    const later = ok({ now: '2026-12-08T16:30:00Z', approvals: ok().approvals.map((a) => ({ ...a, at: a.at.replace('12-07', '12-08') })) });
    expect(evaluateRequest(waiting, { ...later, opened_at: '2026-12-07T16:00:00Z' }).ok).toBe(true);
    const vetoed = { ...later, opened_at: '2026-12-07T16:00:00Z', vetoes: [{ person: 'brother', at: '2026-12-07T20:00:00Z' }] };
    expect(codes(evaluateRequest(waiting, vetoed))).toEqual(['wait:vetoed']);
    expect(evaluateRequest({ ...OWNER, wait: { min_seconds: 86400, veto: 'none' } }, vetoed).ok).toBe(true);
  });

  it('enforces rate limits', () => {
    const limited = { ...OWNER, rate: { max: 1, per_days: 30 } };
    expect(codes(evaluateRequest(limited, ok({ uses: ['2026-11-20T16:00:00Z'] })))).toEqual(['rate:rate_limited']);
    expect(evaluateRequest(limited, ok({ uses: ['2026-10-20T16:00:00Z'] })).ok).toBe(true);
  });

  it("checks a dead man's switch, failing closed without a record (W3)", () => {
    const dead = { ...OWNER, liveness: { person: 'me', after_days: 30 } };
    expect(codes(evaluateRequest(dead, ok()))).toEqual(['liveness:no_check_in']);
    expect(codes(evaluateRequest(dead, ok({ last_seen: { me: '2026-11-20T16:00:00Z' } })))).toEqual(['liveness:checked_in']);
    expect(evaluateRequest(dead, ok({ last_seen: { me: '2026-10-01T16:00:00Z' } })).ok).toBe(true);
  });

  it('checks weak place evidence for the right people', () => {
    // Cells are named by keyed hashes (spec/procedure.md §3.1); the evaluator only checks membership.
    const [inside, other, away] = ['a', 'b', 'c'].map((x) => x.repeat(32));
    const weak = { ...OWNER, place: { strength: 'weak', who: 'everyone', weak: { radius_m: 200, cells: [inside, other] } } };
    const cells = { me: inside, wife: other, brother: away };
    const result = evaluateRequest(weak, ok({ place: { cells } }));
    expect(result.failures).toEqual([{ requirement: 'place', code: 'not_at_place', message: 'Not at the chosen place: brother' }]);
    expect(evaluateRequest(weak, ok({ place: { cells: { ...cells, brother: inside } } })).ok).toBe(true);
    expect(evaluateRequest(weak, ok({ place: { cells: { me: inside, wife: inside } } })).ok).toBe(false);
  });

  it('gives the same result for the same evidence', () => {
    expect(evaluateRequest(OWNER, ok())).toEqual(evaluateRequest(OWNER, ok()));
  });
});
