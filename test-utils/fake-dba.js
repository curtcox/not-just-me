/**
 * A fake devicebasedauth.org issuer for tests: it signs real device credentials and status lists
 * with the vendored DBA library, and its `fetch` serves the JWKS and status list that a verifier
 * reads. Devices make real DPoP proofs, so tests exercise the same checks as production.
 */
import { DAY_SECONDS } from '../packages/core/src/durations.js';
import { createProof, createStatement, exportPublicJwk, generateKeyPair, issuerSigner, jwkThumbprint, jwksFor, setBit, signCredential, signJws, signStatusList } from '../vendor/dba-verify/src/index.js';

export const ISSUER = 'https://dba.test';

/**
 * @param {{issuer?: string, audience?: string, namespace?: string, now?: () => number}} [options] now in seconds
 */
export async function fakeDba({ issuer = ISSUER, audience = 'notjustme.us', namespace = 'notjustme', now = () => Math.floor(Date.now() / 1000) } = {}) {
  const LIST = `${issuer}/status/v1/lists/0`;
  const pair = await generateKeyPair(true);
  const key = { kid: 'fake-1', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
  const signer = await issuerSigner(key);
  const revoked = new Uint8Array(64);
  let next = 0;

  return {
    issuer,
    gateEvent: (payload) => signJws({ typ: 'dba-gate+jwt', kid: key.kid }, { iss: issuer, ...payload }, signer.key),
    /** Serves the issuer's JWKS and status list. */
    async fetch(input) {
      const url = typeof input === 'string' ? input : input.url;
      if (url === `${issuer}/.well-known/jwks.json`) return Response.json(jwksFor([key]));
      if (url === LIST) return new Response(await signStatusList({ uri: LIST, bytes: revoked, issuer, now: now() }, signer));
      return new Response('not found', { status: 404 });
    },
    /**
     * Enrols a device for an account and returns what the browser SDK would hold.
     * @param {string} account
     * @param {{actions?: string[]}} [options] defaults to every notjustme action
     */
    /**
     * Signs a credential for a device key that already exists (a browser's, in end-to-end tests).
     * @param {string} account
     * @param {JsonWebKey} publicJwk
     * @param {{actions?: string[], resources?: string[], requestedBy?: string}} [options] defaults to every notjustme action on every resource
     */
    async enrollKey(account, publicJwk, { actions = ['request', 'approve', 'manage'].map((a) => `${namespace}:${a}`), resources, requestedBy } = {}) {
      const idx = next++;
      const id = `dev_${account.replace(/[^A-Za-z0-9]/g, '')}${String(idx).padStart(8, '0')}`;
      const t = now();
      const credential = await signCredential({
        iss: issuer, sub: id, acct: account, aud: [audience], cid: `crd_${String(idx).padStart(10, '0')}`, jti: `crd_${idx}.1`,
        iat: t, nbf: t, exp: t + DAY_SECONDS, cnf: { jkt: await jwkThumbprint(publicJwk) }, grants: [{ actions, ...(resources ? { resources } : {}) }],
        status: { status_list: { idx, uri: LIST } }, ver: 1,
        ...(requestedBy !== undefined ? { requested_by: requestedBy } : {}),
      }, signer);
      return { id, idx, credential };
    },
    /**
     * Enrols a new device for an account and returns what the browser SDK would hold.
     * @param {string} account
     * @param {{actions?: string[], resources?: string[], requestedBy?: string}} [options]
     */
    async device(account, options) {
      const devicePair = await generateKeyPair(false);
      const publicJwk = await exportPublicJwk(devicePair.publicKey);
      const { id, idx, credential } = await this.enrollKey(account, publicJwk, options);
      return {
        id, account, credential, idx,
        /**
         * A Request signed like the DBA browser SDK signs one; `statement` (a payload) is signed as a
         * device statement (dba.signStatement) and sent as the DBA-Statement header.
         */
        async request(method, url, { body, nonce, statement } = {}) {
          const proof = await createProof({ privateKey: devicePair.privateKey, publicJwk, method, url, credential, nonce, now: now() });
          const headers = { Authorization: `DBA ${credential}`, DPoP: proof };
          if (statement) headers['DBA-Statement'] = await this.sign(statement);
          if (body !== undefined) headers['content-type'] = 'application/json';
          return new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        },
        /** A device statement over `payload`, signed as of its own iat. */
        sign(payload) {
          return createStatement({ privateKey: devicePair.privateKey, publicJwk, credential, aud: payload.aud, payload, now: payload.iat });
        },
      };
    },
    /** Revokes a device's credential. */
    revoke(device) {
      setBit(revoked, typeof device === 'number' ? device : device.idx);
    },
  };
}
