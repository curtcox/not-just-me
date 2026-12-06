/**
 * The vault API's handlers (phase 2). Each one receives the authorized caller and calls the records
 * in the person's and the secret's Durable Objects through `deps`, which tests replace with records
 * over memory storage. Routes and their access levels are declared in src/router.js.
 */
import { dbaSettings, signsStatement } from '../auth.js';
import { check } from './errors.js';

const SECRET_ID = /^sec_[0-9a-f]{20}$/;
const publicKeys = (keys) => keys.map(({ key_id, label, public_key, backup_eligible, backup_state }) => ({ key_id, label, public_key, backup_eligible, backup_state }));

/**
 * @typedef {object} Deps
 * @property {(id: string) => any} secret the secret's record (RPC stub or SecretRecord)
 * @property {(account: string) => any} person the person's record
 * @property {{key_id: string, public_key: string}} vault the vault's public key
 */

/** Each joined custodian's registered public keys, by person id. */
async function peopleKeys(deps, accounts) {
  const out = {};
  for (const [person, account] of Object.entries(accounts)) out[person] = publicKeys((await deps.person(account).profile(account)).keys);
  return out;
}

const secretId = (params) => {
  check(SECRET_ID.test(params.id || ''), 404, 'not_found', 'No such secret');
  return params.id;
};

/** @type {Record<string, (ctx: {auth: any, body: any, params: Record<string, string>, query: URLSearchParams, deps: Deps, env: Record<string, any>}) => Promise<any>>} */
export const VAULT_HANDLERS = {
  // What a client needs before it signs in: DBA's address and this deployment's audience (for
  // statements' `aud`), and the vault's public key (for dealing).
  config: async ({ deps, env }) => {
    const { issuer, audience, namespace } = dbaSettings(env);
    return { environment: env.ENVIRONMENT || 'production', dba_issuer: issuer, audience, namespace, vault: { key_id: deps.vault.key_id, public_key: deps.vault.public_key } };
  },

  'me-get': async ({ auth, deps }) => ({ ...(await deps.person(auth.account).profile(auth.account)), device: auth.device }),
  'me-put': async ({ auth, body, deps }) => deps.person(auth.account).setName(auth.account, body?.name),
  'me-keys': async ({ auth, body, deps }) => deps.person(auth.account).addKey(auth.account, auth.device, body || {}, Date.now()),

  'secret-create': async ({ auth, body, deps }) => {
    const profile = await deps.person(auth.account).profile(auth.account);
    check(profile.name, 409, 'name_required', 'Set your name first');
    const id = `sec_${[...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    const view = await deps.secret(id).create({ id, account: auth.account, person: body?.person, name: profile.name, label: body?.label });
    await deps.person(auth.account).addSecret(auth.account, id);
    return view;
  },
  'secret-get': async ({ auth, params, deps }) => deps.secret(secretId(params)).view(auth.account),
  'secret-invite': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).invite(auth.account, body || {}),
  'invite-accept': async ({ auth, body, deps }) => {
    const id = secretId({ id: body?.secret });
    const view = await deps.secret(id).accept(auth.account, { code: body?.code });
    await deps.person(auth.account).addSecret(auth.account, id);
    return view;
  },
  'secret-keys': async ({ auth, params, deps }) => {
    const accounts = await deps.secret(secretId(params)).accounts(auth.account);
    return { vault: { key_id: deps.vault.key_id, public_key: deps.vault.public_key }, people: await peopleKeys(deps, accounts) };
  },
  'secret-version': async ({ auth, params, body, deps }) => {
    const record = deps.secret(secretId(params));
    return record.commitFirst(auth.account, body || {}, await peopleKeys(deps, await record.accounts(auth.account)));
  },
  'secret-audit': async ({ auth, params, query, deps }) => ({ entries: await deps.secret(secretId(params)).audit(auth.account, { after: Number(query.get('after') ?? -1) }) }),

  'request-list': async ({ auth, params, deps }) => ({ requests: await deps.secret(secretId(params)).listRequests(auth.account) }),
  'request-open': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).open(auth.account, auth.device, body || {}),
  'request-get': async ({ auth, params, deps }) => deps.secret(secretId(params)).requestView(auth.account, params.digest),
  'request-statement': async ({ auth, params, body, deps }) => {
    check(signsStatement(auth, body), 401, 'statement_not_signed', "The DPoP proof's nonce must be the statement's digest (spec/statements.md §2)");
    return deps.secret(secretId(params)).statement(auth.account, { device: auth.device, credential: auth.credential, proof: auth.proof }, params.digest, body);
  },
  'request-cancel': async ({ auth, params, deps }) => deps.secret(secretId(params)).cancel(auth.account, params.digest),
  'request-release': async ({ auth, params, deps }) => deps.secret(secretId(params)).release(auth.account, params.digest),
  'request-rekey': async ({ auth, params, body, deps }) => {
    const record = deps.secret(secretId(params));
    return record.rekey(auth.account, params.digest, body || {}, await peopleKeys(deps, await record.accounts(auth.account)));
  },
};
