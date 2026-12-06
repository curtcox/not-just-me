// The phase 2 exit test (STATUS V4), and the time witness in the app (W1). Three people in three browser contexts. The owner creates a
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

/** Signs in a context as an account; a new account also chooses a name and makes a leaf key. */
async function person(browser, account, name, options = {}, { existing = false } = {}) {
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

/** The owner creates a secret and invites the others with links she gives them herself. */
async function createAndInvite(me, label, others) {
  await me.page.getByRole('link', { name: 'New secret' }).click();
  await me.page.getByLabel('What is it?').fill(label);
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

  await createAndInvite(me, 'Safe combination', [['wife', wife, 'Beth'], ['brother', brother, 'Carl']]);

  // At least 2 of the three, in plain words, then lock it.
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

test('a secret kept by the time witness, with a wait anyone can stop (W1)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_tme', 'Dana');
  const wife = await person(browser, 'acct_twife', 'Eve');
  await createAndInvite(me, 'Alarm code', [['wife', wife, 'Eve']]);

  // Every day at any hour, so the test passes whenever it runs, and an hour's wait.
  await me.page.getByLabel(/Only on certain days and hours/).check();
  for (const day of ['Sat', 'Sun']) await me.page.getByLabel(day, { exact: true }).check();
  await me.page.getByLabel('From').fill('00:00');
  await me.page.getByLabel('Until').fill('23:59');
  await me.page.getByLabel('Time zone').fill('America/Chicago');
  await me.page.getByLabel(/Wait after approval/).selectOption({ label: '1 hour' });
  await expect(me.page.locator('.preview')).toContainText('checked by clock');
  await expect(me.page.locator('.preview')).toContainText('no sooner than 1 hour after the request');
  await me.page.getByLabel(/The secret/).fill('2468');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  await me.page.getByLabel(/What for/).fill('Let the plumber in');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('dl.context')).toContainText('clock, an independent witness');
  const requestPath = new URL(me.page.url()).hash;

  // Eve approves, then thinks better of it and stops the request during the wait.
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');
  await expect(wife.page.locator('ul.small')).toContainText(/wait/i);
  wife.page.once('dialog', (dialog) => dialog.accept());
  await wife.page.getByRole('button', { name: 'Stop this request' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: vetoed');
  await refresh(me.page);
  await expect(me.page.locator('#state')).toHaveText('State: vetoed');
  for (const p of [me, wife]) await p.context.close();
});

test('a secret usable only near a place, by weak phone evidence (W2)', async ({ browser }) => {
  test.setTimeout(90000);
  const home = { latitude: 41.8781, longitude: -87.6298, accuracy: 20 };
  const me = await person(browser, 'acct_pme', 'Fay', { geolocation: home, permissions: ['geolocation'] });
  const wife = await person(browser, 'acct_pwife', 'Gus');
  await createAndInvite(me, 'Shed key', [['wife', wife, 'Gus']]);

  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByRole('button', { name: 'Use where I am now' }).click();
  await expect(me.page.locator('.preview')).toContainText('weak evidence');
  await me.page.getByLabel(/The secret/).fill('0420');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // Fay asks from a kilometre away; Gus approves; the place is what is missing.
  await me.context.setGeolocation({ latitude: 41.8871, longitude: -87.6298, accuracy: 20 });
  await me.page.getByLabel(/What for/).fill('Get the mower');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const requestPath = new URL(me.page.url()).hash;
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');
  await refresh(me.page);
  await me.page.getByRole('button', { name: 'Share where I am' }).click();
  await expect(me.page.locator('#notice')).toBeEmpty();
  await expect(me.page.locator('#state')).toHaveText('State: open');
  await expect(me.page.locator('ul.small')).toContainText('Not at the chosen place');

  // At the shed, it is ready.
  await me.context.setGeolocation(home);
  await me.page.getByRole('button', { name: 'Share where I am' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: ready');
  await me.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(me.page.locator('#revealed')).toHaveText('0420');
  for (const p of [me, wife]) await p.context.close();
});

test('an anchor at the place shows codes and releases its share (W2)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_ame', 'Hal');
  const wife = await person(browser, 'acct_awife', 'Ivy');
  await createAndInvite(me, 'Deed box', [['wife', wife, 'Ivy']]);
  const secretPath = new URL(me.page.url()).hash;

  // An old tablet at the parents' house, signed in as Hal, is paired as the anchor.
  const tablet = await person(browser, 'acct_ame', 'Hal', {}, { existing: true });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('parents');
  await tablet.page.getByLabel('Name of the place').fill("Parents' house");
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText('No open requests.')).toBeVisible();

  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await expect(me.page.getByLabel('How the place is checked')).toHaveValue('anchor:parents');
  await expect(me.page.locator('.preview')).toContainText('witnessed by a device kept there');
  await me.page.getByLabel(/The secret/).fill('Box 7');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  await me.page.getByLabel(/What for/).fill('Find the deed');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const requestPath = new URL(me.page.url()).hash;
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');

  // At the house, Hal types the code the tablet shows; the tablet releases its share.
  const code = await tablet.page.locator('.code').textContent();
  await refresh(me.page);
  await me.page.getByLabel(/Code shown on the anchor/).fill(code.toLowerCase());
  await me.page.getByRole('button', { name: 'Send code' }).click();
  await expect(tablet.page.getByText(/seen here, released/)).toBeVisible();
  await refresh(me.page);
  await expect(me.page.locator('#state')).toHaveText('State: ready');
  await me.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(me.page.locator('#revealed')).toHaveText('Box 7');
  for (const p of [me, wife, tablet]) await p.context.close();
});

test("a dead man's switch holds while the owner checks in (W3)", async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_lme', 'Jo');
  const wife = await person(browser, 'acct_lwife', 'Kim');
  await createAndInvite(me, 'Letter', [['wife', wife, 'Kim']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/a dead man's switch/).check();
  await me.page.getByLabel('Who must have gone quiet').selectOption({ label: 'Jo' });
  await expect(me.page.locator('.preview')).toContainText('Only if Jo has not checked in for 30 days');
  await me.page.getByLabel(/The secret/).fill('Read me');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('button', { name: "I'm well: check in" })).toBeVisible();

  // Kim asks; Jo can approve, but the switch has not fired, and Jo is asked to check in.
  await refresh(wife.page);
  await wife.page.getByLabel(/What for/).fill('Jo is away');
  await wife.page.getByRole('button', { name: 'Ask' }).click();
  await expect(wife.page.locator('#matching')).toBeVisible();
  await expect(wife.page.locator('ul.small')).toContainText('needs 30 days without a check-in');
  await me.page.evaluate((hash) => { location.hash = hash; }, new URL(wife.page.url()).hash);
  await me.page.getByRole('button', { name: "I'm well: check in" }).click();
  await expect(me.page.locator('#notice')).toBeEmpty();
  for (const p of [me, wife]) await p.context.close();
});

test('a custodian proposes a change, which is re-shared once approved (L1, L2)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_cme', 'Gail');
  const wife = await person(browser, 'acct_cwife', 'Hana');
  await createAndInvite(me, 'Wifi password', [['wife', wife, 'Hana']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/The secret/).fill('correct horse');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // Gail proposes "all of us": the builder starts from the procedure in force and says what changes.
  await me.page.getByText('Change what it takes').click();
  await me.page.getByLabel('How many of them').selectOption('all');
  await expect(me.page.locator('.change .preview')).toContainText('harder to use');
  await me.page.getByLabel(/Why\?/).fill('Both of us, from now on');
  await me.page.getByRole('button', { name: 'Propose the change' }).click();
  await expect(me.page.locator('#change-class')).toHaveText(/harder to use/);
  const requestPath = new URL(me.page.url()).hash;

  // Hana sees what is proposed; under "any one of us", Gail's proposal is enough to apply it, and
  // applying it re-shares the secret without showing it to anyone.
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await expect(wife.page.getByRole('heading', { name: 'Gail proposes a change to Wifi password' })).toBeVisible();
  await expect(wife.page.locator('.proposal')).toContainText('Gail and Hana must all approve');
  await expect(wife.page.locator('.proposal')).toContainText('Nobody sees the secret to apply this');
  await expect(me.page.locator('#state')).toHaveText('State: ready');
  await me.page.getByRole('button', { name: 'Apply the change' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: released');
  await me.page.getByRole('link', { name: 'Back to Wifi password' }).click();
  await expect(me.page.locator('ul.preview').first()).toContainText('Gail and Hana must all approve');
  // The new procedure is in force: Hana's approval alone no longer does (and Gail's own never counts, P1).
  await me.page.getByLabel(/What for/).fill('Guest network');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  await wife.page.evaluate((hash) => { location.hash = hash; }, new URL(me.page.url()).hash);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText(/State: (open|ready)/);
  await refresh(me.page);
  await expect(me.page.getByText('Waiting for approval from Gail')).toBeVisible();
  for (const p of [me, wife]) await p.context.close();
});

test('a drill shows who can still open their piece, and the secret page warns on dependencies (L4)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_dme', 'Ivy');
  const wife = await person(browser, 'acct_dwife', 'Jo');
  await createAndInvite(me, 'Locker', [['wife', wife, 'Jo']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/The secret/).fill('31-07');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.locator('#health')).toContainText('Jo: not proved in a drill yet');

  await me.page.getByLabel(/What for/).fill('Yearly drill');
  await me.page.getByLabel(/Drill only/).check();
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  await wife.page.evaluate((hash) => { location.hash = hash; }, new URL(me.page.url()).hash);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: ready');
  await refresh(me.page);
  await me.page.getByRole('button', { name: 'Finish the drill' }).click();
  await expect(me.page.locator('#drill-result')).toContainText('Proved they can still open their pieces: Ivy, Jo.');
  await me.page.getByRole('link', { name: 'Back to Locker' }).click();
  await expect(me.page.locator('#health')).toContainText('Jo: proved they can open their piece');
  for (const p of [me, wife]) await p.context.close();
});

test('a value is replaced once approved, and a secret can be destroyed (L4)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_rme', 'Kim');
  const wife = await person(browser, 'acct_rwife', 'Lee');
  await createAndInvite(me, 'Gate code', [['wife', wife, 'Lee']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/The secret/).fill('1111');
  await me.page.getByRole('button', { name: 'Lock it' }).click();

  await me.page.getByLabel(/What for/).fill('New gate code');
  await me.page.getByLabel('What to do').selectOption('rotate');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('dl.context')).toContainText('Replace the value');
  await wife.page.evaluate((hash) => { location.hash = hash; }, new URL(me.page.url()).hash);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: ready');
  await refresh(me.page);
  await me.page.getByLabel('The new value').fill('2222');
  await me.page.getByRole('button', { name: 'Replace it' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: released');

  // Lee asks; Kim approves; the new value is revealed.
  await wife.page.getByRole('link', { name: 'Back to Gate code' }).click();
  await wife.page.getByLabel(/What for/).fill('Open the gate');
  await wife.page.getByRole('button', { name: 'Ask' }).click();
  await expect(wife.page.locator('#matching')).toBeVisible();
  await me.page.evaluate((hash) => { location.hash = hash; }, new URL(wife.page.url()).hash);
  await me.page.getByRole('button', { name: 'Approve' }).click();
  await refresh(wife.page);
  await wife.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(wife.page.locator('#revealed')).toHaveText('2222');

  // Destroying waits a week, so it is still open here; anyone involved can stop it.
  await me.page.getByRole('link', { name: 'Back to Gate code' }).click();
  await me.page.getByLabel(/What for/).fill('Gate removed');
  await me.page.getByLabel('What to do').selectOption('destroy');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('dl.context')).toContainText('Destroy it for good');
  await wife.page.evaluate((hash) => { location.hash = hash; }, new URL(me.page.url()).hash);
  wife.page.on('dialog', (dialog) => dialog.accept());
  await wife.page.getByRole('button', { name: 'Stop this request' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: vetoed');
  for (const p of [me, wife]) await p.context.close();
});

test('an observer sees requests but cannot answer, until the owner removes them (L5)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_ome', 'Max');
  const wife = await person(browser, 'acct_owife', 'Nia');
  const aunt = await person(browser, 'acct_oaunt', 'Ora');
  await createAndInvite(me, 'Vault box', [['wife', wife, 'Nia']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/The secret/).fill('box 9');
  await me.page.getByRole('button', { name: 'Lock it' }).click();

  await me.page.getByText('Let someone see activity').click();
  await me.page.getByLabel('Short id', { exact: true }).fill('aunt');
  await me.page.getByLabel('Name', { exact: true }).fill('Ora');
  await me.page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await me.page.getByLabel('Invitation link for aunt').inputValue();
  await aunt.page.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
  await aunt.page.getByRole('button', { name: 'Accept' }).click();
  await expect(aunt.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  await me.page.getByLabel(/What for/).fill('Bank visit');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  await aunt.page.evaluate((hash) => { location.hash = hash; }, new URL(me.page.url()).hash);
  await expect(aunt.page.locator('dl.context')).toContainText('Bank visit');
  await expect(aunt.page.getByText('You can see this request, but not answer it.')).toBeVisible();
  await expect(aunt.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await me.page.getByRole('link', { name: 'Back to Vault box' }).click();
  me.page.on('dialog', (dialog) => dialog.accept());
  await me.page.getByRole('button', { name: 'Stop Ora seeing this' }).click();
  await expect(me.page.getByRole('button', { name: 'Stop Ora seeing this' })).toHaveCount(0);
  await aunt.page.evaluate(() => { location.hash = '#/'; });
  await expect(aunt.page.getByRole('heading', { name: 'Hello, Ora' })).toBeVisible();
  await expect(aunt.page.getByRole('link', { name: 'Vault box' })).toHaveCount(0);
  for (const p of [me, wife, aunt]) await p.context.close();
});
