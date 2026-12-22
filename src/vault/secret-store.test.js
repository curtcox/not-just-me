import { expect, it } from 'vitest';
import { MemoryStorage } from './memory-storage.js';
import { SecretStore } from './secret-store.js';

it('reads existing records and retains the persisted key layout through destruction and purge', async () => {
  const storage = new MemoryStorage();
  const at = '2026-12-07T16:00:00.000Z';
  const audit = { seq: 1, prev: null, hash: 'entry-hash', body: { kind: 'created' } };
  const meta = { id: 'sec_old', status: 'active', head: { seq: 1, hash: audit.hash }, version: 1 };
  const version = { version: 1, procedure: {}, created_at: at, shares: [{}] };
  await storage.put('meta', meta);
  await storage.put('a:000000001', audit);
  await storage.put('v:000001', version);
  await storage.put('r:old', { digest: 'old' });
  await storage.put('d:doc_old', { id: 'doc_old' });
  await storage.put('c:old:me', { holder: 'person:me' });
  await storage.put('g:me', { holder: 'person:me' });
  const store = new SecretStore(storage);

  expect(await store.readMeta()).toEqual(meta);
  expect(await store.readVersion(1)).toEqual(version);
  expect(await store.requests()).toEqual([{ digest: 'old' }]);
  expect(await store.contributions('old')).toEqual([{ holder: 'person:me' }]);
  expect(await store.readGeneration('me')).toEqual({ holder: 'person:me' });
  expect(await store.auditAfter(0)).toEqual([audit]);

  expect(await store.destroyContents(at)).toEqual([1]);
  expect(await storage.get('v:000001')).toEqual({ ...version, shares: [], destroyed: true });
  expect(await storage.get('d:doc_old')).toEqual({ id: 'doc_old', deleted_at: at });
  expect(await store.contributions('old')).toEqual([]);

  await store.purge({ ...meta, destroyed_at: at }, () => Date.parse(at));
  expect([...await storage.list({})]).toEqual([
    ['a:000000001', { seq: 1, prev: null, hash: audit.hash }],
    ['meta', { id: meta.id, status: 'purged', head: meta.head, destroyed_at: at, purged_at: at }],
  ]);
});
