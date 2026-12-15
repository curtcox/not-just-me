/**
 * Downloading your data (^ledger-export), and deleting your account (task M2): from the home screen, on the web and in the apps. The vault
 * refuses while any secret you are in still needs you, so nobody loses a secret this way, and asks
 * again before giving up a balance.
 */
import { h } from './dom.js';
import { api, ApiError, getDevice } from './session.js';
import { dollars } from './balance-view.js';

/**
 * Everything the vault holds about the person, as one object (docs/export.md): the index, the rest
 * of the ledger's pages, and each secret.
 * @param {(method: string, path: string) => Promise<any>} [call]
 */
export async function gatherExport(call = api) {
  const all = await call('GET', '/me/export');
  while (all.billing.next_after !== null) {
    const page = await call('GET', `/me/billing/ledger?after=${all.billing.next_after}`);
    all.billing.entries.push(...page.entries);
    all.billing.next_after = page.next_after;
  }
  delete all.billing.next_after;
  const secrets = [];
  for (const id of all.secrets) secrets.push(await call('GET', `/me/export/secrets/${id}`));
  return { ...all, secrets };
}

/** @param {(label: string, fn: () => Promise<any>) => Promise<any>} act */
export function exportSection(act) {
  const out = h('div#export-result');
  return h('details#export-account', null,
    h('summary', null, 'Download your data'),
    h('p.small', null, 'One JSON file with everything Not Just Me holds about you: your name and keys, every charge and payment, and each secret you are in, with its requests and history. Secrets stay locked in it.'),
    h('button', { onclick: async () => {
      const data = await act('Gathering your data', () => gatherExport());
      out.replaceChildren(h('a.button#export-download', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'notjustme-export.json' }, 'Save notjustme-export.json'));
    } }, 'Gather my data'),
    out);
}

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
