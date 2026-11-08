// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { versionEightStores } from '../../src/storage/migrations';

it('upgrades version eight without losing metadata or operation history', async () => {
  const name = `external-migration-${crypto.randomUUID()}`;
  const previous = new Dexie(name);
  previous.version(8).stores(versionEightStores);
  await previous.table('bookmarkMetadata').put({
    bookmarkId: 'existing', tags: ['保留'], summary: '已有摘要', note: '本地笔记',
    confidence: 'high', reason: '', health: 'healthy', updatedAt: 1
  });
  await previous.table('operationLog').put({
    id: 'existing-operation', type: 'rename', bookmarkId: 'existing',
    before: { title: '之前' }, after: { title: '之后' }, createdAt: 1
  });
  previous.close();
  const database = openSiftmarkDatabase(name);
  try {
    await database.open();
    expect(database.verno).toBe(11);
    expect(await database.bookmarkMetadata.get('existing')).toMatchObject({ tags: ['保留'], note: '本地笔记' });
    expect(await database.operationLog.get('existing-operation')).toMatchObject({ type: 'rename' });
    expect(await database.externalRequests.count()).toBe(0);
  } finally {
    database.close();
    await Dexie.delete(name);
  }
});
