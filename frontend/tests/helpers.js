/**
 * Helpers shared by the app's Playwright tests: people in their own browser contexts, each with a
 * virtual WebAuthn authenticator with PRF and a test device from the fake DBA issuer.
 */
import { expect } from '@playwright/test';

const DBA = 'http://127.0.0.1:8791';
const run = Date.now().toString(36);

/** Redraws the current screen. A reload would sign out: the test device lives only in the tab. */
export async function refresh(page) {
  await page.evaluate(() => {
    // show() replaces main's children, so the marker goes away with the old screen.
    document.querySelector('main').append(Object.assign(document.createElement('i'), { id: 'stale' }));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.locator('#stale').waitFor({ state: 'detached' });
}

/** Signs in a context as an account; a new account also chooses a name and makes a leaf key. */
export async function person(browser, account, name, options = {}, { existing = false } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${name}] ${error.message}`));
  await page.exposeFunction('njmDevEnroll', async (acct, jwk) => {
    const response = await fetch(`${DBA}/test/enroll`, { method: 'POST', body: JSON.stringify({ account: acct, jwk }) });
    return (await response.json()).credential;
  });
  await page.goto('/app/');
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, defaultBackupEligibility: true, defaultBackupState: true },
  });
  await page.getByLabel('Test account').fill(`${account}_${run}`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (!existing) {
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create key' }).click();
  }
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
  return { context, page };
}

/** The owner creates a secret (of a kind, if given) and invites the others with links she gives them herself. */
export async function createAndInvite(me, label, others, { kind } = {}) {
  await me.page.getByRole('link', { name: 'New secret' }).click();
  await me.page.getByLabel('What is it?').fill(label);
  if (kind) await me.page.getByLabel('Kind').selectOption({ label: kind });
  await me.page.getByRole('button', { name: 'Create' }).click();
  for (const [id, who, name] of others) {
    await me.page.getByLabel('Short id', { exact: true }).fill(id);
    await me.page.getByLabel('Name', { exact: true }).fill(name);
    await me.page.getByRole('button', { name: 'Create invitation' }).click();
    const link = await me.page.getByLabel(`Invitation link for ${id}`).inputValue();
    await who.page.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await who.page.getByRole('button', { name: 'Accept' }).click();
    await expect(who.page.getByText('The owner is still choosing who must approve.')).toBeVisible();
  }
  await refresh(me.page);
}
