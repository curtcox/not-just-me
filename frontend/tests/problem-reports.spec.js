// "Report a problem" (docs/problem-reports.md): off without a topic, works signed out, sends nothing
// before Send, and holds nothing private. The report is opened as its owner would open it.
import { test, expect } from '@playwright/test';
import { createAndInvite, person, refresh } from './helpers.js';
import { reportDialog, reportOffer, reportsRelay, sendShownReport } from './reports-helpers.js';

const crash = (page, message) => page.evaluate((text) => { setTimeout(() => { throw new TypeError(text); }); }, message);

test('without a topic for this address there is no button and no offer', async ({ browser }) => {
  for (const origin of [null, 'https://notjustme.us']) {
    const context = await browser.newContext();
    const relay = origin && await reportsRelay(context, { origin });
    const page = await context.newPage();
    await page.goto('/app/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const crashed = page.waitForEvent('pageerror');
    await crash(page, 'Invented');
    await crashed;
    await expect(page.getByRole('button', { name: 'Report a problem' })).toHaveCount(0);
    await expect(reportOffer(page)).toHaveCount(0);
    if (relay) expect(relay.requests).toEqual([]);
    await context.close();
  }
});

test('a signed-out person can report, and nothing is sent before Send', async ({ context, page }) => {
  const relay = await reportsRelay(context);
  await page.goto('/app/#/join/planted-secret-id/planted-invite-code');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await reportDialog(page).locator('textarea').fill('I cannot sign in.');
  await reportDialog(page).getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await reportDialog(page).locator('textarea').fill('I cannot sign in. pin=9911');
  expect(relay.requests).toEqual([]);
  const report = await sendShownReport(page, relay);
  expect(report).toMatchObject({ app: 'Not Just Me', page: '/app/invitation', note: 'I cannot sign in. pin=[removed]' });
  expect(JSON.stringify(report)).not.toContain('planted');
  expect(new Set(relay.requests)).toEqual(new Set(['https://subetha.us/v1/reports']));
  expect(relay.reports).toHaveLength(1);
  for (const header of ['authorization', 'dpop', 'cookie']) expect(relay.reports[0].headers).not.toHaveProperty(header);
});

test('secrets, names, circles, procedures and the vault’s answers never enter a report', async ({ browser }) => {
  test.setTimeout(120000);
  let relay;
  const me = await person(browser, 'acct_rme', 'Quillon', {}, { prepare: async (context) => { relay = await reportsRelay(context); } });
  const friend = await person(browser, 'acct_rfriend', 'Zephyrine');
  const { page } = me;
  await createAndInvite(me, 'Lanternfolk vault', [['zephyr', friend, 'Zephyrine']]);
  await page.getByLabel('How many of them').selectOption('threshold');
  await page.getByLabel('How many must approve').fill('2');
  await page.getByLabel(/The secret/).fill('77-planted-value-88');
  await page.getByRole('button', { name: 'Lock it' }).click();
  await expect(page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
  await page.getByLabel(/What for/).fill('Planted purpose');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.locator('#matching')).toBeVisible();
  const ids = new URL(page.url()).hash.split('/').filter((part) => part.length > 5);
  expect(ids.length).toBeGreaterThan(1);

  // The vault fails with a message that names everything, and then so does the page.
  const answer = 'Quillon and Zephyrine: any 2 may open Lanternfolk vault, 77-planted-value-88';
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 503, json: { error: answer, code: 'planted_code' } }));
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
  await expect(page.locator('#notice')).toHaveText(answer);
  await expect(reportOffer(page).getByRole('button', { name: 'Report it…' })).toBeVisible();
  await crash(page, `${answer} ${ids.join(' ')}`);
  expect(relay.requests).toEqual([]);
  await reportOffer(page).getByRole('button', { name: 'Report it…' }).click();
  const report = await sendShownReport(page, relay);
  const text = JSON.stringify(report);
  expect(report.page).toBe('/app/request');
  expect(report.steps.map((step) => step.detail.action || step.detail.screen)).toEqual(expect.arrayContaining(['Creating', 'Inviting', 'Asking', 'secret']));
  expect(report.errors.map((error) => error.name)).toEqual(expect.arrayContaining(['Error', 'TypeError']));
  expect(report.requests).toEqual([]);
  for (const planted of ['Quillon', 'Zephyr', 'Lanternfolk', 'planted', 'purpose', 'any 2', '503', 'api/v1', ...ids]) {
    expect(text.toLowerCase(), planted).not.toContain(planted.toLowerCase());
  }
  await page.unroute('**/api/v1/me');
  await reportDialog(page).getByRole('button', { name: 'Close' }).click();
  await refresh(page);
  for (const p of [me, friend]) await p.context.close();
});

test('an ordinary refusal offers nothing', async ({ context, page }) => {
  await reportsRelay(context);
  await page.route('**/api/v1/config', (route) => route.fulfill({ status: 200, json: { environment: 'local', dba_issuer: 'http://127.0.0.1:8791', namespace: 'notjustme', audience: 'x' } }));
  await page.goto('/app/');
  // Test sign-in without the harness throws a plain message for the person.
  await page.getByLabel('Test account').fill('acct_none');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#notice')).toContainText('Test sign-in needs');
  await expect(reportOffer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Report a problem' })).toBeVisible();
});

test('the public pages have no button and still allow no script or connection', async ({ page }) => {
  for (const path of ['/', '/privacy', '/help']) {
    const response = await page.goto(path);
    const policy = response.headers()['content-security-policy'];
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toMatch(/connect-src|script-src/);
    await expect(page.getByRole('button')).toHaveCount(0);
  }
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Problem reports' })).toBeVisible();
});
