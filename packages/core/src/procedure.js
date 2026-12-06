/**
 * Procedure documents (spec/procedure.md): validation, the effective holder tree, and the plain
 * language summary. Pure functions with no I/O, shared by the Worker, the witness and clients.
 */

export const FORMAT = 'notjustme-procedure/1';
export const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_CHILDREN = 16;
export const MAX_DEPTH = 8;
export const MAX_LEAVES = 64;
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const TOP = ['format', 'id', 'label', 'require', 'time', 'place', 'wait', 'rate', 'liveness', 'purpose', 'self_approval'];
const TIME = ['witness', 'tz', 'windows', 'exceptions', 'applies_to', 'not_before', 'not_after'];
const PLACE = ['strength', 'anchor', 'who', 'weak'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @typedef {{path: string, code: string, message: string}} Problem */
/** @typedef {{type: 'threshold', k: number, factors?: boolean, children: Node[]} | {type: 'leaf', holder: string, key: string}} Node */

/**
 * The centre of a weak place in degrees (the procedure keeps microdegrees: canonical JSON has only
 * integers).
 * @param {{lat_e6: number, lon_e6: number}} weak
 */
export const placeCentre = (weak) => ({ lat: weak.lat_e6 / 1e6, lon: weak.lon_e6 / 1e6 });

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return typeof tz === 'string' && tz.includes('/');
  } catch {
    return false;
  }
}

/**
 * Checks a node of `require` (or of a person's `factors`). `leafKind` is 'person' or 'authenticator'.
 * @param {any} node
 * @param {string} path
 * @param {number} depth
 * @param {'person'|'authenticator'} leafKind
 * @param {Problem[]} problems
 */
function checkNode(node, path, depth, leafKind, problems) {
  const fail = (code, message, at = path) => problems.push({ path: at, code, message });
  if (depth > MAX_DEPTH) return fail('too_deep', `nesting is deeper than ${MAX_DEPTH}`);
  if (!isObject(node)) return fail('invalid_node', 'a node must be an object');
  const keys = Object.keys(node);
  const kind = ['all', 'any', 'threshold', leafKind].find((k) => k in node);
  if (!kind) return fail('invalid_node', `a node must be all, any, threshold or ${leafKind}`);
  const allowed = { all: ['all'], any: ['any'], threshold: ['threshold', 'of'], person: ['person', 'factors'], authenticator: ['authenticator'] }[kind];
  for (const key of keys) if (!allowed.includes(key)) fail('unknown_member', `${key} is not allowed in a ${kind} node`, `${path}.${key}`);
  if (kind === leafKind) {
    if (!ID.test(node[kind] ?? '')) fail('invalid_id', `${kind} must be an id`, `${path}.${kind}`);
    if (kind === 'person' && node.factors !== undefined) checkNode(node.factors, `${path}.factors`, depth + 1, 'authenticator', problems);
    return;
  }
  const children = kind === 'threshold' ? node.of : node[kind];
  const listPath = `${path}.${kind === 'threshold' ? 'of' : kind}`;
  if (!Array.isArray(children) || children.length < 1 || children.length > MAX_CHILDREN) return fail('invalid_children', `must list 1–${MAX_CHILDREN} children`, listPath);
  if (kind === 'threshold' && !(Number.isInteger(node.threshold) && node.threshold >= 1 && node.threshold <= children.length)) {
    fail('invalid_threshold', `threshold must be an integer from 1 to ${children.length}`, `${path}.threshold`);
  }
  children.forEach((child, i) => checkNode(child, `${listPath}[${i}]`, depth + 1, leafKind, problems));
}

function checkTime(time, problems) {
  const fail = (path, code, message) => problems.push({ path: `time${path}`, code, message });
  if (!isObject(time)) return fail('', 'invalid_time', 'time must be an object');
  for (const key of Object.keys(time)) if (!TIME.includes(key)) fail(`.${key}`, 'unknown_member', `${key} is not a time member`);
  if (!ID.test(time.witness ?? '')) fail('.witness', 'invalid_id', 'witness must be an id');
  if (!validZone(time.tz)) fail('.tz', 'invalid_zone', 'tz must be an IANA time zone such as America/Chicago');
  if (time.windows !== undefined) {
    if (!Array.isArray(time.windows) || time.windows.length < 1 || time.windows.length > 14) fail('.windows', 'invalid_windows', 'windows must list 1–14 windows');
    else {
      time.windows.forEach((w, i) => {
        const at = `.windows[${i}]`;
        if (!isObject(w) || Object.keys(w).some((k) => !['days', 'from', 'to'].includes(k))) return fail(at, 'invalid_window', 'a window has only days, from and to');
        if (!Array.isArray(w.days) || !w.days.length || w.days.some((d) => !DAYS.includes(d)) || new Set(w.days).size !== w.days.length) fail(`${at}.days`, 'invalid_days', `days must list different days from ${DAYS.join(', ')}`);
        if (!HHMM.test(w.from ?? '') || !HHMM.test(w.to ?? '')) fail(at, 'invalid_window', 'from and to must be HH:MM');
        else if (w.to <= w.from) fail(at, 'invalid_window', 'to must be later than from; split overnight windows in two');
      });
    }
  }
  if (time.exceptions !== undefined) {
    if (!Array.isArray(time.exceptions) || time.exceptions.length > 64) fail('.exceptions', 'invalid_exceptions', 'exceptions must list at most 64 dates');
    else time.exceptions.forEach((e, i) => {
      if (!isObject(e) || !DATE.test(e.date ?? '') || e.closed !== true || Object.keys(e).length !== 2) fail(`.exceptions[${i}]`, 'invalid_exception', 'an exception is { date: "YYYY-MM-DD", closed: true }');
    });
  }
  if (time.applies_to !== undefined && !['approvals_and_release', 'release'].includes(time.applies_to)) fail('.applies_to', 'invalid_value', 'applies_to must be approvals_and_release or release');
  for (const key of ['not_before', 'not_after']) {
    if (time[key] !== undefined && (typeof time[key] !== 'string' || Number.isNaN(Date.parse(time[key])))) fail(`.${key}`, 'invalid_instant', `${key} must be an ISO 8601 instant`);
  }
  if (time.not_before && time.not_after && Date.parse(time.not_after) <= Date.parse(time.not_before)) fail('.not_after', 'invalid_instant', 'not_after must be later than not_before');
  if (time.windows === undefined && time.not_before === undefined && time.not_after === undefined) fail('', 'empty_time', 'time needs windows, not_before or not_after');
}

function checkPlace(place, problems) {
  const fail = (path, code, message) => problems.push({ path: `place${path}`, code, message });
  if (!isObject(place)) return fail('', 'invalid_place', 'place must be an object');
  for (const key of Object.keys(place)) if (!PLACE.includes(key)) fail(`.${key}`, 'unknown_member', `${key} is not a place member`);
  if (!['requester', 'each_approver', 'everyone'].includes(place.who)) fail('.who', 'invalid_value', 'who must be requester, each_approver or everyone');
  if (place.strength === 'witnessed') {
    if (!ID.test(place.anchor ?? '')) fail('.anchor', 'invalid_id', 'a witnessed place names its anchor');
    if (place.weak !== undefined) fail('.weak', 'unknown_member', 'weak applies only to strength weak');
  } else if (place.strength === 'weak') {
    const w = place.weak;
    if (place.anchor !== undefined) fail('.anchor', 'unknown_member', 'anchor applies only to strength witnessed');
    const ok = isObject(w) && Object.keys(w).sort().join() === 'lat_e6,lon_e6,radius_m' && [w.lat_e6, w.lon_e6, w.radius_m].every(Number.isSafeInteger) && Math.abs(w.lat_e6) <= 90e6 && Math.abs(w.lon_e6) <= 180e6 && w.radius_m >= 50 && w.radius_m <= 5000;
    if (!ok) fail('.weak', 'invalid_place', 'weak is { lat_e6, lon_e6, radius_m }: microdegrees and a radius of 50–5000 m');
  } else fail('.strength', 'invalid_value', 'strength must be witnessed or weak');
}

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
  if (procedure.place?.strength === 'witnessed') children.push({ type: 'leaf', holder: `place:${procedure.place.anchor}`, key: `place:${procedure.place.anchor}` });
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
 * @returns {Problem[]} empty when valid
 */
export function validateProcedure(procedure) {
  const problems = [];
  if (!isObject(procedure)) return [{ path: '', code: 'invalid_procedure', message: 'a procedure must be an object' }];
  for (const key of Object.keys(procedure)) if (!TOP.includes(key)) problems.push({ path: key, code: 'unknown_member', message: `${key} is not a procedure member` });
  if (procedure.format !== FORMAT) problems.push({ path: 'format', code: 'invalid_format', message: `format must be ${FORMAT}` });
  if (!ID.test(procedure.id ?? '')) problems.push({ path: 'id', code: 'invalid_id', message: 'id must be an id' });
  if (procedure.label !== undefined && (typeof procedure.label !== 'string' || procedure.label.length > 100)) problems.push({ path: 'label', code: 'invalid_label', message: 'label must be a string of at most 100 characters' });
  checkNode(procedure.require, 'require', 1, 'person', problems);
  if (procedure.time !== undefined) checkTime(procedure.time, problems);
  if (procedure.place !== undefined) checkPlace(procedure.place, problems);
  const w = procedure.wait;
  if (w !== undefined && !(isObject(w) && Object.keys(w).every((k) => ['min_seconds', 'veto'].includes(k)) && Number.isInteger(w.min_seconds ?? 0) && (w.min_seconds ?? 0) >= 0 && (w.min_seconds ?? 0) <= 31536000 && [undefined, 'any_custodian', 'none'].includes(w.veto))) {
    problems.push({ path: 'wait', code: 'invalid_wait', message: 'wait is { min_seconds: 0–31536000, veto: any_custodian | none }' });
  }
  const r = procedure.rate;
  if (r !== undefined && !(isObject(r) && Object.keys(r).length === 2 && Number.isInteger(r.max) && r.max >= 1 && r.max <= 100 && Number.isInteger(r.per_days) && r.per_days >= 1 && r.per_days <= 3650)) {
    problems.push({ path: 'rate', code: 'invalid_rate', message: 'rate is { max: 1–100, per_days: 1–3650 }' });
  }
  const l = procedure.liveness;
  if (l !== undefined && !(isObject(l) && Object.keys(l).sort().join() === 'after_days,person' && ID.test(l.person ?? '') && Number.isInteger(l.after_days) && l.after_days >= 1 && l.after_days <= 3650)) {
    problems.push({ path: 'liveness', code: 'invalid_liveness', message: 'liveness is { person: id, after_days: 1–3650 }' });
  }
  if (procedure.purpose !== undefined && !['required', 'optional'].includes(procedure.purpose)) problems.push({ path: 'purpose', code: 'invalid_value', message: 'purpose must be required or optional' });
  if (procedure.self_approval !== undefined && typeof procedure.self_approval !== 'boolean') problems.push({ path: 'self_approval', code: 'invalid_value', message: 'self_approval must be true or false' });
  if (problems.length) return problems;
  const tree = effectiveTree(procedure);
  if (countLeaves(tree) > MAX_LEAVES) problems.push({ path: 'require', code: 'too_many_holders', message: `at most ${MAX_LEAVES} holder leaves` });
  checkDisjoint(tree, 'effective', problems);
  return problems;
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
  if ('person' in node) {
    const who = name(node.person);
    if (!node.factors) return who;
    return `${who} (using ${describeNode(node.factors, (id) => id)})`;
  }
  if ('authenticator' in node) return name(node.authenticator);
  const children = (node.all || node.any || node.of).map((child) => describeNode(child, name));
  const wrap = (text, child) => ('person' in child || 'authenticator' in child ? text : `(${text})`);
  const parts = (node.all || node.any || node.of).map((child, i) => wrap(children[i], child));
  if (node.all) return parts.length === 1 ? parts[0] : `all of ${list(parts, 'and')}`;
  if (node.any) return parts.length === 1 ? parts[0] : `one of ${list(parts, 'or')}`;
  return `any ${node.threshold} of ${list(parts, 'and')}`;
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
    const who = { requester: 'The requester must be', each_approver: 'Each approver must be', everyone: 'Everyone must be together' }[p.who];
    sentences.push(p.strength === 'witnessed' ? `${who} at ${p.anchor}, as witnessed by a device kept there.` : `${who} within ${p.weak.radius_m} m of the chosen place, by phone location (weak evidence).`);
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
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]]) {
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
