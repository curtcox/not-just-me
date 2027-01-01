/**
 * Evaluates a request against a procedure's conditions and the people's answers (R2.8: the same
 * evidence always gives the same result, and a refusal names the requirement that failed). The vault
 * runs it before releasing its policy share; the time witness runs the time part before releasing
 * its own. Signatures on approvals and the anchor's proximity proof are checked before this, by the
 * caller: this function receives evidence already verified.
 */
import { DAY_MS, SECOND_MS } from './durations.js';
import { anchored } from './place.js';
import { approverHolders, effectiveTree } from './procedure.js';
import { satisfiedBy } from './sharing.js';

/**
 * Day of the week, date and minute of the day of an instant in a time zone.
 * @param {string} iso
 * @param {string} tz
 */
export function localTime(iso, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return { day: parts.weekday.toLowerCase().slice(0, 3), date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/**
 * Whether an instant satisfies a time condition, with the reason when it does not.
 * @param {any} time
 * @param {string} iso
 * @returns {{ok: boolean, reason?: string}}
 */
export function checkTime(time, iso) {
  const t = Date.parse(iso);
  if (time.not_before && t < Date.parse(time.not_before)) return { ok: false, reason: `before ${time.not_before}` };
  if (time.not_after && t > Date.parse(time.not_after)) return { ok: false, reason: `after ${time.not_after}` };
  const local = localTime(iso, time.tz);
  if (time.exceptions?.some((e) => e.date === local.date)) return { ok: false, reason: `${local.date} is a closed date` };
  if (time.windows) {
    const inside = time.windows.some((w) => {
      const [fh, fm] = w.from.split(':').map(Number);
      const [th, tm] = w.to.split(':').map(Number);
      return w.days.includes(local.day) && local.minute >= fh * 60 + fm && local.minute < th * 60 + tm;
    });
    if (!inside) return { ok: false, reason: `outside the allowed times (${local.day} ${String(Math.floor(local.minute / 60)).padStart(2, '0')}:${String(local.minute % 60).padStart(2, '0')} ${time.tz})` };
  }
  return { ok: true };
}

/** Why the place condition does not hold, or null. */
function checkPlace(place, evidence, humans, name) {
  if (!place) return null;
  const { anchor, seen, cells } = evidence.place || {};
  // An anchor with a share proves it by releasing the share; one without says whom it saw.
  if (anchored(place) && !seen) return anchor === true ? null : `No proof from the device at ${place.anchor}`;
  const { requester } = evidence;
  const who = place.who === 'requester' ? [requester] : place.who === 'each_approver' ? humans : [...new Set([requester, ...humans])];
  if (anchored(place)) {
    const unseen = who.filter((p) => !seen.includes(p));
    return who.length && !unseen.length ? null : `Not seen at ${place.anchor} in the last minutes: ${unseen.map(name).join(', ') || 'anyone who approved'}`;
  }
  const away = who.filter((p) => !place.weak.cells.includes(cells?.[p] || ''));
  return away.length ? `Not at the chosen place: ${away.map(name).join(', ')}` : null;
}

/**
 * @typedef {object} Evidence
 * @property {string} now trusted time of the decision (the witness's or the vault's clock)
 * @property {string} opened_at when the request was opened (witness timestamp when there is one)
 * @property {string} requester person id of the requester
 * @property {string} [purpose]
 * @property {{person: string, answer: 'approve' | 'deny', at: string}[]} [approvals] verified answers for this request
 * @property {{person: string, at: string}[]} [vetoes] vetoes during the wait
 * @property {string[]} [uses] times this secret was used under this procedure before
 * @property {{anchor?: boolean, seen?: string[], cells?: Record<string, string>}} [place] verified place evidence: whether the anchor's share came, or for an anchor without one the people it saw; each person's cell (spec/procedure.md §3.1)
 * @property {Record<string, string>} [last_seen] when each person last checked in (for liveness)
 * @property {Record<string, string>} [names] display names for messages
 */

/**
 * Evaluates a request.
 * @param {any} procedure a valid procedure
 * @param {Evidence} evidence
 * @returns {{ok: boolean, failures: {requirement: string, code: string, message: string}[], approved: string[], holders: string[]}}
 */
export function evaluateRequest(procedure, evidence) {
  const failures = [];
  const fail = (requirement, code, message) => failures.push({ requirement, code, message });
  const name = (id) => evidence.names?.[id] || id;
  const now = Date.parse(evidence.now);
  const opened = Date.parse(evidence.opened_at);
  const time = procedure.time;

  // Each person's latest answer within the request's lifetime counts once (R3.3, R2.9).
  const latest = new Map();
  for (const a of evidence.approvals || []) {
    const at = Date.parse(a.at);
    if (at < opened || at > now) continue;
    if (!latest.has(a.person) || Date.parse(latest.get(a.person).at) <= at) latest.set(a.person, a);
  }
  const approved = [];
  const denied = [];
  for (const [person, a] of latest) {
    if (a.answer === 'deny') {
      denied.push(person);
      continue;
    }
    if (person === evidence.requester && !procedure.self_approval) continue;
    if (time && time.applies_to !== 'release') {
      const check = checkTime(time, a.at);
      if (!check.ok) {
        fail('time', 'approval_outside_time', `${name(person)}'s approval was ${check.reason}, so it does not count`);
        continue;
      }
    }
    approved.push(person);
  }

  // Holders whose conditions hold: the vault judges everything else, so it is listed when the
  // remaining checks pass (added at the end).
  const roster = approverHolders(procedure);
  const approvalHolders = approved.map((p) => roster.get(p) ?? `person:${p}`);
  const holders = [...approvalHolders];
  if (time) {
    const check = checkTime(time, evidence.now);
    if (check.ok) holders.push(`time:${time.witness}`);
    else fail('time', 'outside_time', `The secret cannot be used now: ${check.reason}`);
  }

  const place = procedure.place;
  const humans = approved.filter((p) => !roster.get(p)?.startsWith('agent:'));
  const placeProblem = checkPlace(place, evidence, humans, name);
  if (placeProblem) fail('place', 'not_at_place', placeProblem);
  else if (anchored(place)) holders.push(`place:${place.anchor}`);

  const tree = effectiveTree(procedure);
  const peopleTree = effectiveTree({ ...procedure, time: undefined, place: undefined });
  if (!satisfiedBy(peopleTree, ['vault', ...approvalHolders])) {
    const waiting = [...roster.keys()].filter((p) => !approved.includes(p) && !denied.includes(p));
    if (denied.length) fail('people', 'denied', `Denied by ${denied.map(name).join(', ')}`);
    fail('people', 'approvals_missing', waiting.length ? `Waiting for approval from ${waiting.map(name).join(', ')}` : 'Not enough approvals');
  }

  const wait = procedure.wait;
  if (wait?.min_seconds && now - opened < wait.min_seconds * SECOND_MS) {
    fail('wait', 'waiting', `Released no sooner than ${new Date(opened + wait.min_seconds * SECOND_MS).toISOString()}`);
  }
  const vetoes = (evidence.vetoes || []).filter((v) => Date.parse(v.at) >= opened && Date.parse(v.at) <= now);
  if (wait?.veto !== 'none' && vetoes.length) fail('wait', 'vetoed', `Stopped by ${[...new Set(vetoes.map((v) => name(v.person)))].join(', ')}`);

  if (procedure.rate) {
    const since = now - procedure.rate.per_days * DAY_MS;
    const recent = (evidence.uses || []).filter((u) => Date.parse(u) > since && Date.parse(u) <= now).length;
    if (recent >= procedure.rate.max) fail('rate', 'rate_limited', `Already used ${recent} time${recent === 1 ? '' : 's'} in the last ${procedure.rate.per_days} days`);
  }
  // A dead man's switch (R2.6): only after the person has been silent long enough. No record denies.
  const live = procedure.liveness;
  if (live) {
    const seen = Date.parse(evidence.last_seen?.[live.person] ?? '');
    if (Number.isNaN(seen)) fail('liveness', 'no_check_in', `There is no record of when ${name(live.person)} last checked in`);
    else if (now - seen < live.after_days * DAY_MS) fail('liveness', 'checked_in', `${name(live.person)} checked in on ${new Date(seen).toISOString().slice(0, 10)}; this needs ${live.after_days} days without a check-in`);
  }
  if (procedure.purpose !== 'optional' && !(evidence.purpose || '').trim()) fail('purpose', 'purpose_missing', 'A purpose must be given');

  const blocking = failures.filter((f) => f.code !== 'approval_outside_time');
  if (!blocking.length) holders.push('vault');
  const ok = !blocking.length && satisfiedBy(tree, holders);
  return { ok, failures, approved, holders };
}

