// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { versionNineStores } from '../../src/storage/migrations';

it('adds plans in version ten while preserving existing write deduplication records', async () => {
  const name = `plan-migration-${crypto.randomUUID()}`;
  const old = new Dexie(name);
  old.version(9).stores(versionNineStores);
  await old.table('externalRequests').put({
    id: 'client:request', clientId: 'client', clientName: '原客户端', requestId: 'request',
    fingerprint: 'a'.repeat(64), tool: 'siftmark_save_bookmark', state: 'succeeded',
    createdAt: 1, updatedAt: 1, result: { ok: true, data: { bookmarkId: 'original' } }
  });
  old.close();
  const upgraded = openSiftmarkDatabase(name);
  try {
    await upgraded.open();
    expect(upgraded.verno).toBe(11);
    expect(await upgraded.externalRequests.get('client:request'))
      .toMatchObject({ state: 'succeeded', result: { data: { bookmarkId: 'original' } } });
    expect(await upgraded.externalPlans.count()).toBe(0);
  } finally {
    upgraded.close();
    await Dexie.delete(name);
  }
});
