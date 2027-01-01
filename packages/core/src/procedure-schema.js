/** The supported procedure members, constraints and validation messages. */
import { YEAR_SECONDS } from './durations.js';
import { MAX_CELLS, MAX_RADIUS_M, MIN_RADIUS_M, anchored, isWeakPlace } from './place.js';

export const FORMAT = 'notjustme-procedure/1';
export const AGENT_FORMAT = 'notjustme-procedure/2';
export const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_CHILDREN = 16;
export const MAX_DEPTH = 8;
export const MAX_LEAVES = 64;
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @typedef {{path: string, code: string, message: string}} Problem */

/** Whether a value is a JSON object rather than an array or scalar. */
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return typeof tz === 'string' && tz.includes('/');
  } catch {
    return false;
  }
}

/**
 * Checks a node of `require` or of a person's `factors`.
 * @param {any} node
 * @param {string} path
 * @param {number} depth
 * @param {string[]} leafKinds
 * @param {Problem[]} problems
 */
function checkNode(node, path, depth, leafKinds, problems) {
  const fail = (code, message, at = path) => problems.push({ path: at, code, message });
  if (depth > MAX_DEPTH) return fail('too_deep', `nesting is deeper than ${MAX_DEPTH}`);
  if (!isObject(node)) return fail('invalid_node', 'a node must be an object');
  const keys = Object.keys(node);
  const kind = ['all', 'any', 'threshold', ...leafKinds].find((k) => k in node);
  if (!kind) return fail('invalid_node', `a node must be all, any, threshold or ${leafKinds.join(' or ')}`);
  const allowed = { all: ['all'], any: ['any'], threshold: ['threshold', 'of'], person: ['person', 'factors'], agent: ['agent'], authenticator: ['authenticator'] }[kind];
  for (const key of keys) if (!allowed.includes(key)) fail('unknown_member', `${key} is not allowed in a ${kind} node`, `${path}.${key}`);
  if (leafKinds.includes(kind)) {
    if (!ID.test(node[kind] ?? '')) fail('invalid_id', `${kind} must be an id`, `${path}.${kind}`);
    if (kind === 'person' && node.factors !== undefined) checkNode(node.factors, `${path}.factors`, depth + 1, ['authenticator'], problems);
    return;
  }
  const children = kind === 'threshold' ? node.of : node[kind];
  const listPath = `${path}.${kind === 'threshold' ? 'of' : kind}`;
  if (!Array.isArray(children) || children.length < 1 || children.length > MAX_CHILDREN) return fail('invalid_children', `must list 1–${MAX_CHILDREN} children`, listPath);
  if (kind === 'threshold' && !(Number.isInteger(node.threshold) && node.threshold >= 1 && node.threshold <= children.length)) {
    fail('invalid_threshold', `threshold must be an integer from 1 to ${children.length}`, `${path}.threshold`);
  }
  children.forEach((child, i) => checkNode(child, `${listPath}[${i}]`, depth + 1, leafKinds, problems));
}

function checkTime(time, problems) {
  const fail = (path, code, message) => problems.push({ path: `time${path}`, code, message });
  if (!isObject(time)) return fail('', 'invalid_time', 'time must be an object');
  for (const key of Object.keys(time)) if (!Object.hasOwn(TIME, key)) fail(`.${key}`, 'unknown_member', `${key} is not a time member`);
  if (!ID.test(time.witness ?? '')) fail('.witness', 'invalid_id', 'witness must be an id');
  if (!validZone(time.tz)) fail('.tz', 'invalid_zone', 'tz must be an IANA time zone such as America/Chicago');
  if (time.windows !== undefined) {
    if (!Array.isArray(time.windows) || !inRange(time.windows.length, TIME.windows.length)) fail('.windows', 'invalid_windows', `windows must list ${rangeText(TIME.windows.length)} windows`);
    else {
      time.windows.forEach((w, i) => {
        const at = `.windows[${i}]`;
        if (!isObject(w) || Object.keys(w).some((k) => !WINDOW_MEMBERS.includes(k))) return fail(at, 'invalid_window', 'a window has only days, from and to');
        if (!Array.isArray(w.days) || !w.days.length || w.days.some((d) => !DAYS.includes(d)) || new Set(w.days).size !== w.days.length) fail(`${at}.days`, 'invalid_days', `days must list different days from ${DAYS.join(', ')}`);
        if (!HHMM.test(w.from ?? '') || !HHMM.test(w.to ?? '')) fail(at, 'invalid_window', 'from and to must be HH:MM');
        else if (w.to <= w.from) fail(at, 'invalid_window', 'to must be later than from; split overnight windows in two');
      });
    }
  }
  if (time.exceptions !== undefined) {
    if (!Array.isArray(time.exceptions) || time.exceptions.length > TIME.exceptions.max) fail('.exceptions', 'invalid_exceptions', `exceptions must list at most ${TIME.exceptions.max} dates`);
    else time.exceptions.forEach((e, i) => {
      if (!isObject(e) || !DATE.test(e.date ?? '') || e.closed !== true || Object.keys(e).length !== 2) fail(`.exceptions[${i}]`, 'invalid_exception', 'an exception is { date: "YYYY-MM-DD", closed: true }');
    });
  }
  if (time.applies_to !== undefined && !TIME.applies_to.values.includes(time.applies_to)) fail('.applies_to', 'invalid_value', `applies_to must be ${TIME.applies_to.values.join(' or ')}`);
  for (const key of ['not_before', 'not_after']) {
    if (time[key] !== undefined && (typeof time[key] !== 'string' || Number.isNaN(Date.parse(time[key])))) fail(`.${key}`, 'invalid_instant', `${key} must be an ISO 8601 instant`);
  }
  if (time.not_before && time.not_after && Date.parse(time.not_after) <= Date.parse(time.not_before)) fail('.not_after', 'invalid_instant', 'not_after must be later than not_before');
  if (time.windows === undefined && time.not_before === undefined && time.not_after === undefined) fail('', 'empty_time', 'time needs windows, not_before or not_after');
}

function checkPlace(place, problems) {
  const fail = (path, code, message) => problems.push({ path: `place${path}`, code, message });
  if (!isObject(place)) return fail('', 'invalid_place', 'place must be an object');
  for (const key of Object.keys(place)) if (!Object.hasOwn(PLACE, key)) fail(`.${key}`, 'unknown_member', `${key} is not a place member`);
  if (!PLACE.who.values.includes(place.who)) fail('.who', 'invalid_value', `who must be ${choiceText(PLACE.who.values)}`);
  if (anchored(place)) {
    if (!ID.test(place.anchor ?? '')) fail('.anchor', 'invalid_id', `a ${place.strength} place names its anchor`);
    if (place.weak !== undefined) fail('.weak', 'unknown_member', 'weak applies only to strength weak');
  } else if (place.strength === 'weak') {
    if (place.anchor !== undefined) fail('.anchor', 'unknown_member', 'anchor applies only to strength sensed or witnessed');
    if (!isWeakPlace(place.weak)) fail('.weak', 'invalid_place', `weak is { radius_m, cells }: a radius of ${MIN_RADIUS_M}–${MAX_RADIUS_M} m and 1–${MAX_CELLS} sorted cell names (packages/core/src/place.js)`);
  } else fail('.strength', 'invalid_value', `strength must be ${choiceText(PLACE.strength.values)}`);
}

const inRange = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
const rangeText = ([min, max]) => `${min}–${max}`;
const choiceText = (values) => [values.slice(0, -1).join(', '), values.at(-1)].filter(Boolean).join(' or ');
const code = (value) => `\`${value}\``;
const describe = (member, values, by = '') => ({ member, values, by });
const invalidUnless = (path, code, message, test) => (value, problems) => {
  if (!test(value)) problems.push({ path, code, message });
};

const WINDOW_MEMBERS = ['days', 'from', 'to'];
const WINDOW_LENGTH = [1, 14];
const EXCEPTION_LIMIT = 64;
const TIME_SCOPES = ['approvals_and_release', 'release'];
const PLACE_STRENGTHS = ['sensed', 'witnessed', 'weak'];
const PLACE_PEOPLE = ['requester', 'each_approver', 'everyone'];
const WAIT_SECONDS = [0, YEAR_SECONDS];
const VETOES = ['any_custodian', 'none'];
const RATE_MAX = [1, 100];
const DAY_RANGE = [1, 3650];
const PURPOSES = ['required', 'optional'];
const LABEL_LENGTH = 100;

const TIME = {
  witness: { doc: describe(code('time.witness'), 'A witness id. Adds a `time-witness` holder.', 'Time witness') },
  tz: { doc: describe(code('time.tz'), 'An IANA zone') },
  windows: {
    length: WINDOW_LENGTH,
    doc: describe(code('time.windows'), `${rangeText(WINDOW_LENGTH)} of \`{ days: ["${DAYS[0]}"…"${DAYS.at(-1)}"], from: "HH:MM", to: "HH:MM" }\`. \`to\` > \`from\`; no overnight windows (use two).`),
  },
  exceptions: {
    max: EXCEPTION_LIMIT,
    doc: describe(code('time.exceptions'), `Up to ${EXCEPTION_LIMIT} of \`{ date: "YYYY-MM-DD", closed: true }\``),
  },
  applies_to: {
    values: TIME_SCOPES,
    doc: describe(code('time.applies_to'), `${code(TIME_SCOPES[0])} (default, P2) or ${code(TIME_SCOPES[1])}`),
  },
  not_before: { doc: describe('`time.not_before`, `time.not_after`', 'ISO 8601 instants (validity period)') },
  not_after: {},
};

const PLACE = {
  strength: {
    values: PLACE_STRENGTHS,
    doc: describe(code('place.strength'), `${code('sensed')} (spec/anchors.md §5) or ${code('witnessed')} (each adds a \`place-anchor\` holder named by \`place.anchor\`), or ${code('weak')}`, 'Anchor or vault'),
  },
  anchor: {},
  who: {
    values: PLACE_PEOPLE,
    doc: describe(code('place.who'), `${choiceText(PLACE_PEOPLE.map(code))} (co-presence, flagged by T11 warnings)`),
  },
  weak: { doc: describe(code('place.weak'), `For \`weak\`: \`{ radius_m, cells }\`: a radius of ${MIN_RADIUS_M}–${MAX_RADIUS_M} m and 1–${MAX_CELLS} sorted, distinct cell names (§3.1). No coordinates (R5.4).`, 'Vault') },
};

const WAIT = {
  min_seconds: { doc: describe(code('wait.min_seconds'), `0 – ${WAIT_SECONDS[1].toLocaleString('en-US')} (one year). Measured from the time witness's timestamp of the request when there is one.`, 'Witness, else vault') },
  veto: { doc: describe(code('wait.veto'), `${code(VETOES[0])} (default) or ${code(VETOES[1])}`, 'Vault') },
};

const rateShape = `{ max: ${rangeText(RATE_MAX)}, per_days: ${rangeText(DAY_RANGE)} }`;
const livenessShape = `{ person: id, after_days: ${rangeText(DAY_RANGE)} }`;

/** Top-level members in validation order. Conditions provide their reference-table rows. */
export const PROCEDURE_SCHEMA = Object.freeze({
  format: {
    required: true,
    check: (value, problems, agents) => {
      if (value !== FORMAT && !(agents && value === AGENT_FORMAT)) problems.push({ path: 'format', code: 'invalid_format', message: `format must be ${FORMAT}` });
    },
  },
  id: {
    required: true,
    check: invalidUnless('id', 'invalid_id', 'id must be an id', (value) => ID.test(value ?? '')),
  },
  label: {
    check: invalidUnless('label', 'invalid_label', `label must be a string of at most ${LABEL_LENGTH} characters`,
      (value) => typeof value === 'string' && value.length <= LABEL_LENGTH),
  },
  require: {
    required: true,
    check: (value, problems, agents) => checkNode(value, 'require', 1, agents ? ['person', 'agent'] : ['person'], problems),
  },
  time: { members: TIME, check: checkTime },
  place: { members: PLACE, check: checkPlace },
  wait: {
    members: WAIT,
    check: invalidUnless('wait', 'invalid_wait', `wait is { min_seconds: ${rangeText(WAIT_SECONDS)}, veto: ${VETOES.join(' | ')} }`,
      (value) => isObject(value) && Object.keys(value).every((key) => Object.hasOwn(WAIT, key)) &&
        inRange(value.min_seconds ?? 0, WAIT_SECONDS) && (value.veto === undefined || VETOES.includes(value.veto))),
  },
  rate: {
    check: invalidUnless('rate', 'invalid_rate', `rate is ${rateShape}`,
      (value) => isObject(value) && Object.keys(value).length === 2 && inRange(value.max, RATE_MAX) && inRange(value.per_days, DAY_RANGE)),
    doc: describe(code('rate'), code(rateShape), 'Vault'),
  },
  liveness: {
    check: invalidUnless('liveness', 'invalid_liveness', `liveness is ${livenessShape}`,
      (value) => isObject(value) && Object.keys(value).sort().join() === 'after_days,person' &&
        ID.test(value.person ?? '') && inRange(value.after_days, DAY_RANGE)),
    doc: describe(code('liveness'), [
      `${code(livenessShape)}: a dead man's switch.`,
      'Usable only if that custodian has not checked in for `after_days` (R2.6).',
      "The secret's creation counts as a check-in; with no record at all it denies (R2.10).",
      'A check-in during a request stops it.',
      'The watched person is reminded by push a week and a day before it fires (`src/vault/reminders.js`, an hourly Cron Trigger).',
    ].join(' '), 'Vault'),
  },
  purpose: {
    check: invalidUnless('purpose', 'invalid_value', `purpose must be ${PURPOSES.join(' or ')}`, (value) => PURPOSES.includes(value)),
    doc: describe(code('purpose'), `${code(PURPOSES[0])} (default) or ${code(PURPOSES[1])}`, 'Vault'),
  },
  self_approval: {
    check: invalidUnless('self_approval', 'invalid_value', 'self_approval must be true or false', (value) => typeof value === 'boolean'),
    doc: describe(code('self_approval'), '`false` (default, P1) or `true`', 'Vault'),
  },
});

/** Rows in the procedure specification's conditions table. */
export function conditionRows() {
  return Object.values(PROCEDURE_SCHEMA).flatMap(({ doc, members }) =>
    (members ? Object.values(members).map((member) => member.doc) : [doc]).filter(Boolean))
    .map(({ member, values, by }) => `| ${member} | ${values} | ${by ? `${by} ` : ''}|`);
}
