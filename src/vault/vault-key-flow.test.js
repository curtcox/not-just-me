// Rotating the vault's own key (docs/ops/runbooks.md §4, STATUS FL2): with the old key kept as
// VAULT_HPKE_SECRET_PREVIOUS, secrets keep working, and each one's share moves to the new key the next
// time the vault uses it. Without the old key, a share still under it cannot be opened.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';

const OLD = '42'.repeat(32);
const NEW = '17'.repeat(32);

async function vaultShare(w) {
  const store = w.stores.get(`s:${w.id}`);
  const meta = await store.get('meta');
  return (await store.get(`v:${String(meta.version).padStart(6, '0')}`)).shares.find((s) => s.holder === 'vault');
}

async function use(w) {
  const opened = await w.openRequest(w.p.me, w.id);
  await w.approve(w.p.wife, w.id, opened.body.digest);
  await w.approve(w.p.brother, w.id, opened.body.digest);
  return w.reveal(w.p.me, w.id, opened);
}

describe('rotating the vault key', () => {
  it('re-wraps each share to the new key on next use, while the old key is still configured', async () => {
    const w = await world();
    const before = (await vaultShare(w)).key_id;
    w.setVaultKeys({ VAULT_HPKE_SECRET: NEW, VAULT_HPKE_SECRET_PREVIOUS: OLD });
    expect((await w.p.me.call('GET', '/api/v1/config')).body.vault.key_id).not.toBe(before);
    expect((await use(w)).value).toBe('4921');
    const after = await vaultShare(w);
    expect(after.key_id).toBe(w.deps.vault.key_id);
    const audit = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries;
    expect(audit.some((e) => e.kind === 'vault.share_rewrapped')).toBe(true);
    // Once moved, the old key is no longer needed.
    w.setVaultKeys({ VAULT_HPKE_SECRET: NEW });
    const opened = await w.openRequest(w.p.wife, w.id);
    await w.approve(w.p.me, w.id, opened.body.digest);
    await w.approve(w.p.brother, w.id, opened.body.digest);
    expect((await w.reveal(w.p.wife, w.id, opened)).value).toBe('4921');
  });

  it('refuses plainly when a share is under a key the vault no longer has', async () => {
    const w = await world();
    w.setVaultKeys({ VAULT_HPKE_SECRET: NEW });
    const { released } = await use(w);
    expect(released.status).toBe(503);
    expect(released.body.code).toBe('vault_key_missing');
  });
});
