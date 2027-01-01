/**
 * Helpers shared by the app's Playwright tests: people in their own browser contexts, each with a
 * virtual WebAuthn authenticator with PRF and a test device from the fake DBA issuer.
 */
import { expect, test } from '@playwright/test';

const DBA = 'http://127.0.0.1:8791';
const run = Date.now().toString(36);

/** The whole id of a test account: its own for each test and run. */
export const accountOf = (account) => `${account}_${test.info().testId.slice(-8)}_${run}`;

/** Calls one of the fake issuer's test endpoints. */
export async function fakeDbaCall(path, body) {
  return (await fetch(`${DBA}/test/${path}`, { method: 'POST', body: JSON.stringify(body) })).json();
}

/** Redraws the current screen. A reload would sign out: the test device lives only in the tab. */
export async function refresh(page) {
  await page.evaluate(() => {
    // show() replaces main's children, so the marker goes away with the old screen.
    document.querySelector('main').append(Object.assign(document.createElement('i'), { id: 'stale' }));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.locator('#stale').waitFor({ state: 'detached' });
}

/**
 * A stand-in for the native shell (task M1): Capacitor reports a native platform, and NjmKeys keeps
 * each key as a non-extractable WebCrypto ECDH key, which, like the Secure Enclave, can do the
 * Diffie-Hellman step but never give up its private half. `window.njmAgreeCalls` counts prompts.
 */
function fakeNativeShell({ platform, hardware }) {
  const keys = new Map();
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  window.njmAgreeCalls = 0;
  const NjmKeys = {
    status: async () => ({ available: true, hardware }),
    async create({ alias }) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      keys.set(alias, pair.privateKey);
      return { publicKey: hex(await crypto.subtle.exportKey('raw', pair.publicKey)).toUpperCase(), hardware };
    },
    async agree({ alias, peers }) {
      window.njmAgreeCalls += 1;
      const key = keys.get(alias);
      if (!key) throw new Error('no such key on this device');
      const secrets = [];
      for (const peer of peers) {
        const pub = await crypto.subtle.importKey('raw', unhex(peer), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
        secrets.push(hex(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, key, 256)));
      }
      return { secrets };
    },
  };
  // FCM: a fixed registration token, and a way for the test to tap a notice.
  const listeners = {};
  const FirebaseMessaging = {
    requestPermissions: async () => ({ receive: 'granted' }),
    getToken: async () => ({ token: `${'f'.repeat(140)}:${platform}` }),
    addListener: (event, fn) => { listeners[event] = fn; },
  };
  window.njmTapNotice = (data) => listeners.notificationActionPerformed?.({ notification: { data } });
  // Notifications the app schedules on the phone, and the App plugin's link and resume events.
  const local = new Map();
  const LocalNotifications = {
    checkPermissions: async () => ({ display: 'granted' }),
    requestPermissions: async () => ({ display: 'granted' }),
    getPending: async () => ({ notifications: [...local.values()] }),
    cancel: async ({ notifications }) => notifications.forEach((n) => local.delete(n.id)),
    schedule: async ({ notifications }) => notifications.forEach((n) => local.set(n.id, { ...n, schedule: { ...n.schedule, at: new Date(n.schedule.at).toISOString() } })),
    addListener: (event, fn) => { listeners[event] = fn; },
  };
  window.njmScheduled = () => [...local.values()];
  window.njmTapReminder = (extra) => listeners.localNotificationActionPerformed?.({ notification: { extra } });
  const App = { addListener: (event, fn) => { listeners[event] = fn; } };
  window.njmOpenUrl = (url) => listeners.appUrlOpen?.({ url });
  window.njmResume = () => listeners.resume?.();
  // An anchor's nearby links (NFC and Bluetooth), and what this phone reads by Bluetooth.
  window.njmServed = null;
  window.njmNearbyLink = null;
  const NjmNearby = {
    status: async () => ({ serve: true, nfc: platform === 'android', read: true }),
    serve: async (links) => { window.njmServed = links; },
    stop: async () => { window.njmServed = null; },
    read: async () => {
      if (!window.njmNearbyLink) throw new Error('No anchor found nearby');
      return { link: window.njmNearbyLink };
    },
  };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => platform, Plugins: { NjmKeys, FirebaseMessaging, LocalNotifications, App, NjmNearby } };
}

/**
 * Signs in a context as an account; a new account also chooses a name and makes a leaf key. Accounts
 * belong to the test that names them, so two tests can use the same short name. `prepare` may change
 * the context before the app loads.
 */
export async function person(browser, account, name, options = {}, { existing = false, native, prepare, requestedBy } = {}) {
  const context = await browser.newContext(options);
  await prepare?.(context);
  if (native) await context.addInitScript(fakeNativeShell, native);
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${name}] ${error.message}`));
  await page.exposeFunction('njmDevEnroll', async (acct, jwk) => {
    const response = await fetch(`${DBA}/test/enroll`, { method: 'POST', body: JSON.stringify({ account: acct, jwk, requestedBy }) });
    return (await response.json()).credential;
  });
  await page.goto('/app/');
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, defaultBackupEligibility: true, defaultBackupState: true },
  });
  await page.getByLabel('Test account').fill(accountOf(account));
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Signed in: the next screen asks for a name, or greets. If neither comes, say what the app said.
  const next = page.getByLabel('Name', { exact: true }).or(page.getByRole('heading', { name: `Hello, ${name}` }));
  await next.first().waitFor({ timeout: 30000 }).catch(async () => {
    throw new Error(`[${name}] sign-in did not finish; the app says: "${await page.locator('#notice').textContent().catch(() => '')}"`);
  });
  if (!existing) {
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create key' }).click();
  }
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
  return { context, page };
}

/** The owner creates a secret (of a kind, if given) and invites the others with links she gives them herself. */
export async function createAndInvite(me, label, others, { kind } = {}) {
  await me.page.getByRole('link', { name: 'New secret' }).click();
  await me.page.getByLabel('What is it?').fill(label);
  if (kind) await me.page.getByLabel('Kind').selectOption({ label: kind });
  await me.page.getByRole('button', { name: 'Create' }).click();
  for (const [id, who, name] of others) {
    await me.page.getByLabel('Short id', { exact: true }).fill(id);
    await me.page.getByLabel('Name', { exact: true }).fill(name);
    await me.page.getByRole('button', { name: 'Create invitation' }).click();
    const link = await me.page.getByLabel(`Invitation link for ${id}`).inputValue();
    await who.page.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await who.page.getByRole('button', { name: 'Accept' }).click();
    await expect(who.page.getByText('The owner is still choosing who must approve.')).toBeVisible();
  }
  await refresh(me.page);
}
