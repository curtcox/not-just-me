import { test, expect } from '@playwright/test';

test('holding page says what is coming and links to the plan and status', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  const response = await page.goto('/');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-security-policy']).toContain("default-src 'none'");
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Not Just Me');
  await expect(page.getByText('No one person holds the whole secret.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Source code and plan' })).toHaveAttribute('href', 'https://github.com/curtcox/not-just-me');
  await expect(page.getByRole('link', { name: 'Build and status' })).toHaveAttribute('href', 'https://curtcox.github.io/not-just-me/');
  expect(errors).toEqual([]);
});

test('the public pages are served and link to each other', async ({ page }) => {
  for (const [path, heading] of [['/pricing', 'Pricing'], ['/limits', 'What it protects against, and what it cannot'], ['/changes', 'How changes are classified'], ['/help', 'How it works'], ['/privacy', 'Privacy'], ['/terms', 'Terms']]) {
    const response = await page.goto(path);
    expect(response.status(), path).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.getByRole('link', { name: 'Open the app' })).toHaveAttribute('href', '/app/');
  }
});

test('app link files are not served until the apps exist', async ({ request }) => {
  expect((await request.get('/.well-known/apple-app-site-association')).status()).toBe(404);
  expect((await request.get('/.well-known/assetlinks.json')).status()).toBe(404);
});

test('health, version and the DBA domain file are served by the Worker', async ({ request }) => {
  expect(await (await request.get('/health')).json()).toMatchObject({ ok: true, environment: 'local' });
  expect((await request.get('/version')).ok()).toBe(true);
  expect(await (await request.get('/.well-known/devicebasedauth.json')).json()).toEqual({ account: 'local-dev' });
});
