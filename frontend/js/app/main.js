/**
 * The Not Just Me web app (phase 2): sign in with DBA, set up an authenticator, create a secret,
 * invite custodians, choose who must approve, and request, approve and reveal. Hash routes:
 *   #/                       home: your secrets
 *   #/new                    a new secret
 *   #/join/<secret>/<code>   accept an invitation
 *   #/s/<secret>             a secret
 *   #/s/<secret>/r/<digest>  a request
 *   #/balance                the prepaid balance
 *   #/here/<via>/<secret>/<anchor>/<request>/<code>…  confirm being at an anchor (spec/anchors.md §2)
 *   #/sense/<secret>/<anchor>/<request>/<nonce>  answer an anchor's check (spec/anchors.md §5)
 */
import { anchorView } from './anchor-view.js';
import { nearbyView } from './nearby-view.js';
import { senseView } from './sense-view.js';
import { h, notice, show } from './dom.js';
import { api, getConfig, getDevice, vaultOrigin } from './session.js';
import { createLeafKey, prfSupported } from './leaf.js';
import { hardwareKeys, nativePlatform, onAppLinkOpened, onNativeNoticeOpened, onResume } from './native.js';
import { autoCheckIn, keepAlive, setAutoCheckIn } from './liveness.js';
import { deleteAccountSection, exportSection } from './account-view.js';
import { secretView } from './secret-view.js';
import { requestView } from './request-view.js';
import { noticesSection } from './notices.js';
import { TYPE_NAMES } from './key-view.js';
import { balanceLine, balanceView, createQuote } from './balance-view.js';
import { pinSection } from './roles-view.js';
import { actionFailed, actionStarted, screenOpened, startReports } from './problem-reports.js';

let me = null;
/** Whether keepAlive has run since the app opened. */
let opened = false;

/** Runs an action, showing progress and errors in the notice line. */
export async function act(label, fn) {
  notice(`${label}…`);
  actionStarted(label);
  try {
    const result = await fn();
    notice('');
    return result;
  } catch (error) {
    actionFailed(label, error);
    notice(error.message || String(error), 'error');
    throw error;
  }
}

async function signInView() {
  const cfg = await getConfig();
  const device = await getDevice();
  if (device.kind === 'dev') {
    const account = h('input#account', { name: 'account', required: true, autocomplete: 'off', placeholder: 'acct_me', pattern: '[A-Za-z0-9_\\-]{1,64}' });
    return show(
      h('h1', { tabindex: -1 }, 'Sign in'),
      h('p.warn', null, 'Local development: test sign-in with a fake devicebasedauth.org.'),
      h('form', { onsubmit: async (e) => { e.preventDefault(); await act('Signing in', () => device.signIn(account.value)); route(); } },
        h('label', { for: 'account' }, 'Test account'), account, h('button.primary', { type: 'submit' }, 'Sign in')),
    );
  }
  return show(
    h('h1', { tabindex: -1 }, 'Sign in'),
    h('p', null, 'Not Just Me identifies people and their devices with devicebasedauth.org. You approve this device there once.'),
    h('button.primary', { onclick: async () => { await act('Waiting for devicebasedauth.org', () => device.signIn()); route(); } }, `Sign in with ${new URL(cfg.dba_issuer).host}`),
  );
}

async function setupView() {
  if (!me.name) {
    const name = h('input#name', { name: 'name', required: true, maxlength: 80, autocomplete: 'name' });
    return show(
      h('h1', { tabindex: -1 }, 'Your name'),
      h('p', null, 'The people you guard secrets with see this name on every request and approval.'),
      h('form', { onsubmit: async (e) => { e.preventDefault(); me = await act('Saving', () => api('PUT', '/me', { body: { name: name.value } })); route(); } },
        h('label', { for: 'name' }, 'Name'), name, h('button.primary', { type: 'submit' }, 'Continue')),
    );
  }
  const hardware = await hardwareKeys();
  const supported = hardware || (await prfSupported());
  const label = h('input#label', { name: 'label', required: true, value: 'phone', pattern: '[a-z0-9][a-z0-9_\\-]{0,63}' });
  return show(
    h('h1', { tabindex: -1 }, 'Set up your authenticator'),
    hardware
      ? h('p', null, 'Your share of each secret is locked to a key in this phone\u2019s secure hardware. It can never leave this phone, and unlocks only with your face, fingerprint or passcode.')
      : h('p', null, 'Your share of each secret is locked to a passkey or security key. Only that authenticator can unlock it, and only when you approve.'),
    supported ? null : h('p.warn', null, 'This browser may not support the passkey feature Not Just Me needs (WebAuthn PRF). Try a current Chrome, Edge, Safari or Firefox.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      await act('Creating your key', async () => {
        const key = await createLeafKey({ account: me.account, name: me.name });
        await api('POST', '/me/keys', { body: { label: label.value, public_key: key.public_key, credential_id: key.credential_id, backup_eligible: key.backup_eligible, backup_state: key.backup_state, ...(key.hardware ? { hardware: key.hardware } : {}), ...(key.attestation ? { attestation: key.attestation } : {}) } });
      });
      route();
    } }, h('label', { for: 'label' }, 'Name for this authenticator'), label, h('button.primary', { type: 'submit' }, 'Create key')),
  );
}

async function homeView() {
  const secrets = await Promise.all(me.secrets.map((id) => api('GET', `/secrets/${id}`).catch(() => null)));
  return show(
    h('h1', { tabindex: -1 }, `Hello, ${me.name}`),
    h('h2', null, 'Your secrets'),
    secrets.filter(Boolean).length
      ? h('ul.cards', null, secrets.filter(Boolean).map((s) => h('li', null, h('a', { href: `#/s/${s.id}` }, s.label), ' ', h('span.badge', null, s.status === 'draft' ? 'setting up' : 'active'))))
      : h('p', null, 'None yet. Create one, or open the invitation link someone gave you.'),
    await balanceLine(),
    me.may_create ? h('p', null, h('a.button', { href: '#/new' }, 'New secret')) : h('p.small', null, 'Not Just Me is invite-only for now. Once you accept an invitation from someone you know, you can create secrets of your own.'),
    noticesSection(me, act, route),
    nativePlatform() ? h('label.check', null, h('input#auto-checkin', { type: 'checkbox', checked: autoCheckIn(), onchange: (e) => { setAutoCheckIn(e.target.checked); keepAlive(me).catch(() => {}); } }),
      ' Check in for me whenever I open this app, for secrets with a dead man’s switch on me') : null,
    h('h2', null, 'Your authenticators'),
    h('ul.keys', null, me.keys.map((k) => h('li', null, `${k.label}: `, k.disabled_at ? `disabled on ${new Date(k.disabled_at).toLocaleDateString()}` : k.hardware ? `in this device\u2019s secure hardware${k.attested ? ' (checked)' : ' (as the app reports)'}` : k.backup_eligible ? 'transferable via your platform account' : 'this device only',
      k.disabled_at ? null : [' ', h('button.danger', { 'aria-label': `Disable ${k.label}`, onclick: async () => {
        if (!confirm(`Disable ${k.label}? Do this if the device is lost or stolen. It stops receiving pieces of your secrets at once, and cannot be turned back on.`)) return;
        await act('Disabling', () => api('POST', `/me/keys/${k.key_id}/disable`));
        route();
      } }, 'Disable')]))),
    h('p.small', null, 'A new device can receive your pieces of a secret a week after it is added, once everyone involved has been told.'),
    pinSection(me),
    exportSection(act),
    deleteAccountSection(act, route),
  );
}

async function newView() {
  const label = h('input#label', { required: true, maxlength: 120, placeholder: 'Bank PIN' });
  const person = h('input#person', { required: true, value: 'me', pattern: '[a-z0-9][a-z0-9_\\-]{0,63}' });
  const type = h('select#type', null, Object.entries(TYPE_NAMES).map(([value, name]) => h('option', { value }, name)));
  return show(
    h('h1', { tabindex: -1 }, 'New secret'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const s = await act('Creating', () => api('POST', '/secrets', { body: { label: label.value, person: person.value, type: type.value } }));
      location.hash = `#/s/${s.id}`;
    } },
    h('label', { for: 'label' }, 'What is it?'), label,
    h('label', { for: 'type' }, 'Kind'), type,
    h('p.small', null, 'A value (a PIN, a password) is revealed to whoever is approved. A document safe and a signing key are never revealed: approved requests open one document, or sign one message, and the key stays split.'),
    h('label', { for: 'person' }, 'Your short id in this secret (others will be "wife", "brother"…)'), person,
    await createQuote(),
    h('button.primary', { type: 'submit' }, 'Create')),
  );
}

function joinView(secret, code) {
  return show(
    h('h1', { tabindex: -1 }, 'You are invited'),
    h('p', null, 'Someone you know asked you to help guard a secret. If you accept, nobody can use it without the approvals its procedure names, which may include yours.'),
    h('button.primary', { onclick: async () => {
      await act('Accepting', () => api('POST', '/invites/accept', { body: { secret, code } }));
      location.hash = `#/s/${secret}`;
    } }, 'Accept'),
    h('a.button', { href: '#/' }, 'Not now'),
  );
}

/**
 * Shows the screen for the current hash. A screen that was still loading when the hash changed may
 * draw over the newer one, so if the hash moved meanwhile, route again: the last to finish shows
 * the current hash.
 */
export async function route() {
  const hash = location.hash;
  screenOpened(hash);
  await showRoute();
  if (location.hash !== hash) await route();
}

/** The screens that links shown by an anchor open. */
const ANCHOR_LINKS = new Map([['here', nearbyView], ['sense', senseView]]);

async function showRoute() {
  try {
    const device = await getDevice();
    if (!(await device.ready())) return signInView();
    me = await api('GET', '/me');
    document.querySelector('#who').textContent = me.name ? `${me.name}` : '';
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    if (!me.name || !me.keys.length) return setupView();
    if (!opened) { opened = true; keepAlive(me).catch(() => {}); }
    if (parts[0] === 'new') return newView();
    if (parts[0]?.startsWith('balance')) return balanceView();
    if (parts[0] === 'anchor' && parts.length === 3) return anchorView(parts[1], parts[2]);
    if (ANCHOR_LINKS.has(parts[0])) return ANCHOR_LINKS.get(parts[0])(parts.slice(1));
    if (parts[0] === 'join' && parts.length === 3) return joinView(parts[1], parts[2]);
    if (parts[0] === 's' && parts[2] === 'r' && parts[3]) return requestView(parts[1], parts[3], me);
    if (parts[0] === 's' && parts[1]) return secretView(parts[1], me);
    return homeView();
  } catch (error) {
    actionFailed('opening a screen', error);
    notice(error.message || String(error), 'error');
  }
}

startReports(document.querySelector('footer'));
window.addEventListener('hashchange', route);
onNativeNoticeOpened((hash) => { location.hash = hash; });
onAppLinkOpened(vaultOrigin(), (hash) => { location.hash = hash; });
// Coming back to the front re-checks the switches without redrawing, so nothing typed is lost.
onResume(() => { if (me?.keys?.length) keepAlive(me).catch(() => {}); });
route();
