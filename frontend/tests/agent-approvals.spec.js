import { test, expect } from '@playwright/test';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateKeyPair } from '../../packages/core/src/hpke.js';
import { person, refresh } from './helpers.js';

test('the owner confirms an agent before selecting it in the procedure builder', async ({ browser }) => {
  const owner = await person(browser, 'acct_agent_owner', 'Owner');
  const agent = await person(browser, 'acct_agent_machine', 'Calendar');
  await owner.page.getByRole('link', { name: 'New secret' }).click();
  await owner.page.getByLabel('What is it?').fill('Agent approval');
  await owner.page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(owner.page.getByRole('heading', { name: 'Agent approval' })).toBeVisible();
  await owner.page.getByLabel('Short id', { exact: true }).fill('calendar');
  await owner.page.getByLabel('Name', { exact: true }).fill('Calendar');
  await owner.page.getByLabel('They', { exact: true }).selectOption('agent');
  await owner.page.getByRole('button', { name: 'Create invitation' }).click();
  const invitation = JSON.parse(await owner.page.getByLabel('Agent invitation for calendar').inputValue());
  const publicKey = bytesToHex(generateKeyPair().publicKey);
  const accepted = await agent.page.evaluate(async ({ invitation, publicKey }) => {
    const { api } = await import(new URL('../js/app/session.js', location.href).href);
    const key = await api('POST', '/me/keys', { body: { public_key: publicKey, label: 'calendar', backup_eligible: false } });
    return api('POST', '/invites/accept', { body: { ...invitation, agent_key_id: key.key_id } });
  }, { invitation, publicKey });
  expect(accepted).toEqual({ id: invitation.secret, pending: true });

  await refresh(owner.page);
  const approvers = owner.page.getByRole('group', { name: 'Approvers' });
  await expect(approvers.getByLabel('Calendar (software agent)')).toHaveCount(0);
  await owner.page.getByRole('button', { name: 'Confirm Calendar’s device' }).click();
  await expect(approvers.getByLabel('Calendar (software agent)')).toBeChecked();
  await expect(owner.page.locator('.preview')).toContainText('Calendar (software agent)');
  await owner.page.getByLabel('How many of them').selectOption('any');
  await expect(owner.page.locator('.preview')).toContainText('every approval path needs at least one person');

  await owner.context.close();
  await agent.context.close();
});
