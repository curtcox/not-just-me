/**
 * A person's own data, exported without an operator (^ledger-export, PRINCIPLES §3.1.1; format in
 * docs/export.md). It is put together from the views the person can already read, so it can show
 * nothing more: not another custodian's pieces, and not a duress hold they were not told of.
 * Merged into VAULT_HANDLERS (src/vault/service.js).
 */
import { check } from './errors.js';
import { LEDGER_PAGE } from './billing.js';
import { ownProfile } from './person.js';

export const EXPORT_FORMAT = 'notjustme-export/1';

/** Everything `account` can see of one secret, or a marker when they are no longer in it. */
async function exportSecret(deps, account, id) {
  const record = deps.secret(id);
  let secret;
  try {
    secret = await record.view(account);
  } catch (error) {
    if (error.status === 404) return { id, left: true };
    throw error;
  }
  const requests = [];
  for (const { digest } of await record.listRequests(account)) requests.push(await record.requestView(account, digest));
  const documents = (await record.documents(account)).map((d) => ({ ...d, content: `/api/v1/secrets/${id}/documents/${d.id}` }));
  return { id, secret, requests, documents, audit: await record.audit(account) };
}

export const EXPORT_HANDLERS = {
  // The index: the account itself, its secrets' ids, and the ledger's first page.
  'me-export': async ({ auth, deps }) => {
    const person = deps.person(auth.account);
    const { secrets, ...profile } = ownProfile(await person.profile(auth.account));
    return {
      format: EXPORT_FORMAT, exported_at: new Date().toISOString(),
      account: { ...profile, pins_set: await person.pinsSet() },
      secrets,
      billing: { currency: 'usd', unit: 'micro-dollars', ...(await person.ledger(auth.account, { limit: LEDGER_PAGE })) },
    };
  },
  // One secret at a time, so that an export's size never depends on how many there are.
  'me-export-secret': async ({ auth, params, deps }) => {
    check(/^sec_[0-9a-f]{20}$/.test(params.id || ''), 404, 'not_found', 'No such secret');
    return exportSecret(deps, auth.account, params.id);
  },
};
