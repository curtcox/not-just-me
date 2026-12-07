/**
 * Notices on this device by Web Push (STATUS V3): a service worker shows them, and the vault sends
 * them encrypted to this browser. In the native apps, by FCM instead (STATUS M1, spec/native.md §3).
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
    ];
  }
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return [
    h('h2', null, 'Notices'),
    h('p', null, count ? `${count} browser${count === 1 ? ' gets' : 's get'} notices about requests.` : 'No browser gets notices yet. Without them, you will not know when someone needs your approval.'),
    supported
      ? h('button', { onclick: async () => { await act('Turning on notices', turnOn); done(); } }, Notification.permission === 'granted' && count ? 'Register this browser again' : 'Turn on notices on this device')
      : h('p.small', null, 'This browser cannot receive notices. On iPhone and iPad, add the app to the home screen first.'),
  ];
}
