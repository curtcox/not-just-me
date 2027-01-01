/**
 * The signed-in session: this deployment's config, a DBA device (the real browser SDK, or a test
 * device in local development only), and API calls signed with it. Statements are DBA device
 * statements (dba-statement+jwt) sent as the DBA-Statement header (spec/statements.md §2).
 */
import { SECOND_MS } from '/lib/packages/core/durations.js';
import { sha256 } from '@noble/hashes/sha2.js';

const SDK_VERSION = '1.8.0';
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const payloadOf = (jwt) => JSON.parse(atob(jwt.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));

/**
 * Where the vault is. The web app is served by the vault, so it is this page's origin. The native
 * apps bundle the same files and pin the origin with a <meta name="njm-origin"> tag that
 * mobile/bundle.mjs writes (spec/native.md §1), so the bundle never talks to anyone else.
 */
export function vaultOrigin() {
  return document.querySelector('meta[name="njm-origin"]')?.content || location.origin;
}

let config = null;
/** @returns {Promise<{environment: string, dba_issuer: string, audience: string, namespace: string, vault: {key_id: string, public_key: string}}>} */
export async function getConfig() {
  config ||= await (await fetch(`${vaultOrigin()}/api/v1/config`)).json();
  return config;
}

/** The DBA browser SDK as a device. */
async function sdkDevice(cfg) {
  const { DBA } = await import(`${cfg.dba_issuer}/sdk/v${SDK_VERSION}/dba.js`);
  const dba = new DBA({ origin: cfg.dba_issuer });
  const actions = ['request', 'approve', 'manage'].map((a) => `${cfg.namespace}:${a}`);
  const device = {
    kind: 'dba',
    get id() { return dba.credential ? payloadOf(dba.credential).sub : null; },
    get account() { return dba.credential ? payloadOf(dba.credential).acct : null; },
    ready: () => dba.ready(),
    signIn: () => dba.enroll({ aud: [cfg.audience], grants: [{ actions }] }),
    signOut: () => dba.forget(),
    /** Gated actions (approve, manage) may need an online DBA decision first; the SDK waits for it. */
    fetch: (url, init) => dba.fetchWithGates(url, init),
    /** A device statement over `payload` (the SDK sets its iat). Resolves with { jws, payload }. */
    async sign(payload) {
      const jws = await dba.signStatement({ aud: payload.aud, payload });
      return { jws, payload: payloadOf(jws) };
    },
  };
  return device;
}

/**
 * A test device for local development (ENVIRONMENT=local only): a non-extractable P-256 key in this
 * tab, and a credential from the test harness's fake DBA issuer (window.njmDevEnroll).
 */
async function devDevice() {
  // The key cannot outlive the tab, so neither does the test session.
  let state = null;
  let key = null;
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const jws = async (header, payload) => {
    const input = `${enc({ ...header, alg: 'ES256' })}.${enc(payload)}`;
    return `${input}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, new TextEncoder().encode(input)))}`;
  };
  const device = {
    kind: 'dev',
    get id() { return state && payloadOf(state.credential).sub; },
    get account() { return state && payloadOf(state.credential).acct; },
    ready: async () => !!(state && key),
    async signIn(account) {
      if (typeof window.njmDevEnroll !== 'function') throw new Error('Test sign-in needs the local test harness');
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
      const credential = await window.njmDevEnroll(account, { kty, crv, x, y });
      key = { privateKey: pair.privateKey, jwk: { kty, crv, x, y } };
      state = { credential };
    },
    signOut: async () => {
      state = null;
      key = null;
    },
    async fetch(url, init = {}) {
      const target = new URL(url, location.href);
      const payload = { jti: b64u(crypto.getRandomValues(new Uint8Array(16))), htm: (init.method || 'GET').toUpperCase(), htu: `${target.origin}${target.pathname}`, iat: Math.floor(Date.now() / SECOND_MS), ath: b64u(sha256(new TextEncoder().encode(state.credential))) };
      const headers = new Headers(init.headers);
      headers.set('Authorization', `DBA ${state.credential}`);
      headers.set('DPoP', await jws({ typ: 'dpop+jwt', jwk: key.jwk }, payload));
      return fetch(target, { ...init, headers });
    },
    /** A device statement over `payload`, as the SDK's signStatement makes one (DBA spec/credential.md §10). */
    async sign(payload) {
      return { jws: await jws({ typ: 'dba-statement+jwt', cid: payloadOf(state.credential).cid, jwk: key.jwk }, payload), payload };
    },
  };
  return device;
}

let device = null;
/** The device for this deployment. */
export async function getDevice() {
  if (device) return device;
  const cfg = await getConfig();
  device = cfg.environment === 'local' ? await devDevice() : await sdkDevice(cfg);
  return device;
}

/** An error from the vault API, with its code. */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `HTTP ${status}`);
    this.status = status;
    this.code = body?.code;
    this.details = body?.details;
  }
}

/**
 * A signed call to the vault API.
 * @param {string} method
 * @param {string} path
 * @param {{body?: any, statement?: string, headers?: Record<string, string>}} [options] statement: a device statement JWS
 */
export async function api(method, path, { body, statement, headers = {} } = {}) {
  const d = await getDevice();
  const sent = { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(statement ? { 'DBA-Statement': statement } : {}), ...headers };
  const init = { method, headers: sent, body: body === undefined ? undefined : JSON.stringify(body) };
  const response = await d.fetch(`${vaultOrigin()}/api/v1${path}`, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, data);
  return data;
}

/**
 * Signs and sends a statement about a request.
 * @param {string} secret
 * @param {string} digest
 * @param {Record<string, any>} fields typ and its members
 * @param {{pin?: string}} [options] the approval PIN, once the person has set PINs (task PL3)
 */
export async function sendStatement(secret, digest, fields, options) {
  return sendSigned(secret, digest, await signStatement(digest, fields), options);
}

/** Signs a statement about a request without sending it. */
export async function signStatement(digest, fields) {
  const cfg = await getConfig();
  const d = await getDevice();
  return d.sign({ aud: cfg.audience, request: digest, iat: Math.floor(Date.now() / SECOND_MS), jti: b64u(crypto.getRandomValues(new Uint8Array(16))), device: d.id, ...fields });
}

/** Sends a signed statement about a request. */
export function sendSigned(secret, digest, signed, { pin } = {}) {
  return api('POST', `/secrets/${secret}/requests/${digest}/statements`, { body: signed.payload, statement: signed.jws, headers: pin ? { 'x-njm-pin': pin } : {} });
}

/**
 * Deals a version of a secret and signs its version document (spec/witness.md §1) on the same call,
 * so a time witness holds the procedure this device chose, not one the vault reports.
 * @param {string} path the API path: the secret's versions, or a request's rekey
 * @param {{secret: string, version: number, procedure: any, value: Uint8Array, person: string, fingerprintKey?: Uint8Array, placeSeals?: Record<string, string>}} input
 *   fingerprintKey: the key recovered with the value, which a re-key or change keeps (spec/keys.md §6);
 *   placeSeals: a new weak place sealed to the custodians (spec/procedure.md §3.1)
 */
export async function commitVersion(path, { secret, version, procedure, value, person, fingerprintKey, placeSeals }) {
  const { deal } = await import('/lib/packages/core/vault-crypto.js');
  const keys = await api('GET', `/secrets/${secret}/keys`);
  const dealt = deal({ secret, version, procedure, value, keys, ...(fingerprintKey ? { fingerprintKey } : {}) });
  const signed = await signVersion({ secret, version, procedure, fingerprint: dealt.fingerprint, person, custodians: keys.custodians });
  return api('POST', path, { body: { procedure, ...dealt, statement: signed.payload, ...(placeSeals ? { place_seals: placeSeals } : {}) }, statement: signed.jws });
}

/**
 * Signs a version document on this device (spec/witness.md §1): what a time witness holds.
 * @param {{secret: string, version: number, procedure: any, fingerprint?: string, gate?: string, person: string, custodians?: Record<string, string>}} input
 *   custodians: person id -> account, read from the secret's keys when not given
 * @returns {Promise<{payload: any, jws: string}>}
 */
export async function signVersion({ secret, version, procedure, fingerprint, gate, person, custodians }) {
  const { digestOf, versionDocument } = await import('/lib/packages/core/witness-protocol.js');
  const cfg = await getConfig();
  const d = await getDevice();
  const named = custodians ? { custodians } : await api('GET', `/secrets/${secret}/keys`);
  const doc = versionDocument({ secret, version, procedure, custodians: named.custodians, agents: named.agents, fingerprint, gate });
  return d.sign({ typ: 'notjustme-version/1', aud: cfg.audience, request: digestOf(doc), iat: Math.floor(Date.now() / SECOND_MS), jti: b64u(crypto.getRandomValues(new Uint8Array(16))), device: d.id, person });
}
