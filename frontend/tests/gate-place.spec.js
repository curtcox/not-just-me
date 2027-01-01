// An approval gate that asks for a place (task place-proof, spec/anchors.md §6): the anchor holds no share,
// says whom it saw, and the service behind the gate gets signed evidence with the answer.
import { test, expect } from '@playwright/test';
import { decodeJws, verifyJws } from '../../vendor/dba-verify/src/index.js';
import { accountOf, createAndInvite, fakeDbaCall, person, refresh } from './helpers.js';

const GATE = 'gate_PLACEPLACEPLACE1';

test('an approval gate asks for a place and tells the service what its anchor saw', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_gpme', 'Gus');
  const wife = await person(browser, 'acct_gpwife', 'Hope');
  await createAndInvite(me, 'Unlock the lab', [['wife', wife, 'Hope']], { kind: 'An approval gate' });
  const secretPath = new URL(me.page.url()).hash;
  const tablet = await person(browser, 'acct_gpme', 'Gus', {}, { existing: true });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await expect(tablet.page.getByText(/never a name or where the place is/)).toBeVisible();
  await tablet.page.getByLabel('Short id for the place').fill('lab');
  await tablet.page.getByLabel('Name of the place').fill('The lab');
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText('No open requests.')).toBeVisible();

  await refresh(me.page);
  const url = await me.page.getByLabel('Webhook URL').inputValue();
  const key = JSON.parse(await me.page.getByLabel('Webhook public key').inputValue());
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await expect(me.page.getByLabel('How the place is checked')).toHaveValue('anchor:lab');
  await me.page.getByLabel('Registered DBA gate ID').fill(GATE);
  await me.page.getByRole('button', { name: 'Lock the procedure' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // The service asks DBA, and DBA asks the gate.
  const now = Math.floor(Date.now() / 1000);
  const device = await me.page.evaluate(async (module) => (await (await import(module)).getDevice()).id, '/js/app/session.js');
  const link = `place-${test.info().testId}`;
  const event = { aud: url, type: 'gate.request', account: accountOf('acct_gpme'), gate: GATE, request: 'gtr_PLACEPLACEPLACE1', entry: 0, jti: crypto.randomUUID(),
    device: { id: device, name: 'Laptop' }, audience: 'lab.example', action: 'door:open', on_timeout: 'deny', number: '42',
    callback: `http://127.0.0.1:8791/api/v1/gate-links/${link}/callback`, iat: now, exp: now + 3600,
    http: { method: 'POST', url: 'https://lab.example/open', body_sha256: 'A'.repeat(43) } };
  const { jws } = await fakeDbaCall('gate', { event });
  const posted = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/jwt' }, body: jws });
  expect(posted.status, await posted.text()).toBe(202);

  await refresh(wife.page);
  await wife.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await wife.page.getByRole('link', { name: /door:open at lab.example/ }).click();
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');

  await refresh(me.page);
  await me.page.getByRole('link', { name: /door:open at lab.example/ }).click();
  const code = tablet.page.locator('.code');
  await expect(code).toBeVisible({ timeout: 10000 });
  await me.page.getByLabel(/Code shown on the anchor/).fill(await code.textContent());
  await me.page.getByRole('button', { name: 'Send code' }).click();
  await expect(tablet.page.getByText(/door:open at lab.example — seen here/)).toBeVisible({ timeout: 20000 });
  await refresh(me.page);
  await expect(me.page.getByLabel(/Code shown on the anchor/)).toHaveCount(0);
  await me.page.getByRole('button', { name: 'Allow this action through DBA' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: released');

  // At least once: the vault sends again when unsure, and DBA settles on the first.
  let answers = [];
  await expect.poll(async () => { ({ answers } = await fakeDbaCall('gate-answers', { name: link })); return answers.length; }, { timeout: 20000 }).toBeGreaterThan(0);
  expect(await verifyJws(answers[0], key)).toBeTruthy();
  const { payload } = decodeJws(answers[0]);
  expect(payload.decision).toBe('allow');
  expect(payload.evidence).toHaveLength(1);
  expect(await verifyJws(payload.evidence[0], key)).toBeTruthy();
  expect(decodeJws(payload.evidence[0]).payload).toMatchObject({ kind: 'place.lab', sub: device, method: 'code', strength: 'low', req: event.request });
  for (const p of [me, wife, tablet]) await p.context.close();
});
