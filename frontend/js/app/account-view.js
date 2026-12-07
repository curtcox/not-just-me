/**
 * Deleting your account (STATUS M2): from the home screen, on the web and in the apps. The vault
 * refuses while any secret you are in still needs you, so nobody loses a secret this way, and asks
 * again before giving up a balance.
 */
import { h } from './dom.js';
import { api, ApiError, getDevice } from './session.js';
import { dollars } from './balance-view.js';

/**
 * @param {(label: string, fn: () => Promise<unknown>) => Promise<unknown>} act
 * @param {() => void} done
 */
export function deleteAccountSection(act, done) {
  const out = h('div#delete-result');
  const remove = async () => {
    if (!confirm('Delete your Not Just Me account? Your name, keys, PINs and notice settings are erased. This cannot be undone.')) return;
    out.replaceChildren();
    let body;
    for (;;) {
      try {
        await api('DELETE', '/me', body ? { body } : {});
        break;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.code === 'still_involved') {
          out.replaceChildren(h('p.warn', null, 'First leave or destroy each secret you are in, so nobody loses it:'),
            h('ul', null, error.details.secrets.map((s) => h('li', null, h('a', { href: `#/s/${s.id}` }, s.label)))));
          return;
        }
        if (error.code === 'balance_remaining' && !body && confirm(`Your balance of ${dollars(error.details.balance)} will be lost. Delete anyway?`)) {
          body = { forfeit_balance: true };
          continue;
        }
        throw error;
      }
    }
    await (await getDevice()).signOut();
    done();
  };
  return h('details#delete-account', null,
    h('summary', null, 'Delete your account'),
    h('p.small', null, 'This erases what Not Just Me holds about you. Your devicebasedauth.org account is separate. Records of secrets you took part in stay with them until they are deleted, two years after each is destroyed.'),
    h('button.danger', { onclick: () => act('Deleting your account', remove) }, 'Delete my account'),
    out);
}
