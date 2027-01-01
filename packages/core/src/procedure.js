/**
 * Procedure documents (spec/procedure.md): validation, the effective holder tree, and the plain
 * language summary. Pure functions with no I/O, shared by the Worker, the witness and clients.
 */
import { DAY_SECONDS, HOUR_SECONDS, MINUTE_SECONDS } from './durations.js';
import { AGENT_FORMAT, DAYS, MAX_LEAVES, PROCEDURE_SCHEMA, isObject } from './procedure-schema.js';
import { anchored } from './place.js';
import { satisfiedBy } from './sharing.js';

export { DAYS, FORMAT, ID, MAX_CHILDREN, MAX_DEPTH, MAX_LEAVES } from './procedure-schema.js';

/** @typedef {{path: string, code: string, message: string}} Problem */
/** @typedef {{type: 'threshold', k: number, factors?: boolean, children: Node[]} | {type: 'leaf', holder: string, key: string}} Node */

/**
 * Every holder under a node of the effective tree.
 * @param {Node} node
 * @returns {Set<string>}
 */
export function holdersOf(node) {
  if (node.type === 'leaf') return new Set([node.holder]);
  const set = new Set();
  for (const child of node.children) for (const holder of holdersOf(child)) set.add(holder);
  return set;
}

/** The kind of each holder ID named by the approval tree, in first occurrence order. */
export function approverHolders(procedure) {
  const holders = new Map();
  const visit = (node) => {
    if ('person' in node) holders.set(node.person, `person:${node.person}`);
    if ('agent' in node) holders.set(node.agent, `agent:${node.agent}`);
    for (const child of node.all || node.any || node.of || []) visit(child);
  };
  visit(procedure.require);
  return holders;
}

/** The custodian IDs named by the approval tree, in first occurrence order. */
export function approversOf(procedure) {
  return [...approverHolders(procedure).keys()];
}

/**
 * Builds the normalized tree: all → threshold n of n, any → threshold 1 of n. Leaves name the
 * holder (whose approval counts) and the key that receives the share.
 * @param {any} node
 * @param {string} [person] set inside a person's factors
 * @returns {Node}
 */
function normalize(node, person) {
  // Nodes inside a person's factors are marked: their leaves all belong to that one person, so the
  // one-holder-counts-once rule does not apply among them.
  const mark = person ? { factors: true } : {};
  if ('all' in node) return { type: 'threshold', k: node.all.length, ...mark, children: node.all.map((c) => normalize(c, person)) };
  if ('any' in node) return { type: 'threshold', k: 1, ...mark, children: node.any.map((c) => normalize(c, person)) };
  if ('threshold' in node) return { type: 'threshold', k: node.threshold, ...mark, children: node.of.map((c) => normalize(c, person)) };
  if ('authenticator' in node) return { type: 'leaf', holder: `person:${person}`, key: `person:${person}#${node.authenticator}` };
  if ('agent' in node) return { type: 'leaf', holder: `agent:${node.agent}`, key: `agent:${node.agent}` };
  if (node.factors) return normalize(node.factors, node.person);
  return { type: 'leaf', holder: `person:${node.person}`, key: `person:${node.person}` };
}

/**
 * The effective tree: all(vault-policy, [time-witness], [place-anchor], require). Call only on a
 * valid procedure.
 * @param {any} procedure
 * @returns {Node}
 */
export function effectiveTree(procedure) {
  const children = [{ type: 'leaf', holder: 'vault', key: 'vault' }];
  if (procedure.time) children.push({ type: 'leaf', holder: `time:${procedure.time.witness}`, key: `time:${procedure.time.witness}` });
  if (anchored(procedure.place)) children.push({ type: 'leaf', holder: `place:${procedure.place.anchor}`, key: `place:${procedure.place.anchor}` });
  children.push(normalize(procedure.require));
  return { type: 'threshold', k: children.length, children };
}

/** Problems with holders counted twice (spec §2) in a normalized tree. */
function checkDisjoint(node, path, problems) {
  if (node.type === 'leaf' || node.factors) return;
  if (node.k >= 2) {
    const seen = new Map();
    node.children.forEach((child, i) => {
      for (const holder of holdersOf(child)) {
        if (seen.has(holder) && seen.get(holder) !== i) problems.push({ path, code: 'holder_counted_twice', message: `${holder} appears under two children of a node that needs ${node.k}, so one approval could count twice` });
        seen.set(holder, i);
      }
    });
  }
  node.children.forEach((child, i) => checkDisjoint(child, `${path}[${i}]`, problems));
}

function countLeaves(node) {
  return node.type === 'leaf' ? 1 : node.children.reduce((sum, child) => sum + countLeaves(child), 0);
}

/**
 * Validates a procedure document.
 * @param {any} procedure
 * @param {{allowAgents?: boolean}} [options] only callers that verify agent enrollment may use format 2
 * @returns {Problem[]} empty when valid
 */
export function validateProcedure(procedure, { allowAgents = false } = {}) {
  const problems = [];
  if (!isObject(procedure)) return [{ path: '', code: 'invalid_procedure', message: 'a procedure must be an object' }];
  for (const key of Object.keys(procedure)) if (!Object.hasOwn(PROCEDURE_SCHEMA, key)) problems.push({ path: key, code: 'unknown_member', message: `${key} is not a procedure member` });
  for (const [key, member] of Object.entries(PROCEDURE_SCHEMA)) {
    if (member.required || procedure[key] !== undefined) member.check(procedure[key], problems, allowAgents && procedure.format === AGENT_FORMAT);
  }
  if (problems.length) return problems;
  const tree = effectiveTree(procedure);
  if (countLeaves(tree) > MAX_LEAVES) problems.push({ path: 'require', code: 'too_many_holders', message: `at most ${MAX_LEAVES} holder leaves` });
  checkDisjoint(tree, 'effective', problems);
  if (procedure.format === AGENT_FORMAT) checkAgentPolicy(procedure, problems);
  return problems;
}

function checkAgentPolicy(procedure, problems) {
  const require = normalize(procedure.require);
  const holders = [...holdersOf(require)];
  const agents = holders.filter((holder) => holder.startsWith('agent:'));
  if (agents.some((holder) => holders.includes(`person:${holder.slice(6)}`))) {
    problems.push({ path: 'require', code: 'conflicting_approver_kind', message: 'an approver ID must name either a person or an agent' });
  }
  if (satisfiedBy(require, agents)) {
    problems.push({ path: 'require', code: 'human_approval_required', message: 'every approval path needs at least one person' });
  }
  if (agents.includes(`agent:${procedure.liveness?.person}`)) {
    problems.push({ path: 'liveness.person', code: 'invalid_liveness', message: 'an agent cannot satisfy a check-in' });
  }
}

const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

function list(items, conjunction) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items.at(-1)}`;
}

function describeDays(days) {
  const sorted = DAYS.filter((d) => days.includes(d));
  const start = DAYS.indexOf(sorted[0]);
  const contiguous = sorted.length >= 3 && sorted.every((d, i) => DAYS.indexOf(d) === start + i);
  return contiguous ? `${DAY_NAMES[sorted[0]]} to ${DAY_NAMES[sorted.at(-1)]}` : list(sorted.map((d) => DAY_NAMES[d]), 'and');
}

/** One phrase for a `require` node. */
function describeNode(node, name) {
  if ('agent' in node) return `${name(node.agent)} (software agent)`;
  if ('person' in node) {
    const who = name(node.person);
    if (!node.factors) return who;
    return `${who} (using ${describeNode(node.factors, (id) => id)})`;
  }
  if ('authenticator' in node) return name(node.authenticator);
  const children = (node.all || node.any || node.of).map((child) => describeNode(child, name));
  const wrap = (text, child) => ('person' in child || 'agent' in child || 'authenticator' in child ? text : `(${text})`);
  const parts = (node.all || node.any || node.of).map((child, i) => wrap(children[i], child));
  if (node.all) return parts.length === 1 ? parts[0] : `all of ${list(parts, 'and')}`;
  if (node.any) return parts.length === 1 ? parts[0] : `one of ${list(parts, 'or')}`;
  return `any ${node.threshold} of ${list(parts, 'and')}`;
}

function placeSentence(p) {
  const who = { requester: 'The requester must be', each_approver: 'Each approver must be', everyone: 'Everyone must be together' }[p.who];
  if (p.strength === 'sensed') return `${who} at ${p.anchor}, with their phone seen and heard by a device kept there.`;
  if (p.strength === 'witnessed') return `${who} at ${p.anchor}, as witnessed by a device kept there.`;
  return `${who} within ${p.weak.radius_m} m of the chosen place, by phone location (weak evidence).`;
}

/**
 * The plain-language summary (spec §5): one sentence per requirement.
 * @param {any} procedure a valid procedure
 * @param {Record<string, string>} [names] display names by person id
 * @returns {string[]}
 */
export function describeProcedure(procedure, names = {}) {
  const name = (id) => names[id] || id;
  const sentences = [];
  const r = procedure.require;
  if ('person' in r) sentences.push(`${describeNode(r, name)} must approve.`);
  else if (r.all && r.all.every((c) => 'person' in c && !c.factors)) sentences.push(`${list(r.all.map((c) => name(c.person)), 'and')} must all approve.`);
  else {
    const text = describeNode(r, name);
    sentences.push(`Approval is needed from ${text}.`);
  }
  const t = procedure.time;
  if (t) {
    if (t.windows) {
      const windows = t.windows.map((w) => `${describeDays(w.days)}, ${w.from}–${w.to}`);
      const scope = t.applies_to === 'release' ? 'for the release' : 'for each approval and for the release';
      sentences.push(`Only ${list(windows, 'or')} (${t.tz}), checked by ${t.witness}, ${scope}.`);
    }
    if (t.exceptions?.length) sentences.push(`Not on ${list(t.exceptions.map((e) => e.date), 'or')}.`);
    if (t.not_before) sentences.push(`Not before ${t.not_before}.`);
    if (t.not_after) sentences.push(`Not after ${t.not_after}.`);
  }
  const p = procedure.place;
  if (p) {
    sentences.push(placeSentence(p));
  }
  const wait = procedure.wait;
  if (wait?.min_seconds) {
    const veto = wait.veto === 'none' ? '' : ', during which any custodian can stop it';
    sentences.push(`The secret is released no sooner than ${formatDuration(wait.min_seconds)} after the request${veto}.`);
  }
  if (procedure.rate) sentences.push(procedure.rate.max === 1 ? `At most once every ${procedure.rate.per_days} days.` : `At most ${procedure.rate.max} times every ${procedure.rate.per_days} days.`);
  if (procedure.liveness) sentences.push(`Only if ${name(procedure.liveness.person)} has not checked in for ${procedure.liveness.after_days} day${procedure.liveness.after_days === 1 ? '' : 's'} (a dead man's switch).`);
  if (procedure.self_approval) sentences.push("The requester's own approval counts, with a different factor from the one used to ask.");
  sentences.push(procedure.purpose === 'optional' ? 'A purpose may be given.' : 'A purpose must be given.');
  return sentences;
}

/**
 * "3 days", "2 hours", "90 seconds".
 * @param {number} seconds
 */
export function formatDuration(seconds) {
  for (const [unit, size] of [['day', DAY_SECONDS], ['hour', HOUR_SECONDS], ['minute', MINUTE_SECONDS]]) {
    if (seconds >= size && seconds % size === 0) {
      const n = seconds / size;
      return `${n} ${unit}${n === 1 ? '' : 's'}`;
    }
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/**
 * The procedure with `from` replaced by `to` wherever a person is named: a role hand-off
 * (spec/changes.md §5).
 * @param {any} procedure
 * @param {string} from
 * @param {string} to
 */
export function replacePerson(procedure, from, to) {
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, k === 'person' && v === from ? to : walk(v)]));
    return node;
  };
  return walk(procedure);
}
