/**
 * The vault API's handlers (phase 2). Each one receives the authorized caller and calls the records
 * in the person's and the secret's Durable Objects through `deps`, which tests replace with records
 * over memory storage. Routes and their access levels are declared in src/router.js.
 */
import { checkAttestation } from './attestation.js';
import { dbaSettings, signsStatement } from '../auth.js';
import { check } from './errors.js';
import { notify } from './notices.js';
import { cleanSubscription, vapidKeys } from './push.js';
import { BILLING_HANDLERS } from './billing-service.js';
import { EXPORT_HANDLERS } from './export.js';
import { EMAIL_HANDLERS } from './email-service.js';
import { emailConfigured } from './email.js';
import { ownProfile } from './person.js';
import { USAGE_HANDLERS } from './usage.js';
import { cleanNativeToken } from './native-push.js';
import { charged, documentPrice, documentUnits, ensureUse, payForUse, PRICES, yearAfter } from './billing.js';
import { DOC_ID } from './in-place.js';

const SECRET_ID = /^sec_[0-9a-f]{20}$/;
/** A person's enabled keys, as dealers see them. */
const publicKeys = (keys) => keys.filter((k) => !k.disabled_at).map(({ key_id, label, public_key, backup_eligible, backup_state, hardware, attested, created_at }) => ({ key_id, label, public_key, backup_eligible, backup_state, ...(hardware ? { hardware, attested: attested || false } : {}), created_at }));

/**
 * @typedef {object} Deps
 * @property {(id: string) => any} secret the secret's record (RPC stub or SecretRecord)
 * @property {(account: string) => any} person the person's record
 * @property {{key_id: string, public_key: string}} vault the vault's public key
 * @property {ReturnType<typeof import('./witness-client.js').witnessClient>} witness the time witnesses
 * @property {any} [documents] the R2 bucket for documents' ciphertext (env.DOCUMENTS)
 * @property {() => import('./usage.js').UsageRecord} [usage] the monthly usage totals
 * @property {() => import('./reminders.js').ReminderRecord} [reminders] the check-in reminder registry (W3)
 */

/** Each joined custodian's registered public keys, by person id. */
async function peopleKeys(deps, accounts) {
  const out = {};
  for (const [person, account] of Object.entries(accounts)) out[person] = publicKeys((await deps.person(account).profile(account)).keys);
  return out;
}

/**
 * Whether an account may create secrets (D5, task FL1). With SIGNUP=invite, the family launch is
 * invite-only: the accounts in FOUNDERS (comma-separated DBA account ids), and anyone who has
 * accepted an invitation, may create secrets. Anyone may accept an invitation. SIGNUP=closed stops
 * all new secrets during an incident (docs/ops/runbooks.md §5); existing ones keep working.
 * SIGNUP=open lets anyone create secrets (task PL7), but only while BILLING=on: an open service
 * that charges nothing would let strangers spend the owner's money, so without billing it stays
 * invite-only.
 * @param {Record<string, any>} env
 * @param {string} account
 * @param {{secrets: string[]}} profile
 */
export function mayCreate(env, account, profile) {
  if (env.SIGNUP === 'closed') return false;
  const invite = env.SIGNUP === 'invite' || (env.SIGNUP === 'open' && env.BILLING !== 'on');
  if (!invite) return true;
  const founders = String(env.FOUNDERS || '').split(',').map((a) => a.trim()).filter(Boolean);
  return founders.includes(account) || profile.secrets.length > 0;
}

/** Where a document's ciphertext lives in the R2 bucket. */
const documentKey = (secret, doc) => `docs/${secret}/${doc}`;
const documents = (deps) => {
  check(deps.documents, 'not_configured', 'Document storage is not configured');
  return deps.documents;
};

const secretId = (params) => {
  check(SECRET_ID.test(params.id || ''), 'not_found', 'No such secret');
  return params.id;
};

/** The call's device statement, for a version statement sent with a dealing (it must sign the statement). */
async function signedVersion(auth, body, env) {
  if (!body?.statement) return undefined;
  check(await signsStatement(auth, body.statement, auth.statement, dbaSettings(env).audience), 'statement_not_signed', 'The DBA-Statement header must sign the version statement (spec/witness.md §1)');
  return { device: auth.device, credential: auth.credential, statement: auth.statement };
}

/**
 * `defer` runs work after the response (ctx.waitUntil in the Worker).
 * @type {Record<string, (ctx: {auth: any, body: any, params: Record<string, string>, query: URLSearchParams, headers: Headers, deps: Deps, env: Record<string, any>, defer: (p: Promise<unknown>) => void}) => Promise<any>>}
 */
export const VAULT_HANDLERS = {
  // What a client needs before it signs in: DBA's address and this deployment's audience (for
  // statements' `aud`), and the vault's public key (for dealing).
  config: async ({ deps, env }) => {
    const { issuer, audience, namespace } = dbaSettings(env);
    return { environment: env.ENVIRONMENT || 'production', dba_issuer: issuer, audience, namespace, vault: { key_id: deps.vault.key_id, public_key: deps.vault.public_key }, witnesses: deps.witness.list(), ...(env.PLACE_SENSORS === 'on' ? { place_sensors: true } : {}) };
  },

  'me-get': async ({ auth, deps, env }) => {
    const person = deps.person(auth.account);
    const profile = await person.profile(auth.account);
    return { ...ownProfile(profile), device: auth.device, may_create: mayCreate(env, auth.account, profile), pins_set: await person.pinsSet(), email_available: emailConfigured(env) };
  },
  'me-pins': async ({ auth, body, deps }) => deps.person(auth.account).setPins(auth.account, body || {}, Date.now()),
  'secret-duress': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).setDuressAlert(auth.account, body?.alert),
  // Deleting an account (task M2, store rules) never strands a secret: it waits until the person
  // has left every secret that is not destroyed. Their money is in tally and stays theirs.
  'me-delete': async ({ auth, deps }) => {
    const person = deps.person(auth.account);
    const involved = [];
    for (const id of (await person.profile(auth.account)).secrets) {
      let view = null;
      try {
        view = await deps.secret(id).view(auth.account);
      } catch (error) {
        if (error.status !== 404) throw error; // removed from it: no longer involved
      }
      if (view && view.status !== 'destroyed') involved.push({ id, label: view.label });
    }
    check(!involved.length, 'still_involved', 'Leave or destroy each of your secrets first, so nobody loses them', { secrets: involved });
    return person.erase();
  },
  'me-put': async ({ auth, body, deps }) => deps.person(auth.account).setName(auth.account, body?.name),
  'push-key': async ({ env }) => {
    const keys = await vapidKeys(env);
    check(keys, 'not_configured', 'Notices by Web Push are not configured');
    return { public_key: keys.publicKey };
  },
  // A browser registers its Web Push subscription; a native app its FCM token (task M1).
  'me-push-add': async ({ auth, body, deps, env }) => deps.person(auth.account).addSubscription(auth.account, body?.native ? cleanNativeToken(body.native) : cleanSubscription(body?.subscription, env), auth.device),
  'me-push-remove': async ({ auth, params, deps }) => deps.person(auth.account).removeSubscription(auth.account, params.sid),
  // A new key is announced on every secret its owner belongs to (R6.5); a disabled one stops at once (R6.7).
  'me-keys': async ({ auth, body, deps, env }) => {
    const person = deps.person(auth.account);
    const b = body || {};
    // A hardware key's claim is checked against its attestation, if it brings one (spec/native.md §2).
    const checked = b.hardware && b.attestation ? await checkAttestation(b.attestation, { account: auth.account, credential_id: b.credential_id, public_key: String(b.public_key).toLowerCase() }, env, Date.now()) : null;
    const key = await person.addKey(auth.account, auth.device, { ...b, checked }, Date.now());
    for (const id of (await person.profile(auth.account)).secrets) await deps.secret(id).keyAdded(auth.account, key);
    return key;
  },
  'me-key-disable': async ({ auth, params, deps }) => {
    const person = deps.person(auth.account);
    const key = await person.disableKey(auth.account, params.key, Date.now());
    for (const id of (await person.profile(auth.account)).secrets) await deps.secret(id).keyDisabled(auth.account, key.key_id);
    return key;
  },

  'secret-create': async ({ auth, body, deps, env }) => {
    const profile = await deps.person(auth.account).profile(auth.account);
    check(profile.name, 'name_required', 'Set your name first');
    check(mayCreate(env, auth.account, profile), 'invite_only', 'Not Just Me is invite-only for now: accept an invitation from someone you know first');
    const id = `sec_${[...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    // Paid in advance (PL1): the first year is charged before the secret exists, and refunded if
    // creating it fails.
    const pays = charged(env, auth.account);
    const now = Date.now();
    if (pays) await deps.person(auth.account).charge(auth.account, { amount: PRICES.secret_year, kind: 'secret_year', ref: id }, now);
    let view;
    try {
      view = await deps.secret(id).create({ id, account: auth.account, person: body?.person, name: profile.name, label: body?.label, type: body?.type });
    } catch (error) {
      if (pays) await deps.person(auth.account).refund(auth.account, { amount: PRICES.secret_year, refunds: 'secret_year', ref: `refund:${id}` }, now);
      throw error;
    }
    if (pays) await deps.secret(id).funded(yearAfter(now));
    await deps.person(auth.account).addSecret(auth.account, id);
    return view;
  },
  'secret-gate': async ({ auth, params, deps }) => deps.secret(secretId(params)).gateSetup(auth.account),
  'secret-get': async ({ auth, params, deps }) => deps.secret(secretId(params)).view(auth.account, { device: auth.device, deviceKey: auth.deviceKey }),
  'secret-invite': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).invite(auth.account, body || {}),
  'invite-accept': async ({ auth, body, deps }) => {
    const id = secretId({ id: body?.secret });
    const person = deps.person(auth.account);
    const agentKey = body?.agent_key_id ? (await person.profile(auth.account)).keys.find((k) => k.key_id === body.agent_key_id) : null;
    const view = await deps.secret(id).accept(auth.account, { code: body?.code, device: auth.device, deviceKey: auth.deviceKey, agentKey });
    if (!view.pending) await person.addSecret(auth.account, id);
    return view;
  },
  'secret-confirm-agent': async ({ auth, params, body, deps }) => {
    const id = secretId(params);
    const record = deps.secret(id);
    const { account } = await record.confirmAgent(auth.account, params.person, body);
    await deps.person(account).addSecret(account, id);
    return record.view(auth.account);
  },
  'secret-keys': async ({ auth, params, deps }) => {
    const record = deps.secret(secretId(params));
    const [accounts, agents] = await Promise.all([record.accounts(auth.account), record.agentDevices(auth.account)]);
    const witnesses = {};
    for (const { id } of deps.witness.list()) witnesses[id] = await deps.witness.keys(id).catch(() => undefined);
    const anchors = await deps.secret(secretId(params)).anchorKeys(auth.account);
    const people = await deps.secret(secretId(params)).receivers(auth.account, await peopleKeys(deps, accounts));
    return { vault: { key_id: deps.vault.key_id, public_key: deps.vault.public_key }, people, custodians: accounts, agents, witnesses, anchors };
  },
  'secret-remove': async ({ auth, params, deps }) => deps.secret(secretId(params)).removeCustodian(auth.account, params.person),
  'secret-consent': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).consentFinalLoss(auth.account, body?.procedure, { device: auth.device, deviceKey: auth.deviceKey }),
  'secret-use-pay': async ({ auth, params, deps, env }) => payForUse(env, deps, secretId(params), auth.account, Date.now()),
  'secret-checkin': async ({ auth, params, deps }) => deps.secret(secretId(params)).checkIn(auth.account),
  'secret-place-seals': async ({ auth, params, body, deps }) => {
    const own = (await deps.person(auth.account).profile(auth.account)).keys.map((k) => k.key_id);
    return deps.secret(secretId(params)).updatePlaceSeals(auth.account, body || {}, own);
  },
  'secret-anchor': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).addAnchor(auth.account, auth.device, body || {}, (await deps.person(auth.account).profile(auth.account)).keys),
  'secret-version': async ({ auth, params, body, deps, env }) => {
    const record = deps.secret(secretId(params));
    return record.commitFirst(auth.account, body || {}, await peopleKeys(deps, await record.accounts(auth.account)), await signedVersion(auth, body, env));
  },
  'secret-generate': async ({ auth, params, body, deps }) => {
    const record = deps.secret(secretId(params));
    return record.startGeneration(auth.account, body?.procedure, await peopleKeys(deps, await record.accounts(auth.account)), body?.place_seals);
  },
  'secret-generate-part': async ({ auth, params, body, deps }) => deps.secret(secretId(params)).addPart(auth.account, body?.part, { device: auth.device, deviceKey: auth.deviceKey }),
  // Documents (spec/inplace.md §5): the record keeps who added what; R2 keeps the ciphertext.
  'document-list': async ({ auth, params, deps }) => ({ documents: await deps.secret(secretId(params)).documents(auth.account) }),
  'document-add': async ({ auth, params, body, deps, env }) => {
    check(typeof body?.content === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(body.content), 'bad_document', 'content is the ciphertext in base64');
    const bytes = Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0));
    check(bytes.length === body.size, 'bad_document', 'size must be the ciphertext length');
    check(DOC_ID.test(body.id || ''), 'bad_document', 'A document id is doc_ and 16 hex digits');
    documents(deps);
    // Whoever adds a document pays for keeping it (PL1), and is refunded if it is refused.
    const price = charged(env, auth.account) ? documentPrice(bytes.length) : 0;
    const units = documentUnits(bytes.length);
    const ref = `doc:${params.id}:${body.id}`;
    const now = Date.now();
    if (price) await deps.person(auth.account).charge(auth.account, { amount: price, units, kind: 'document', ref }, now);
    let doc;
    try {
      doc = await deps.secret(secretId(params)).addDocument(auth.account, { id: body.id, name: body.name, size: body.size, key: body.key }, price ? yearAfter(now) : undefined);
    } catch (error) {
      if (price) await deps.person(auth.account).refund(auth.account, { amount: price, units, refunds: 'document', ref: `refund:${ref}:${crypto.randomUUID()}` }, now);
      throw error;
    }
    await documents(deps).put(documentKey(params.id, doc.id), bytes);
    return doc;
  },
  'document-get': async ({ auth, params, deps }) => {
    const doc = await deps.secret(secretId(params)).document(auth.account, params.doc);
    const object = await documents(deps).get(documentKey(params.id, doc.id));
    check(object, 'no_document', 'The document content is missing');
    const bytes = new Uint8Array(await object.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { ...doc, content: btoa(binary) };
  },
  'secret-audit': async ({ auth, params, query, deps }) => ({ entries: await deps.secret(secretId(params)).audit(auth.account, { after: Number(query.get('after') ?? -1) }) }),

  'request-list': async ({ auth, params, deps }) => ({ requests: await deps.secret(secretId(params)).listRequests(auth.account) }),
  'request-open': async ({ auth, params, body, deps, env, defer }) => {
    // An app with a secret-scoped credential may open drills only. A drill releases no secret.
    check(!auth.scoped || body?.kind === 'drill', 'app_drill_only', 'An app may only ask for a drill');
    // Past what the year covers, the owner's balance pays for more use, or no new request opens (P15).
    check(await ensureUse(env, deps, secretId(params), auth.account, Date.now()), 'use_unpaid', 'This secret was used more than its year covers, and its owner\'s balance does not cover more. Open requests still work. New ones can be made once the owner adds to their balance, or once any custodian pays for more use.');
    const attribution = auth.requestedBy ? { requested_by: auth.requestedBy } : {};
    const view = await deps.secret(secretId(params)).open(auth.account, auth.device, body || {}, attribution);
    defer(notify(env, deps, params.id, view.digest, 'opened'));
    return view;
  },
  'request-get': async ({ auth, params, deps }) => deps.secret(secretId(params)).requestView(auth.account, params.digest, { device: auth.device, deviceKey: auth.deviceKey }),
  'request-statement': async ({ auth, params, body, headers, deps, env, defer }) => {
    check(await signsStatement(auth, body, auth.statement, dbaSettings(env).audience), 'statement_not_signed', 'The DBA-Statement header must sign the statement (spec/statements.md §2)');
    // An approval asks for the person's PIN once they have set one; the duress PIN marks it (PL3).
    const approving = body?.typ === 'notjustme-answer/1' && body.answer === 'approve';
    const pin = approving ? await deps.person(auth.account).checkPin(auth.account, headers?.get('x-njm-pin'), Date.now()) : 'none';
    const view = await deps.secret(secretId(params)).statement(auth.account, { device: auth.device, deviceKey: auth.deviceKey, credential: auth.credential, statement: auth.statement }, params.digest, body, { duress: pin === 'duress' });
    if (pin === 'duress') defer(notify(env, deps, params.id, params.digest, 'duress'));
    // Tell the requester when the request becomes ready, or ends.
    if (view.state === 'ready' && ['notjustme-release/1', 'notjustme-contribution/1'].includes(body.typ)) defer(notify(env, deps, params.id, params.digest, 'ready'));
    if (['denied', 'vetoed'].includes(view.state)) defer(notify(env, deps, params.id, params.digest, 'closed'));
    return view;
  },
  'request-cancel': async ({ auth, params, deps }) => deps.secret(secretId(params)).cancel(auth.account, params.digest),
  'request-release': async ({ auth, params, deps, env, defer }) => {
    const released = await deps.secret(secretId(params)).release(auth.account, params.digest);
    // Every other custodian hears that the secret was used (R10.2).
    defer(notify(env, deps, params.id, params.digest, 'released'));
    return released;
  },
  'request-reshare': async ({ auth, params, body, deps, env }) => {
    const record = deps.secret(secretId(params));
    return record.reshare(auth.account, params.digest, await peopleKeys(deps, await record.accounts(auth.account)), body || {}, await signedVersion(auth, body, env));
  },
  'request-rotate': async ({ auth, params, body, deps, env }) => {
    const record = deps.secret(secretId(params));
    return record.rotate(auth.account, params.digest, body || {}, await peopleKeys(deps, await record.accounts(auth.account)), await signedVersion(auth, body, env));
  },
  'request-destroy': async ({ auth, params, deps }) => {
    const record = deps.secret(secretId(params));
    const view = await record.destroy(auth.account, params.digest);
    // Destruction deletes documents' contents too (R1.7).
    const listed = deps.documents ? (await deps.documents.list({ prefix: documentKey(params.id, '') })).objects : [];
    for (const object of listed) await deps.documents.delete(object.key);
    return view;
  },
  'request-rekey': async ({ auth, params, body, deps, env }) => {
    const record = deps.secret(secretId(params));
    return record.rekey(auth.account, params.digest, body || {}, await peopleKeys(deps, await record.accounts(auth.account)), await signedVersion(auth, body, env));
  },
  ...BILLING_HANDLERS,
  ...EXPORT_HANDLERS,
  ...EMAIL_HANDLERS,
  ...USAGE_HANDLERS,
};
