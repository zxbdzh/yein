// @vitest-environment node
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { exportNativeBackup } from '../../src/backup/native-exporter';
import { privateValues } from '../../src/recall/private-store';
import { watchLibrary } from '../../src/recall/library';
import { editSaved } from '../../src/recall/quick-save';
import { clearSummaries } from '../../src/recall/summaries';
import { saveModel } from '../../src/recall/settings';
import { search } from '../../src/recall/search';
import type { Library } from '../../src/recall/types';

it('reads legacy notes without upgrading or running the old queue, then reopens and exports with the old code', async () => {
  const node = { id: '42', title: 'Demo', url: 'https://example.test/', index: 0, parentId: '1' };
  const previous = openSiftmarkDatabase();
  const metadata = {
    bookmarkId: node.id, note: '书籍校订', summary: '排版工具', tags: [],
    confidence: 'high', reason: '', health: 'healthy', updatedAt: 1
  } as const;
  const task = {
    id: 'v1', type: 'organize', state: 'queued', completed: 0, failed: 0, retryCount: 0,
    input: {}, idempotencyKey: 'task', createdAt: 1, updatedAt: 1
  } as const;
  await previous.bookmarkMetadata.put({ ...metadata, tags: [] });
  // 同网址的第二条旧书签不应把第一条的手写用途替换成自动简介。
  const duplicate = { ...node, id: '43' };
  await previous.bookmarkMetadata.put({ ...metadata, bookmarkId: duplicate.id, note: '', tags: [] });
  await previous.tasks.put(task);
  previous.close();
  const local = { 'siftmark.settings.appearance.v1': { theme: 'dark' } };
  const event = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal('chrome', {
    permissions: { contains: async () => false, request: async () => true, onAdded: event, onRemoved: event },
    tabs: { query: async () => [], onUpdated: event, onRemoved: event, onActivated: event, onCreated: event },
    windows: { getCurrent: async () => ({ id: 1 }), onFocusChanged: event },
    bookmarks: {
      get: async () => [node],
      getTree: async () => [{ id: '0', title: '', children: [{ id: '1', title: '', children: [node, duplicate] }] }],
      onCreated: event, onChanged: event, onRemoved: event, onMoved: event
    },
    storage: { local: { get: async () => local, set: async (patch: object) => Object.assign(local, patch) } }
  });
  let state: Library | undefined;
  const stop = watchLibrary(value => { state = value; });
  const restored = openSiftmarkDatabase();
  try {
    await vi.waitFor(() => {
      expect(state && search(state, '书籍校订', 'all')[0]?.url).toBe(node.url);
    });
    await saveModel({ endpoint: 'https://private.test/v1/chat/completions', model: 'local-test', apiKey: '' });
    await editSaved(node, { purpose: '本机排版校对稿' });
    await privateValues.put({ [node.url]: '私有网页简述' }, 'page:' + node.url);
    await clearSummaries();
    expect(await privateValues.get('page:' + node.url)).toBeUndefined();
    await vi.waitFor(() => {
      expect(state && search(state, '本机排版校对稿', 'all')[0]).toMatchObject({
        url: node.url, purpose: '本机排版校对稿', hasSavedPurpose: true, description: '排版工具'
      });
      expect(state && search(state, '书籍校订', 'all')[0]?.url).toBe(node.url);
    });
    await privateValues.put({ [node.url]: '私有网页简述' }, 'page:' + node.url);
    expect(await restored.bookmarkMetadata.get(node.id)).toEqual(metadata);
    expect(await restored.tasks.toArray()).toEqual([task]);
    const backup = await exportNativeBackup({
      appVersion: '0.1.9', nodes: [node], metadata: new Map([[node.id, (await restored.bookmarkMetadata.get(node.id))!]]),
      settings: await chrome.storage.local.get(null)
    });
    const raw = new TextDecoder().decode(backup.files.get('data.json'));
    expect(raw).toContain('书籍校订');
    expect(raw).not.toMatch(/private\.test|私有网页简述|本机排版校对稿/);
    expect(backup.data.settings).toEqual({ 'siftmark.settings.appearance.v1': { theme: 'dark' } });
  } finally {
    stop();
    vi.unstubAllGlobals();
    restored.close();
    await privateValues.clear();
  }
});
