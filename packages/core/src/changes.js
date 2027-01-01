/**
 * Classifies a procedure change as strengthening, weakening or neutral (R7.6, spec/changes.md).
 * Strengthening takes effect at once (within P4). Weakening waits 7 days under the current version
 * with veto (D10), and removing a person waits 30 days without that person's vote. When a change
 * both strengthens and weakens, it is weakening. When the classifier cannot decide, it says weakening:
 * the safe direction.
 */
import { DAY_SECONDS } from './durations.js';
import { anchored } from './place.js';
import { approverHolders, effectiveTree, DAYS } from './procedure.js';
import { satisfiedBy, leaves } from './sharing.js';

/** Above this many distinct holders, `require` trees are compared structurally, not by enumeration. */
export const MAX_EXACT_HOLDERS = 16;

/**
 * Compares the `require` parts by the sets of people that satisfy them.
 * @returns {{stronger: boolean, weaker: boolean, exact: boolean}}
 */
function compareRequire(before, after) {
  const treeOf = (p) => effectiveTree({ ...p, time: undefined, place: undefined });
  const a = treeOf(before);
  const b = treeOf(after);
  const holders = [...new Set([...leaves(a), ...leaves(b)].map((l) => l.holder))].filter((h) => h !== 'vault');
  if (holders.length > MAX_EXACT_HOLDERS) {
    const same = JSON.stringify(before.require) === JSON.stringify(after.require);
    return { stronger: false, weaker: !same, exact: false };
  }
  let stronger = false;
  let weaker = false;
  for (let mask = 0; mask < 1 << holders.length && !(stronger && weaker); mask++) {
    const set = ['vault', ...holders.filter((_, i) => mask & (1 << i))];
    const oldOk = satisfiedBy(a, set);
    const newOk = satisfiedBy(b, set);
    if (newOk && !oldOk) weaker = true;
    if (oldOk && !newOk) stronger = true;
  }
  return { stronger, weaker, exact: true };
}

/** Each person's factors tree (or null for "any enrolled authenticator"). */
function factorsByPerson(node, out = new Map()) {
  if ('person' in node) out.set(node.person, node.factors || null);
  for (const child of node.all || node.any || node.of || []) factorsByPerson(child, out);
  return out;
}

function compareFactors(before, after, change) {
  const a = factorsByPerson(before.require);
  const b = factorsByPerson(after.require);
  for (const [person, newFactors] of b) {
    if (!a.has(person)) continue;
    const oldFactors = a.get(person);
    if (JSON.stringify(oldFactors) === JSON.stringify(newFactors)) continue;
    if (!oldFactors) change.strengthen(`${person} now needs specific factors`);
    else if (!newFactors) change.weaken(`${person} no longer needs specific factors`);
    else {
      const wrap = (f) => effectiveTree({ format: 'notjustme-procedure/1', id: 'f', require: { person, factors: f } });
      // Factor trees all belong to one holder, so compare them by authenticator.
      const byKey = compareByKey(wrap(oldFactors), wrap(newFactors));
      if (byKey.weaker) change.weaken(`${person}'s factors can be satisfied in new ways`);
      if (byKey.stronger) change.strengthen(`${person}'s factors need more`);
    }
  }
}

/** Like compareRequire, but over receiving keys (authenticators) instead of holders. */
function compareByKey(a, b) {
  const keyed = (tree) => JSON.parse(JSON.stringify(tree).replaceAll('"holder"', '"person_holder"').replaceAll('"key"', '"holder"'));
  const ka = keyed(a);
  const kb = keyed(b);
  const keys = [...new Set([...leaves(ka), ...leaves(kb)].map((l) => l.holder))];
  if (keys.length > MAX_EXACT_HOLDERS) return { stronger: false, weaker: true, exact: false };
  let stronger = false;
  let weaker = false;
  for (let mask = 0; mask < 1 << keys.length; mask++) {
    const set = keys.filter((_, i) => mask & (1 << i));
    const oldOk = satisfiedBy(ka, set);
    const newOk = satisfiedBy(kb, set);
    if (newOk && !oldOk) weaker = true;
    if (oldOk && !newOk) stronger = true;
  }
  return { stronger, weaker, exact: true };
}

/** Minutes of the week a time condition allows (every minute when there are no windows). */
function allowedMinutes(time) {
  const minutes = new Uint8Array(7 * 1440);
  if (!time?.windows) return minutes.fill(1);
  for (const w of time.windows) {
    const [fh, fm] = w.from.split(':').map(Number);
    const [th, tm] = w.to.split(':').map(Number);
    for (const day of w.days) {
      const base = DAYS.indexOf(day) * 1440;
      for (let m = fh * 60 + fm; m < th * 60 + tm; m++) minutes[base + m] = 1;
    }
  }
  return minutes;
}

function orderedRule(value, weaker, stronger) {
  return (before, after, change) => {
    const a = value(before);
    const b = value(after);
    if (b < a) change.weaken(weaker);
    if (b > a) change.strengthen(stronger);
  };
}

function applyRules(rules, before, after, change) {
  for (const compare of Object.values(rules)) if (compare) compare(before, after, change);
}

const TIME_RULES = {
  witness: (a, b, change) => {
    if (a.witness !== b.witness) change.weaken(`the time witness changes from ${a.witness} to ${b.witness}`);
  },
  tz: (a, b, change) => {
    if (a.tz !== b.tz) change.weaken(`the time zone changes from ${a.tz} to ${b.tz}`);
  },
  windows: (a, b, change) => {
    const ma = allowedMinutes(a);
    const mb = allowedMinutes(b);
    if (mb.some((v, i) => v && !ma[i])) change.weaken('the time windows allow new times');
    if (ma.some((v, i) => v && !mb[i])) change.strengthen('the time windows are narrower');
  },
  exceptions: (a, b, change) => {
    const ea = new Set((a.exceptions || []).map((e) => e.date));
    const eb = new Set((b.exceptions || []).map((e) => e.date));
    if ([...ea].some((d) => !eb.has(d))) change.weaken('closed dates were removed');
    if ([...eb].some((d) => !ea.has(d))) change.strengthen('closed dates were added');
  },
  applies_to: orderedRule((t) => t.applies_to === 'release' ? 0 : 1,
    'the windows no longer apply to each approval', 'the windows now apply to each approval'),
  not_before: orderedRule((t) => t.not_before ? Date.parse(t.not_before) : -Infinity,
    'not_before is earlier or removed', 'not_before is later'),
  not_after: orderedRule((t) => t.not_after ? -Date.parse(t.not_after) : -Infinity,
    'not_after is later or removed', 'not_after is earlier'),
};

function compareTime(before, after, change) {
  const a = before.time;
  const b = after.time;
  if (!a && !b) return;
  if (!a) return change.strengthen('a time condition was added');
  if (!b) return change.weaken('the time condition was removed');
  applyRules(TIME_RULES, a, b, change);
}

const PLACE_RULES = {
  who: (a, b, change) => {
    if (a.who === b.who) return;
    if (b.who === 'everyone') change.strengthen('everyone must now be together at the place');
    else change.weaken(`who must be at the place changes from ${a.who} to ${b.who}`);
  },
  strength: (a, b, change) => {
    orderedRule((p) => anchored(p) ? 1 : 0,
      'the place is no longer witnessed by an anchor', 'the place is now witnessed by an anchor')(a, b, change);
    if (anchored(a) && anchored(b)) orderedRule((p) => p.strength === 'sensed' ? 1 : 0,
      'the anchor no longer has to see and hear the phone', 'the anchor must now see and hear the phone')(a, b, change);
  },
  anchor: (a, b, change) => {
    if (anchored(a) && anchored(b) && a.anchor !== b.anchor) {
      change.weaken(`the place anchor changes from ${a.anchor} to ${b.anchor}`);
    }
  },
  weak: (a, b, change) => {
    if (a.strength !== 'weak' || b.strength !== 'weak') return;
    // A change on the same grid is no wider exactly when its cells are among the old cells.
    const old = new Set(a.weak.cells);
    if (b.weak.cells.some((c) => !old.has(c))) change.weaken('the place area allows new locations');
    else if (b.weak.cells.length < a.weak.cells.length) change.strengthen('the place area is smaller');
    if (b.weak.radius_m > a.weak.radius_m) change.weaken('a blurrier phone location is accepted');
    if (b.weak.radius_m < a.weak.radius_m) change.strengthen('a phone location must be more precise');
  },
};

function comparePlace(before, after, change) {
  const a = before.place;
  const b = after.place;
  if (!a && !b) return;
  if (!a) return change.strengthen('a place condition was added');
  if (!b) return change.weaken('the place condition was removed');
  applyRules(PLACE_RULES, a, b, change);
}

const WAIT_RULES = {
  min_seconds: orderedRule((w) => w?.min_seconds || 0, 'the minimum wait is shorter', 'the minimum wait is longer'),
  veto: orderedRule((w) => w?.veto === 'none' ? 0 : 1,
    'custodians can no longer veto during the wait', 'custodians can now veto during the wait'),
};

function compareRate(before, after, change) {
  const a = before.rate;
  const b = after.rate;
  if (!a && !b) return;
  if (!a) return change.strengthen('a rate limit was added');
  if (!b) return change.weaken('the rate limit was removed');
  if (b.max > a.max || b.per_days < a.per_days) change.weaken('the rate limit allows more uses');
  if (b.max < a.max || b.per_days > a.per_days) change.strengthen('the rate limit allows fewer uses');
}

function compareLiveness(before, after, change) {
  const a = before.liveness;
  const b = after.liveness;
  if (!a && !b) return;
  if (!a) return change.strengthen("a dead man's switch was added");
  if (!b) return change.weaken("the dead man's switch was removed");
  if (a.person !== b.person) {
    change.weaken("the dead man's switch watches someone else");
    change.strengthen("the dead man's switch watches someone else");
  } else if (b.after_days < a.after_days) change.weaken("the dead man's switch fires sooner");
  else if (b.after_days > a.after_days) change.strengthen("the dead man's switch fires later");
}

function compareApprovers(before, after, change) {
  const require = compareRequire(before, after);
  if (require.weaker) change.weaken(require.exact ? 'new sets of people can satisfy the procedure' : 'the approvers changed in a way too large to compare exactly');
  if (require.stronger) change.strengthen('some sets of people that satisfied the procedure no longer do');
  compareFactors(before, after, change);
}

/** Change rules in reason display order. Format, id and label have no effect on approvals. */
export const CHANGE_RULES = Object.freeze({
  format: null,
  id: null,
  label: null,
  require: compareApprovers,
  time: compareTime,
  place: comparePlace,
  wait: (before, after, change) => applyRules(WAIT_RULES, before.wait, after.wait, change),
  rate: compareRate,
  liveness: compareLiveness,
  purpose: orderedRule((p) => p.purpose === 'optional' ? 0 : 1, 'a purpose is no longer required', 'a purpose is now required'),
  self_approval: orderedRule((p) => p.self_approval ? 0 : 1,
    "the requester's own approval now counts", "the requester's own approval no longer counts"),
});

/** Nested condition rules. */
export const CONDITION_CHANGE_RULES = Object.freeze({ time: TIME_RULES, place: PLACE_RULES, wait: WAIT_RULES });

/**
 * Classifies a change between two valid procedures.
 * @param {any} before
 * @param {any} after
 * @returns {{class: 'strengthening' | 'weakening' | 'neutral', strengthens: string[], weakens: string[], removed_people: string[], added_people: string[]}}
 */
export function classifyChange(before, after) {
  const strengthens = [];
  const weakens = [];
  const change = { strengthen: (reason) => strengthens.push(reason), weaken: (reason) => weakens.push(reason) };
  applyRules(CHANGE_RULES, before, after, change);
  const oldPeople = approverHolders(before);
  const newPeople = approverHolders(after);
  const removed = [...oldPeople.keys()].filter((p) => oldPeople.get(p) !== newPeople.get(p));
  // Removing someone takes away their say, however the rest compares: always weakening (D10).
  if (removed.length) change.weaken(`${removed.join(', ')} would no longer be asked`);
  return {
    class: weakens.length ? 'weakening' : strengthens.length ? 'strengthening' : 'neutral',
    strengthens,
    weakens,
    removed_people: removed,
    added_people: [...newPeople.keys()].filter((p) => newPeople.get(p) !== oldPeople.get(p)),
  };
}

/**
 * The waiting period a change needs (D10): none for strengthening or neutral changes, 7 days for
 * weakening, 30 days when a person is removed. A secret may fix longer waits (R7.5).
 * @param {ReturnType<typeof classifyChange>} result
 * @param {{weakening_days?: number, removal_days?: number}} [fixed]
 */
/**
 * How a change request is judged (D10, P4): under the current version, with the wait the change
 * needs and any custodian able to veto during it. When the change removes people, the remaining
 * custodians approve it (the proposed `require`), and a removed person's veto alone does not stop it.
 * Proposing a change is its proposer's approval of it; without that, a procedure such as "all of us"
 * could never change (P1 is about uses, not changes).
 * The vault and the time witness both judge change requests with this.
 * @param {any} current the procedure as it stands
 * @param {any} proposed
 * @param {{weakening_days?: number, removal_days?: number}} [fixed]
 */
export function changeRules(current, proposed, fixed) {
  const result = classifyChange(current, proposed);
  const wait_seconds = Math.max(requiredWaitDays(result, fixed) * DAY_SECONDS, current.wait?.min_seconds || 0);
  const removed = result.removed_people;
  const procedure = {
    ...current,
    ...(removed.length ? { require: proposed.require } : {}),
    self_approval: true,
    ...(wait_seconds ? { wait: { min_seconds: wait_seconds, veto: result.class === 'weakening' ? 'any_custodian' : (current.wait?.veto ?? 'any_custodian') } } : {}),
  };
  /**
   * The statements that count: the proposer's approval as of the request, and every statement but a
   * removed person's veto.
   * @param {any[]} all accepted payloads
   * @param {{requester: string, opened_at: number}} request
   */
  const statements = (all, { requester, opened_at }) => [
    { typ: 'notjustme-answer/1', person: requester, answer: 'approve', iat: opened_at, jti: 'proposal' },
    ...all.filter((s) => !(s.typ === 'notjustme-veto/1' && removed.includes(s.person))),
  ];
  return { ...result, wait_seconds, procedure, statements };
}

export function requiredWaitDays(result, { weakening_days = 7, removal_days = 30 } = {}) {
  if (result.class !== 'weakening') return 0;
  return result.removed_people.length ? Math.max(removal_days, weakening_days) : weakening_days;
}
