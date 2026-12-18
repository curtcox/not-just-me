/**
 * Notices on this device by Web Push (task V3): a service worker shows them, and the vault sends
 * them encrypted to this browser. In the native apps, by FCM instead (task M1, spec/native.md §3).
 * Anyone may also get them by email, at an address they confirm with a code.
 */
import { h } from './dom.js';
import { api, vaultOrigin } from './session.js';
import { nativePlatform, nativePushToken } from './native.js';

const unb64u = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function turnOn() {
  const registration = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' });
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notices are blocked in this browser’s settings');
  const response = await fetch(`${vaultOrigin()}/api/v1/push/key`);
  if (!response.ok) throw new Error('Notices are not available here yet');
  const { public_key } = await response.json();
  const subscription = (await registration.pushManager.getSubscription()) || (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(public_key) }));
  await api('POST', '/me/push', { body: { subscription: subscription.toJSON() } });
}

/** Notices by email: add an address, type back its code, or remove it. */
function emailBlock(me, act, done) {
  if (!me.email_available) return null;
  if (me.email_pending) {
    const code = h('input#email-code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
    return h('form#email-confirm', { onsubmit: async (e) => {
      e.preventDefault();
      await act('Checking the code', () => api('POST', '/me/email/confirm', { body: { code: code.value } }));
      done();
    } },
    h('label', { for: 'email-code' }, `Type the code we emailed to ${me.email_pending}`), code,
    h('button.primary', { type: 'submit' }, 'Confirm'));
  }
  if (me.email?.confirmed) {
    return h('p', null, `Notices also go by email to ${me.email.address}. `,
      h('button', { onclick: async () => { await act('Stopping email', () => api('DELETE', '/me/email')); done(); } }, 'Stop email'));
  }
  const address = h('input#email-address', { type: 'email', autocomplete: 'email', required: true });
  return h('form#email-add', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Sending a code', () => api('POST', '/me/email', { body: { address: address.value } }));
    done();
  } },
  h('label', { for: 'email-address' }, 'Get notices by email too (each costs the secret’s owner a little more than a push notice)'), address,
  h('button', { type: 'submit' }, 'Send me a code'));
}

/**
 * The home screen's notices section.
 * @param {any} me the profile
 * @param {(label: string, fn: () => Promise<unknown>) => Promise<unknown>} act
 * @param {() => void} done
 */
export function noticesSection(me, act, done) {
  const count = (me.subscriptions || []).length;
  if (nativePlatform()) {
    return [
      h('h2', null, 'Notices'),
      h('p', null, count ? `${count} device${count === 1 ? ' gets' : 's get'} notices about requests.` : 'No device gets notices yet. Without them, you will not know when someone needs your approval.'),
      h('button', { onclick: async () => { await act('Turning on notices', async () => api('POST', '/me/push', { body: { native: await nativePushToken() } })); done(); } }, 'Turn on notices on this phone'),
      emailBlock(me, act, done),
    ];
  }
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return [
    h('h2', null, 'Notices'),
    h('p', null, count ? `${count} browser${count === 1 ? ' gets' : 's get'} notices about requests.` : 'No browser gets notices yet. Without them, you will not know when someone needs your approval.'),
    supported
      ? h('button', { onclick: async () => { await act('Turning on notices', turnOn); done(); } }, Notification.permission === 'granted' && count ? 'Register this browser again' : 'Turn on notices on this device')
      : h('p.small', null, 'This browser cannot receive notices. On iPhone and iPad, add the app to the home screen first, or get them by email.'),
    emailBlock(me, act, done),
  ];
}
