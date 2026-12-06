// The phase 2 exit test (STATUS V4): three people in three browser contexts. The owner creates a
// secret, invites two custodians and locks it with "at least 2 of us"; the owner asks to reveal it,
// the other two approve, and the owner reveals it. Each context has a virtual WebAuthn authenticator
// with PRF, and signs in with a test device from the fake DBA issuer.
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const DBA = 'http://127.0.0.1:8791';
const run = Date.now().toString(36);

/** Redraws the current screen. A reload would sign out: the test device lives only in the tab. */
async function refresh(page) {
  await page.evaluate(() => {
    // show() replaces main's children, so the marker goes away with the old screen.
    document.querySelector('main').append(Object.assign(document.createElement('i'), { id: 'stale' }));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.locator('#stale').waitFor({ state: 'detached' });
}

async function person(browser, account, name) {
  const context = await browser.newContext();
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
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
  return { context, page };
}

test('the app page allows its import map by hash', async ({ page }) => {
  const html = readFileSync('frontend/app/index.html', 'utf8');
  const map = html.match(/<script type="importmap">(.*?)<\/script>/s)[1];
  const hash = createHash('sha256').update(map).digest('base64');
  expect(readFileSync('frontend/_headers', 'utf8')).toContain(`'sha256-${hash}'`);
  const response = await page.goto('/app/');
  expect(response.headers()['content-security-policy']).toContain(`'sha256-${hash}'`);
});

test('three people create, approve and reveal a secret', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_me', 'Ann');
  const wife = await person(browser, 'acct_wife', 'Beth');
  const brother = await person(browser, 'acct_brother', 'Carl');

  // Ann creates the secret and invites the others with links she gives them herself.
  await me.page.getByRole('link', { name: 'New secret' }).click();
  await me.page.getByLabel('What is it?').fill('Safe combination');
  await me.page.getByRole('button', { name: 'Create' }).click();
  for (const [id, who, name] of [['wife', wife, 'Beth'], ['brother', brother, 'Carl']]) {
    await me.page.getByLabel('Short id', { exact: true }).fill(id);
    await me.page.getByLabel('Name', { exact: true }).fill(name);
    await me.page.getByRole('button', { name: 'Create invitation' }).click();
    const link = await me.page.getByLabel(`Invitation link for ${id}`).inputValue();
    await who.page.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await who.page.getByRole('button', { name: 'Accept' }).click();
    await expect(who.page.getByText('The owner is still choosing who must approve.')).toBeVisible();
  }

  // At least 2 of the three, in plain words, then lock it.
  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('threshold');
  await me.page.getByLabel('How many must approve').fill('2');
  await expect(me.page.locator('.preview')).toContainText('any 2 of Ann, Beth and Carl');
  await me.page.getByLabel(/The secret/).fill('12-34-56');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // Ann asks; Beth and Carl see the request with its context and the same matching number.
  await me.page.getByLabel(/What for/).fill('Get the passports');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  const number = await me.page.locator('#matching').textContent();
  const requestPath = new URL(me.page.url()).hash;
  for (const who of [wife, brother]) {
    await who.page.evaluate((hash) => { location.hash = hash; }, requestPath);
    await expect(who.page.getByRole('heading', { name: 'Ann asks to use Safe combination' })).toBeVisible();
    await expect(who.page.locator('dl.context')).toContainText('Get the passports');
    await expect(who.page.locator('#matching')).toHaveText(number);
    await who.page.getByRole('button', { name: 'Approve' }).click();
    await expect(who.page.locator('#state')).toHaveText(/State: (open|ready)/);
  }

  // Ann reveals it; it is re-keyed at once.
  await refresh(me.page);
  await expect(me.page.locator('#state')).toHaveText('State: ready');
  await me.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(me.page.locator('#revealed')).toHaveText('12-34-56');
  await refresh(wife.page);
  await expect(wife.page.locator('#state')).toHaveText('State: released');
  for (const p of [me, wife, brother]) await p.context.close();
});
