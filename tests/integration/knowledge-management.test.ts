// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeManagementService } from '../../src/knowledge/management';
import { KnowledgeService } from '../../src/knowledge/service';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { ChromeKnowledgeSettingsRepository } from '../../src/knowledge/settings';
import { DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import type { BookmarkNode } from '../../src/bookmarks/types';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
const sender = { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' };

afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
});

describe('trusted knowledge management', () => {
  it.each([
    {},
    { id: 'other-extension', url: sender.url },
    { id: sender.id, url: 'https://example.com/options.html' },
    { id: sender.id, url: 'chrome-extension://extension-id/manager.html' },
    { id: sender.id, url: `${sender.url}/spoof` }
  ])('rejects management outside the current extension options page: %j', async untrusted => {
    const { manager, capture, embedding, database } = setup();
    expect(await manager.handle({ action: 'capture', bookmarkIds: ['article'] }, untrusted)).toEqual({
      ok: false, error: '仅允许当前扩展设置页管理正文知识库'
    });
    expect(capture).not.toHaveBeenCalled();
    expect(embedding).not.toHaveBeenCalled();
    expect(await database.knowledgeDocuments.count()).toBe(0);
  });

  it.each([
    null, [], {}, { action: 'unknown' }, { action: 'status', extra: true },
    { action: 'configure', settings: {} },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true } },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, maxBytes: 0 } },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, maxBytes: 536870913 } },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, allowRerankContent: undefined } },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, apiKey: 'never-accepted' } },
    { action: 'capture', bookmarkIds: [] },
    { action: 'capture', bookmarkIds: [''] },
    { action: 'capture', bookmarkIds: Array.from({ length: 201 }, (_, index) => `${index}`) },
    { action: 'capture-scope', bookmarkIds: ['article'] },
    { action: 'index', bookmarkIds: [] },
    { action: 'index', bookmarkIds: [''] },
    { action: 'remove', bookmarkId: '' },
    { action: 'clear', confirm: true },
    { action: 'clear-index', deleteBookmarks: true },
    { action: 'cancel', taskId: 'not-a-uuid' },
    { action: 'export', bookmarkIds: [1] },
    { action: 'restore' }
  ])('rejects malformed management input without touching the service: %j', async input => {
    const { manager, capture, embedding } = setup();
    expect(await manager.handle(input, sender)).toEqual({
      ok: false, error: '知识库管理参数无效'
    });
    expect(capture).not.toHaveBeenCalled();
    expect(embedding).not.toHaveBeenCalled();
  });

  it('dispatches an authorized capture to the real service and returns a fixed safe failure', async () => {
    const { manager, service, capture, embedding } = setup();
    const queueCapture = vi.spyOn(service, 'queueCapture');
    expect(await manager.handle({ action: 'capture', bookmarkIds: ['article'] }, sender)).toEqual({
      ok: false, error: '知识库操作失败，请检查设置后重试'
    });
    expect(queueCapture).toHaveBeenCalledTimes(1);
    expect(queueCapture).toHaveBeenCalledWith(['article']);
    expect(capture).not.toHaveBeenCalled();
    expect(embedding).not.toHaveBeenCalled();
  });

  it('never exposes an upstream exception through a trusted management response', async () => {
    const { manager, service } = setup();
    const queueCapture = vi.spyOn(service, 'queueCapture')
      .mockRejectedValueOnce(new Error('Bearer sk-private https://vendor.invalid/private-body'));
    const response = await manager.handle({ action: 'capture', bookmarkIds: ['article'] }, sender);
    expect(queueCapture).toHaveBeenCalledTimes(1);
    expect(queueCapture).toHaveBeenCalledWith(['article']);
    expect(response).toEqual({ ok: false, error: '知识库操作失败，请检查设置后重试' });
  });

  it.each([
    { action: 'status' },
    { action: 'configure', settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, folderIds: ['folder'] } },
    { action: 'capture', bookmarkIds: ['article'] },
    { action: 'capture-scope' },
    { action: 'index' },
    { action: 'index', bookmarkIds: ['article'] },
    { action: 'remove', bookmarkId: 'article' },
    { action: 'clear-index' },
    { action: 'clear' },
    { action: 'cancel', taskId: '6a58d22a-f258-4e6e-8cb4-a5734017abbc' },
    { action: 'export' },
    { action: 'export', bookmarkIds: ['article'] },
    { action: 'restore', backup: null }
  ])('accepts the agreed action schema independently of pending service APIs: %j', async input => {
    const { manager } = setup();
    const response = await manager.handle(input, sender);
    expect(response).not.toMatchObject({ ok: false, error: '知识库管理参数无效' });
    expect(response).not.toMatchObject({ ok: false, error: '仅允许当前扩展设置页管理正文知识库' });
  });

  it('configures the real service and exposes status metadata without embedding credentials or model calls', async () => {
    const { manager, embedding } = setup();
    const embed = vi.fn();
    embedding.mockResolvedValue({
      profileId: 'embedding', model: 'test-model', endpoint: 'https://embedding.example/v1',
      spaceKey: 'embed-profile@1', apiKey: 'never-export-this-test-key', embed
    });
    const status = await manager.handle({ action: 'status' }, sender);
    expect(status).toMatchObject({ ok: true, status: { settings: DEFAULT_KNOWLEDGE_SETTINGS } });
    const configured = await manager.handle({
      action: 'configure',
      settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'] }
    }, sender);
    expect(configured).toMatchObject({
      ok: true,
      status: {
        settings: { enabled: true, folderIds: ['folder'], allowModelContent: false, allowRerankContent: false },
        folders: [{ id: 'folder', path: '资料' }],
        bookmarks: [{ id: 'article', title: '现有收藏', folderId: 'folder' }],
        embedding: { profileId: 'embedding', model: 'test-model', spaceKey: 'embed-profile@1' }
      }
    });
    expect(JSON.stringify(configured)).not.toContain('never-export-this-test-key');
    expect(JSON.stringify(configured)).not.toContain('apiKey');
    expect(embed).not.toHaveBeenCalled();
  });

  it('queues scope and explicit captures once through real tasks, then cancels the requested job', async () => {
    const { manager, settings, capture, tasks, writes } = setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'] });
    const queued = await manager.handle({ action: 'capture-scope' }, sender);
    expect(queued).toMatchObject({ ok: true, status: { jobs: [{ type: 'knowledge-capture', state: 'queued', bookmarkId: 'article' }] } });
    expect(await manager.handle({ action: 'capture', bookmarkIds: ['article'] }, sender)).toMatchObject({ ok: true });
    const jobs = await tasks.listByState(['queued']);
    expect(jobs).toHaveLength(1);
    expect(await manager.handle({ action: 'cancel', taskId: jobs[0]!.id }, sender))
      .toMatchObject({ ok: true, status: { jobs: [{ state: 'cancelled' }] } });
    expect(capture).not.toHaveBeenCalled();
    expect(writes.every(write => write.mock.calls.length === 0)).toBe(true);
  });

  it('queues indexing and clears only vectors with real repository data', async () => {
    const { manager, settings, repository, embedding } = setup();
    const embed = vi.fn();
    embedding.mockResolvedValue({
      profileId: 'embedding', model: 'test-model', endpoint: 'https://embedding.example/v1',
      spaceKey: 'embed-profile@1', embed
    });
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'article', url: 'https://example.com/article', title: '正文快照标题',
      text: '仅用于真实仓储管理集成测试的正文。', capturedAt: 1735689600000, truncated: false
    }, DEFAULT_KNOWLEDGE_SETTINGS.maxBytes);
    const chunks = await repository.chunks('article');
    await repository.saveVectors('article', document.version, 'embed-profile@1', chunks.map(chunk => ({
      chunkId: chunk.id, vector: [1, 0, 0]
    })));
    expect(await manager.handle({ action: 'index', bookmarkIds: ['article'] }, sender))
      .toMatchObject({ ok: true, status: { jobs: [{ type: 'knowledge-embed', state: 'queued' }] } });
    expect(await manager.handle({ action: 'clear-index' }, sender)).toMatchObject({
      ok: true,
      status: { documents: [{ title: '正文快照标题', vectors: 0, indexState: 'keyword' }], jobs: [{ state: 'cancelled' }] }
    });
    expect(await repository.get('article')).toMatchObject({ text: document.text });
    expect(await repository.vectors('embed-profile@1', ['article'])).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it('exports, removes, restores and clears only knowledge bodies while preserving bookmarks', async () => {
    const { manager, settings, repository, nodes, writes } = setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'] });
    await repository.put({
      bookmarkId: 'article', url: 'https://example.com/article', title: '快照标题',
      text: '原始正文。', capturedAt: 1735689600000, truncated: false
    }, DEFAULT_KNOWLEDGE_SETTINGS.maxBytes);
    const exported = await manager.handle({ action: 'export', bookmarkIds: ['article'] }, sender);
    expect(exported).toMatchObject({ ok: true, backup: { format: 'siftmark-knowledge', version: 1, documents: [{ text: '原始正文。' }] } });
    if (!exported.ok || !exported.backup) throw new Error('Expected real body backup');
    expect(Object.keys(exported.backup).sort()).toEqual(['checksum', 'documents', 'exportedAt', 'format', 'version']);
    expect(await manager.handle({ action: 'remove', bookmarkId: 'article' }, sender))
      .toMatchObject({ ok: true, status: { documents: [] } });
    expect(await manager.handle({ action: 'restore', backup: exported.backup }, sender))
      .toMatchObject({ ok: true, restored: 1, skipped: 0, status: { documents: [{ bookmarkId: 'article' }] } });
    expect(await manager.handle({ action: 'clear' }, sender)).toMatchObject({ ok: true, status: { documents: [], bytes: 0 } });
    nodes.find(node => node.id === 'article')!.url = 'https://example.com/changed';
    expect(await manager.handle({ action: 'restore', backup: exported.backup }, sender))
      .toMatchObject({ ok: true, restored: 0, skipped: 1, status: { documents: [] } });
    expect(nodes).toHaveLength(2);
    expect(writes.every(write => write.mock.calls.length === 0)).toBe(true);
  });

  it('rejects scope capture above 200 explicitly without silently queuing a subset', async () => {
    const { manager, settings, nodes, tasks, capture } = setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'] });
    nodes.push(...Array.from({ length: 200 }, (_, index) => ({
      id: `extra-${index}`, parentId: 'folder', index: index + 1,
      title: `额外收藏 ${index}`, url: `https://example.com/extra/${index}`
    })));
    expect(await manager.handle({ action: 'capture-scope' }, sender))
      .toMatchObject({ ok: false, error: expect.stringContaining('200') });
    expect(await tasks.listByState(['queued', 'running'])).toEqual([]);
    expect(capture).not.toHaveBeenCalled();
  });
});

function setup() {
  const database = openSiftmarkDatabase(`knowledge-management-${crypto.randomUUID()}`);
  databases.push(database);
  const values: Record<string, unknown> = {};
  const settings = new ChromeKnowledgeSettingsRepository({
    get: async key => ({ [key]: values[key] }),
    set: async items => { Object.assign(values, items); }
  });
  const capture = vi.fn().mockRejectedValue(new Error('Unexpected page capture'));
  const embedding = vi.fn().mockResolvedValue(null);
  const repository = new KnowledgeRepository(database);
  const tasks = new DexieTaskRepository(database);
  const nodes: BookmarkNode[] = [
    { id: 'folder', parentId: 'root', index: 0, title: '资料' },
    { id: 'article', parentId: 'folder', index: 0, title: '现有收藏', url: 'https://example.com/article' }
  ];
  const writes = Array.from({ length: 4 }, () => vi.fn().mockRejectedValue(new Error('Unexpected bookmark write')));
  const service = new KnowledgeService({
    repository, settings, tasks, capturePage: capture, embedding,
    bookmarks: {
      get: async id => nodes.find(node => node.id === id) ?? null,
      getTree: async () => nodes.map(node => ({ ...node })),
      create: writes[0]!, update: writes[1]!, move: writes[2]!, remove: writes[3]!
    }
  });
  const manager = new KnowledgeManagementService({
    service, extensionId: sender.id, optionsUrl: sender.url
  });
  return { manager, service, capture, embedding, database, repository, settings, tasks, nodes, writes };
}
