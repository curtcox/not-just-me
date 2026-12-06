// Spike S1 (done/spike-s1-webauthn-prf.md): WebAuthn PRF and the backup flags in Chromium, with a
// virtual authenticator over the DevTools protocol. Kept as a regression test of the browser
// behavior that leaf keys rely on.
import { test, expect } from '@playwright/test';
import { bindingStrength, parseFlags, prfOutput } from '../../packages/client/src/authenticator.js';
import { PRF_SALT, deriveLeafKey, unwrapShare, wrapShare } from '../../packages/core/src/keys.js';

const ORIGIN = 'https://notjustme.test';

async function setup(page, { backupEligible }) {
  // A secure context with a fixed RP id, without a real server.
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>prf</title>' }));
  await page.goto(`${ORIGIN}/`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: backupEligible ? 'internal' : 'usb',
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true,
      defaultBackupEligibility: backupEligible, defaultBackupState: backupEligible,
    },
  });
  return { cdp, authenticatorId };
}

/** Registers a credential with PRF, then evaluates PRF twice. Returns plain arrays for Node. */
function ceremony(page, salt) {
  return page.evaluate(async (saltBytes) => {
    const salt = new Uint8Array(saltBytes);
    const created = await navigator.credentials.create({
      publicKey: {
        rp: { id: 'notjustme.test', name: 'Not Just Me' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'wife', displayName: 'Wife' },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: { prf: { eval: { first: salt } } },
      },
    });
    const get = async () => {
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: 'notjustme.test', userVerification: 'required',
          allowCredentials: [{ type: 'public-key', id: created.rawId }],
          extensions: { prf: { eval: { first: salt } } },
        },
      });
      const r = assertion.getClientExtensionResults();
      return { authData: [...new Uint8Array(assertion.response.authenticatorData)], first: r.prf?.results?.first ? [...new Uint8Array(r.prf.results.first)] : null };
    };
    const createResults = created.getClientExtensionResults();
    return {
      prfEnabled: createResults.prf?.enabled ?? null,
      createFirst: createResults.prf?.results?.first ? [...new Uint8Array(createResults.prf.results.first)] : null,
      authData: [...new Uint8Array(created.response.getAuthenticatorData())],
      first: await get(),
      second: await get(),
    };
  }, [...salt]);
}

test('a device-bound authenticator gives a stable PRF output that derives a working leaf key', async ({ page }) => {
  await setup(page, { backupEligible: false });
  const result = await ceremony(page, PRF_SALT);
  expect(result.prfEnabled).toBe(true);
  const flags = parseFlags(new Uint8Array(result.authData));
  expect(flags).toMatchObject({ userVerified: true, backupEligible: false, backedUp: false });
  expect(bindingStrength(flags).strength).toBe('device-bound');

  const a = prfOutput({ prf: { results: { first: new Uint8Array(result.first.first) } } });
  const b = prfOutput({ prf: { results: { first: new Uint8Array(result.second.first) } } });
  expect(a).toHaveLength(32);
  expect(b).toEqual(a);

  // The key registered at enrollment opens a share wrapped later, from a fresh PRF evaluation.
  const enrolled = deriveLeafKey(a);
  const where = { secret: 'sec_spike', version: 1, path: 'r.3.1', key: 'person:wife' };
  const wrapped = wrapShare(enrolled.publicKey, 12345n, where);
  expect(unwrapShare(deriveLeafKey(b).secretKey, wrapped, where)).toBe(12345n);
});

test('a synced (backup-eligible) passkey is labelled transferable', async ({ page }) => {
  await setup(page, { backupEligible: true });
  const result = await ceremony(page, PRF_SALT);
  const flags = parseFlags(new Uint8Array(result.authData));
  expect(flags).toMatchObject({ backupEligible: true, backedUp: true });
  expect(bindingStrength(flags)).toMatchObject({ strength: 'synced', canBeNonTransferable: false });
  expect(result.first.first).toHaveLength(32);
});

test('a different PRF input gives an unrelated output', async ({ page }) => {
  await setup(page, { backupEligible: false });
  const one = await ceremony(page, PRF_SALT);
  const other = PRF_SALT.slice();
  other[0] ^= 1;
  const two = await ceremony(page, other);
  expect(two.first.first).not.toEqual(one.first.first);
});
