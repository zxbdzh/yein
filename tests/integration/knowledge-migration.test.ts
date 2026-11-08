// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { versionTenStores } from '../../src/storage/migrations';

it('upgrades to knowledge storage without changing previous approvals or write results', async () => {
  const name = `knowledge-migration-${crypto.randomUUID()}`;
  const previous = new Dexie(name);
  previous.version(10).stores(versionTenStores);
  await previous.table('externalRequests').put({
    id: 'client:request', clientId: 'client', requestId: 'request', state: 'succeeded', createdAt: 1,
    updatedAt: 1, result: { ok: true, data: { bookmarkId: 'original' } }
  });
  await previous.table('externalPlans').put({ id: 'plan', state: 'completed', updatedAt: 1 });
  previous.close();
  const database = openSiftmarkDatabase(name);
  try {
    await database.open();
    expect(database.verno).toBe(11);
    expect(await database.externalRequests.get('client:request')).toMatchObject({ state: 'succeeded' });
    expect(await database.externalPlans.get('plan')).toMatchObject({ state: 'completed' });
    expect(await database.knowledgeDocuments.count()).toBe(0);
  } finally {
    database.close();
    await Dexie.delete(name);
  }
});
