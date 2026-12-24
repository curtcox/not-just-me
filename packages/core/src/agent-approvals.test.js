import { expect, it } from 'vitest';
import { classifyChange } from './changes.js';
import { evaluateRequest } from './evaluate.js';
import { describeProcedure, validateProcedure } from './procedure.js';
import { requestState } from './requests.js';

const owner = { person: 'owner' };
const reviewer = { person: 'reviewer' };
const agent = { agent: 'calendar' };
const secondAgent = { agent: 'records' };
const mixed = { id: 'mixed', format: 'notjustme-procedure/2', require: { all: [owner, agent] } };
const allowAgents = { allowAgents: true };
const now = '2026-12-24T12:00:00Z';
const evidence = { now, opened_at: now, requester: 'requester', purpose: 'Test' };
const approve = (person) => ({ person, answer: 'approve', at: now });

it('requires explicit format 2 support before accepting an agent procedure', () => {
  expect(validateProcedure(mixed)).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'invalid_format' })]));
  expect(validateProcedure({ ...mixed, format: 'notjustme-procedure/1' }, allowAgents)).not.toEqual([]);
  expect(validateProcedure(mixed, allowAgents)).toEqual([]);
  expect(describeProcedure(mixed)[0]).toContain('calendar (software agent)');
});

it('rejects any sufficient set that has only agents, including across branches', () => {
  const require = { threshold: 2, of: [{ any: [owner, agent] }, { any: [reviewer, secondAgent] }, { person: 'sam' }] };
  expect(validateProcedure({ ...mixed, require }, allowAgents)).toEqual([expect.objectContaining({ code: 'human_approval_required' })]);
  expect(validateProcedure({ ...mixed, require: { ...require, threshold: 3 } }, allowAgents)).toEqual([]);
});

it('rejects ambiguous roles and prohibits agents as the subject of a check-in', () => {
  expect(validateProcedure({ ...mixed, require: { all: [owner, agent, { person: 'calendar' }] } }, allowAgents))
    .toEqual([expect.objectContaining({ code: 'conflicting_approver_kind' })]);
  expect(validateProcedure({ ...mixed, liveness: { person: 'calendar', after_days: 1 } }, allowAgents))
    .toEqual([expect.objectContaining({ code: 'invalid_liveness' })]);
});

it('counts an agent by its own holder and needs a person to make an approval sufficient', () => {
  expect(evaluateRequest(mixed, { ...evidence, approvals: [approve('calendar')] }).ok).toBe(false);
  expect(evaluateRequest(mixed, { ...evidence, approvals: [approve('calendar'), approve('owner')] }))
    .toMatchObject({ ok: true, holders: ['agent:calendar', 'person:owner', 'vault'] });
});

it('does not close a request on denial when another agent can still complete the quorum', () => {
  const procedure = { ...mixed, require: { all: [owner, { any: [agent, secondAgent] }] } };
  const opened_at = Date.parse(now) / 1000;
  const request = { requester: 'requester', purpose: 'Test', opened_at };
  const deny = (person) => ({ person, typ: 'notjustme-answer/1', answer: 'deny', iat: opened_at });
  const judge = (statements) => requestState({ procedure, request, statements, now: opened_at }).state;
  expect(judge([deny('calendar')])).toBe('open');
  expect(judge([deny('calendar'), deny('records')])).toBe('denied');
});

it('treats changing a human slot to an agent as losing the human approval', () => {
  const before = { ...mixed, format: 'notjustme-procedure/1', require: { all: [owner, { person: 'calendar' }] } };
  expect(classifyChange(before, mixed)).toMatchObject({ class: 'weakening', removed_people: ['calendar'] });
});
