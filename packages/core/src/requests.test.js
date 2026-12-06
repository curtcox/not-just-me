import { describe, expect, it } from 'vitest';
import { answersFrom, expiresAt, requestState } from './requests.js';

const people = (...ids) => ids.map((person) => ({ person }));
const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: people('me', 'wife', 'brother') } };
const request = { requester: 'kid', purpose: 'Pay the tax', opened_at: 1_000_000, kind: 'reveal' };
const at = (s) => 1_000_000 + s;
const answer = (person, answer, s) => ({ typ: 'notjustme-answer/1', person, answer, iat: at(s) });
const state = (statements, extra = {}) => requestState({ procedure, request, statements, now: at(600), ...extra });

describe('request lifecycle', () => {
  it('is open until enough people approve, then ready', () => {
    expect(state([answer('me', 'approve', 10)]).state).toBe('open');
    expect(state([answer('me', 'approve', 10), answer('wife', 'approve', 20)]).state).toBe('ready');
  });
  it('a withdrawal cancels an approval until it is given again (R3.7)', () => {
    const withdrawn = [answer('me', 'approve', 10), answer('wife', 'approve', 20), { typ: 'notjustme-withdraw/1', person: 'wife', iat: at(30) }];
    expect(state(withdrawn).state).toBe('open');
    expect(state([...withdrawn, answer('wife', 'approve', 40)]).state).toBe('ready');
    expect(answersFrom(withdrawn).approvals.map((a) => a.person)).toEqual(['me']);
  });
  it('is denied once the others can no longer satisfy the procedure', () => {
    expect(state([answer('me', 'deny', 10)]).state).toBe('open');
    expect(state([answer('me', 'deny', 10), answer('wife', 'deny', 20)]).state).toBe('denied');
  });
  it("does not count the requester's own approval toward 'possible' unless self-approval is on", () => {
    const own = { ...request, requester: 'me' };
    expect(requestState({ procedure, request: own, statements: [answer('wife', 'deny', 10)], now: at(600) }).state).toBe('denied');
    expect(requestState({ procedure: { ...procedure, self_approval: true }, request: own, statements: [answer('wife', 'deny', 10)], now: at(600) }).state).toBe('open');
  });
  it('is vetoed by any custodian during the wait, unless the procedure says no veto', () => {
    const veto = [{ typ: 'notjustme-veto/1', person: 'brother', iat: at(30) }];
    expect(state(veto).state).toBe('vetoed');
    expect(requestState({ procedure: { ...procedure, wait: { min_seconds: 0, veto: 'none' } }, request, statements: veto, now: at(600) }).state).toBe('open');
  });
  it('expires after the wait plus its lifetime', () => {
    const waiting = { ...procedure, wait: { min_seconds: 3600 } };
    expect(expiresAt(waiting, request)).toBe(at(3600 + 72 * 3600));
    expect(requestState({ procedure: waiting, request, statements: [], now: at(3600 + 72 * 3600) }).state).toBe('expired');
  });
  it('is released, or rehearsed for a drill (R2.12), once the vault records it', () => {
    expect(state([], { released: true }).state).toBe('released');
    expect(requestState({ procedure, request: { ...request, kind: 'drill' }, statements: [], now: at(600), released: true }).state).toBe('rehearsed');
  });
});
