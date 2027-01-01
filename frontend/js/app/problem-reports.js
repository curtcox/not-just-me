/**
 * "Report a problem" (docs/problem-reports.md): what the app did, in memory only, and a dialog that
 * sends it to the people who run this copy once the person has read exactly what it holds.
 *
 * Record fixed names only. Never record a secret, a name, a circle or who is in one, a procedure, or
 * anything typed, and nothing the vault was asked or answered: no address, status, code or message.
 * An error's message can repeat any of those, so it is left out. The kind of error and the places in
 * the code it passed through say which message it was.
 */
import { Reporter, offerReport, openReportDialog, watchErrors } from '/lib/subetha-reports/reports.js';
import { h } from './dom.js';
import { PROBLEM_REPORTS } from './reports-config.js';

const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const NO_MESSAGE = 'Left out, because it could hold something private. The places below show which message it was.';
const PLACE = /\/((?:js|lib|sdk)\/[\w./-]+\.js):(\d+):(\d+)/g;
const MOST_PLACES = 12;
/** Kinds of error that mean the code is wrong or a connection failed, not that the vault or a person refused. */
const UNEXPECTED = ['TypeError', 'ReferenceError', 'RangeError'];
/** A person turning down a prompt, or leaving, is not a problem. */
const DECLINED = ['AbortError', 'NotAllowedError'];

/** The parts of an app address that are the app's own words; everything after them names a secret or a person. */
const SCREENS = { new: 'new secret', balance: 'balance', anchor: 'anchor', here: 'nearby', sense: 'anchor check', join: 'invitation', s: 'secret' };

let screen = 'start';
let offer = () => {};
const noted = new WeakSet();
const reporter = new Reporter({ app: 'Not Just Me', page: () => `/app/${screen.replaceAll(' ', '-')}` });

const hasExactly = (value, keys) => value !== null && typeof value === 'object' && Object.keys(value).sort().join() === [...keys].sort().join();
const isPublicKey = (key) => hasExactly(key, ['kty', 'crv', 'x', 'y']) && key.kty === 'EC' && key.crv === 'P-256' &&
  [key.x, key.y].every((n) => typeof n === 'string' && COORDINATE.test(n));

/** The settings if every part is right and they are for this address; otherwise null, which is off. */
export function reportSettings(config, origin) {
  if (!hasExactly(config, ['origin', 'topic', 'key', 'days']) || config.origin !== origin) return null;
  const { topic, key, days } = config;
  if (typeof topic !== 'string' || !TOPIC.test(topic) || !isPublicKey(key)) return null;
  return Number.isInteger(days) && days >= 1 && days <= 90 ? { topic, key: { ...key }, days } : null;
}

/** Which kind of screen an address opens, with nothing from the address itself. */
export function screenName(hash) {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 's' && parts[2] === 'r') return 'request';
  return Object.hasOwn(SCREENS, parts[0]) ? SCREENS[parts[0]] : 'home';
}

export function screenOpened(hash) {
  screen = screenName(hash);
  reporter.step('opened a screen', { screen });
}

/** `label` is the app's own fixed word for an action, such as "Creating" (a test checks each one). */
export const actionStarted = (label) => reporter.step('started an action', { action: label });

/** The kind of error and where it happened, without its message. */
export function describeError(error) {
  const name = typeof error?.name === 'string' && /^[A-Z][A-Za-z]{1,39}$/.test(error.name) ? error.name : 'Error';
  const stack = typeof error?.stack === 'string' ? error.stack : '';
  const places = [...stack.matchAll(PLACE)].slice(0, MOST_PLACES).map(([, file, line, column]) => `at ${file}:${line}:${column}`);
  return { name, message: NO_MESSAGE, stack: places.join('\n') };
}

/** Keeps a failure, once, and offers a report if it is not an ordinary refusal. */
export function actionFailed(label, error, { uncaught = false } = {}) {
  if (error !== null && typeof error === 'object') {
    if (noted.has(error)) return;
    noted.add(error);
  }
  const described = describeError(error);
  reporter.step('failed', { action: label });
  reporter.error(described);
  const broken = uncaught || UNEXPECTED.includes(described.name) || error?.status >= 500;
  if (broken && !DECLINED.includes(described.name)) offer();
}

/** Everything recorded so far, as it would be sent. For tests. */
export const recorded = () => reporter.build().text;

/** Starts recording uncaught errors, and shows the button if this copy has a topic for this address. */
export function startReports(footer, config = PROBLEM_REPORTS) {
  watchErrors({ error: (error) => actionFailed('something nobody caught', error, { uncaught: true }) }, { offer: false });
  const settings = reportSettings(config, location.origin);
  if (!settings) return;
  reporter.configure({ topic: settings.topic, key: settings.key });
  const dialog = { readers: 'the people who run this copy of Not Just Me', days: settings.days };
  offer = () => offerReport(reporter, dialog);
  footer.append(h('button#report-problem', { type: 'button', onclick: () => void openReportDialog(reporter, dialog) }, 'Report a problem'));
}
