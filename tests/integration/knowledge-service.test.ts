// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import type { BookmarkNode } from '../../src/bookmarks/types';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { TaskRunner } from '../../src/tasks/task-runner';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { ChromeKnowledgeSettingsRepository, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { KnowledgeService } from '../../src/knowledge/service';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) { database.close(); await Dexie.delete(database.name); }
});

async function setup() {
  const database = openSiftmarkDatabase(`knowledge-${crypto.randomUUID()}`);
  databases.push(database);
  const nodes: BookmarkNode[] = [
    { id: 'work', parentId: '0', index: 0, title: '工作' },
    { id: 'private', parentId: '0', index: 1, title: '私人' },
    { id: 'guide', parentId: 'work', index: 0, title: '类型指南', url: 'https://example.com/guide' },
    { id: 'secret', parentId: 'private', index: 0, title: '私人', url: 'https://example.com/private' }
  ];
  const bookmarks: BookmarkRepository = {
    get: async id => structuredClone(nodes.find(row => row.id === id) ?? null),
    getTree: async () => structuredClone(nodes),
    create: async () => { throw new Error('Unexpected bookmark write'); },
    update: async () => { throw new Error('Unexpected bookmark write'); },
    move: async () => { throw new Error('Unexpected bookmark write'); },
    remove: async () => { throw new Error('Unexpected bookmark write'); }
  };
  const values: Record<string, unknown> = {};
  const controls: { beforeRead?: () => Promise<void>; selected?: () => Promise<void> } = {};
  const settings = new ChromeKnowledgeSettingsRepository({
    get: async key => {
      await controls.beforeRead?.();
      return { [key]: values[key] };
    },
    set: async items => { Object.assign(values, items); }
  });
  const repository = new KnowledgeRepository(database);
  const tasks = new DexieTaskRepository(database);
  const capture = vi.fn().mockResolvedValue({
    title: '类型指南', canonicalUrl: 'https://example.com/guide',
    text: 'TypeScript 使用控制流分析进行类型收窄。\n\n它可以提前发现字符串和数字混用的错误。',
    description: '', keywords: [], language: 'zh', truncated: false,
    policy: { body: 'allowed', screenshot: 'allowed' }
  });
  const embed = vi.fn().mockImplementation(async (texts: string[]) => texts.map(() => [1, 0, 0]));
  const service = new KnowledgeService({
    repository, settings, bookmarks, tasks, capturePage: capture,
    embedding: async () => {
      const selected = {
      spaceKey: 'embed-profile@1', profileId: 'embedding', endpoint: 'https://model.example.com/v1',
      model: 'test-embed', embed
      };
      await controls.selected?.();
      return selected;
    }
  });
  const runner = new TaskRunner(tasks);
  runner.register('knowledge-capture', context => service.runCapture(context));
  runner.register('knowledge-embed', context => service.runEmbed(context));
  return { service, repository, settings, nodes, tasks, runner, capture, embed, database, controls, bookmarks };
}

describe('knowledge service', () => {
  it('resumes a verified revision in a new search session without exposing earlier pages or another client', async () => {
    const { service, repository, settings } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', title: '长文', url: 'https://example.com/guide',
      text: 'a'.repeat(200_000), capturedAt: 1, truncated: false
    }, 1_048_576);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const legacy = await service.prepare('a', ['work'], 'client', async () => true);
    expect(legacy).not.toHaveProperty('resumable');
    const first = await service.prepare('a', ['work'], 'client', async () => true, 10, true);
    expect(first.resumable).toBe(true);
    const page = await service.delta(String(first.searchId), 'client', 0, undefined, undefined, {});
    expect(page.checkpoint).toEqual({ afterRevision: expect.any(Number), complete: false });
    expect(page.upserts).toHaveLength(100);
    const next = await service.prepare('a', ['work'], 'client', async () => true);
    const remainder = await service.delta(
      String(next.searchId), 'client', 0, undefined, undefined, { afterRevision: page.checkpoint!.afterRevision }
    );
    expect(remainder.upserts.some(row => page.upserts.some(previous => previous.id === row.id))).toBe(false);
    await expect(service.delta(String(next.searchId), 'other-client', 0, undefined, undefined, {
      afterRevision: page.checkpoint!.afterRevision
    })).rejects.toThrow();
    await settings.save({ ...await settings.get(), allowModelContent: false });
    await expect(service.delta(String(next.searchId), 'client', 0, undefined, undefined, {
      afterRevision: page.checkpoint!.afterRevision
    })).rejects.toThrow();
  });

  it('reuses a freshly authorized directory snapshot and still rejects a later move out of scope', async () => {
    const { service, settings, repository, nodes, bookmarks } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: '类型收窄', capturedAt: 1, truncated: false
    }, 200_000);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const authorized = async () => ({ nodes: structuredClone(nodes) });
    const prepared = await service.prepare('类型', ['work'], 'client', authorized);
    const read = vi.spyOn(bookmarks, 'getTree').mockRejectedValue(new Error('Duplicate directory read unavailable'));
    const page = await service.delta(String(prepared.searchId), 'client', 0);
    expect(page.upserts).toHaveLength(1);
    nodes.find(node => node.id === 'guide')!.parentId = 'private';
    await expect(service.delta(String(prepared.searchId), 'client', 0)).rejects.toThrow();
    read.mockRestore();
  });

  it('negotiates compact pages carrying at least 400 384-dimensional vectors inside one native frame', async () => {
    const { service, repository, settings, nodes, embed } = await setup();
    const vector = Array.from({ length: 384 }, (_, index) => index === 0 ? 1 : 0);
    embed.mockImplementation(async (texts: string[]) => texts.map(() => vector));
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    for (const id of ['guide', 'second', 'third']) {
      if (id !== 'guide') nodes.push({
        id, parentId: 'work', index: 1, title: id, url: `https://example.com/${id}`
      });
      const document = await repository.put({
        bookmarkId: id, title: id, url: id === 'guide' ? 'https://example.com/guide' : `https://example.com/${id}`,
        text: 'a'.repeat(200_000), capturedAt: 1, truncated: false
      }, 1_048_576);
      await repository.saveVectors(id, document.version, 'embed-profile@1',
        (await repository.chunks(id)).map(chunk => ({ chunkId: chunk.id, vector })));
    }
    const prepared = await service.prepare('semantic question', ['work'], 'client', async () => true);
    expect(prepared.vectorEncoding).toBe('float32-base64');
    const page = await service.delta(String(prepared.searchId), 'client', 0, undefined, 'float32-base64');
    expect(page).toMatchObject({ vectorEncoding: 'float32-base64' });
    expect(page.upserts.length).toBeGreaterThanOrEqual(400);
    expect(new TextEncoder().encode(JSON.stringify({ kind: 'result', result: { ok: true, data: page } })).length)
      .toBeLessThan(1_048_576);
    expect(page.upserts[0]!.vector).toEqual(expect.any(String));
    expect(page.cursor).not.toBeNull();
  });

  it('validates page document versions in one batch instead of a separate read per document', async () => {
    const { service, settings, repository, nodes } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    for (const id of ['guide', 'second']) {
      if (id === 'second') nodes.push({
        id, parentId: 'work', index: 1, title: id, url: 'https://example.com/second'
      });
      const document = await repository.put({
        bookmarkId: id, url: `https://example.com/${id}`, title: id,
        text: '类型收窄', capturedAt: 1, truncated: false
      }, 200_000);
      await repository.saveVectors(id, document.version, 'embed-profile@1',
        (await repository.chunks(id)).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    }
    const prepared = await service.prepare('类型', ['work'], 'client', async () => true);
    const read = vi.spyOn(repository, 'get').mockRejectedValue(new Error('Individual read budget exhausted'));
    const page = await service.delta(String(prepared.searchId), 'client', 0);
    expect(page.upserts).toHaveLength(2);
    read.mockRestore();
  });

  it('prepares a semantic search within a single-vector read budget', async () => {
    const { service, settings, repository, database } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(18_000), capturedAt: 1, truncated: false
    }, 100_000);
    await repository.saveVectors('guide', document.version, 'a-historical-space',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [0, 1, 0] })));
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    let readCount = 0;
    database.knowledgeVectors.hook('reading', row => {
      readCount++;
      return row;
    });

    expect(await service.prepare('unmatched', ['guide'], 'client', async () => true))
      .toMatchObject({ available: true, dimensions: 3, queryVector: [1, 0, 0] });
    expect(readCount).toBe(1);
  });

  it('does not deserialize historical embedding spaces just to determine the current dimensions', async () => {
    const { service, settings, repository } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(18_000), capturedAt: 1, truncated: false
    }, 100_000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'a-historical-space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [0, 1, 0] })));
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const openCursor = IDBIndex.prototype.openCursor;
    let vectorReads = 0;
    vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function(this: IDBIndex, ...args) {
      const request = openCursor.apply(this, args);
      if (this.objectStore.name === 'knowledgeVectors') {
        request.addEventListener('success', () => {
          if (request.result) vectorReads++;
        });
      }
      return request;
    });

    expect(await service.prepare('unmatched', ['guide'], 'client', async () => true))
      .toMatchObject({ available: true, dimensions: 3 });
    expect(vectorReads).toBeLessThanOrEqual(1);
  });

  it('resolves up to one hundred supplied vector IDs without reading unrelated vectors', async () => {
    const { service, settings, repository, database } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(170_000), capturedAt: 1, truncated: false
    }, 200_000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const prepared = await service.prepare('unmatched', ['guide'], 'client', async () => true);
    const hits = chunks.slice(0, 100).map(chunk => ({ id: `embed-profile@1:${chunk.id}`, score: 1 }));
    const readIds: string[] = [];
    database.knowledgeVectors.hook('reading', row => {
      if (row) readIds.push(row.id);
      return row;
    });

    const result = await service.resolve(String(prepared.searchId), 'client', hits);

    expect(result.results).toHaveLength(10);
    expect(result.results.every(hit => hit.bookmarkId === 'guide' && hit.source === 'original')).toBe(true);
    expect(readIds.length).toBeLessThanOrEqual(100);
    expect(readIds.every(id => hits.some(hit => hit.id === id))).toBe(true);
  });

  it('pages the complete authorized index without rescanning unrelated bodies or shrinking 384-dimensional pages to five', async () => {
    const { service, settings, repository, database, embed } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    for (let index = 0; index < 10; index++) {
      await repository.put({
        bookmarkId: `unrelated-${index}`, url: `https://private.example/${index}`, title: '私人',
        text: '私人正文', capturedAt: 1, truncated: false
      }, 200_000);
    }
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(170_000), capturedAt: 1, truncated: false
    }, 200_000);
    const chunks = await repository.chunks('guide');
    const vector = Array.from({ length: 384 }, () => -1.0000000000000002e-6);
    embed.mockResolvedValue([vector]);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      chunks.map(chunk => ({ chunkId: chunk.id, vector })));
    const prepared = await service.prepare('unmatched', ['guide'], 'client', async () => true);
    const readIds: string[] = [];
    database.knowledgeDocuments.hook('reading', row => {
      if (row) readIds.push(row.bookmarkId);
      return row;
    });
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.delta(String(prepared.searchId), 'client', 0, cursor);
      if (!cursor) expect(page.upserts.length).toBeGreaterThanOrEqual(20);
      expect(Buffer.byteLength(JSON.stringify({ id: crypto.randomUUID(), version: 1, result: {
        ok: true, data: page
      } }), 'utf8')).toBeLessThan(1_048_576);
      ids.push(...page.upserts.map(row => row.id));
      cursor = page.cursor ?? undefined;
    } while (cursor);

    expect(ids).toEqual(chunks.map(chunk => `embed-profile@1:${chunk.id}`));
    expect(new Set(ids).size).toBe(ids.length);
    expect(readIds.every(id => id === 'guide')).toBe(true);
    expect(readIds.length).toBeLessThanOrEqual(1);
  });

  it('uses the native byte budget for worst-case 4096-dimensional pages and never loses or repeats a vector', async () => {
    const { service, settings, repository, embed } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(18_000), capturedAt: 1, truncated: false
    }, 100_000);
    const chunks = await repository.chunks('guide');
    const vector = Array.from({ length: 4096 }, () => -1.0000000000000002e-6);
    embed.mockResolvedValue([vector]);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      chunks.map(chunk => ({ chunkId: chunk.id, vector })));
    const prepared = await service.prepare('unmatched', ['guide'], 'client', async () => true);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.delta(String(prepared.searchId), 'client', 0, cursor);
      if (!cursor) expect(page.upserts).toHaveLength(9);
      expect(Buffer.byteLength(JSON.stringify({ id: crypto.randomUUID(), version: 1, result: {
        ok: true, data: page
      } }) + '\n', 'utf8')).toBeLessThan(1_048_576);
      ids.push(...page.upserts.map(row => row.id));
      cursor = page.cursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(chunks.map(chunk => `embed-profile@1:${chunk.id}`));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(['body', 'permission', 'folder', 'url', 'epoch'])(
    'rejects a page if %s changes while the client authorization check is pending',
    async change => {
      const { service, settings, repository, nodes } = await setup();
      await settings.save({
        ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
      });
      const input = {
        bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
        text: 'x'.repeat(100_000), capturedAt: 1, truncated: false
      };
      const document = await repository.put(input, 200_000);
      const chunks = await repository.chunks('guide');
      await repository.saveVectors('guide', document.version, 'embed-profile@1',
        chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
      let changeDuringAuthorization = false;
      const prepared = await service.prepare('unmatched', ['guide'], 'client', async () => {
        if (changeDuringAuthorization) {
          changeDuringAuthorization = false;
          if (change === 'body') await repository.put({ ...input, text: '新的正文' }, 200_000);
          if (change === 'permission') await settings.save({ ...await settings.get(), allowModelContent: false });
          if (change === 'folder') nodes.find(node => node.id === 'guide')!.parentId = 'private';
          if (change === 'url') nodes.find(node => node.id === 'guide')!.url = 'https://example.com/changed';
          if (change === 'epoch') await repository.clearIndex();
        }
        return true;
      });
      const first = await service.delta(String(prepared.searchId), 'client', 0);
      expect(first.cursor).toEqual(expect.any(String));
      changeDuringAuthorization = true;

      await expect(service.delta(String(prepared.searchId), 'client', 0, first.cursor!)).rejects.toThrow();
    }
  );

  it.each(['before_embedding', 'after_embedding'])(
    'rejects prepare when content permission is revoked during authorization %s',
    async phase => {
      const { service, settings, repository, embed } = await setup();
      await settings.save({
        ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
      });
      const document = await repository.put({
        bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
        text: 'TypeScript', capturedAt: 1, truncated: false
      }, 100_000);
      await repository.saveVectors('guide', document.version, 'embed-profile@1',
        (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
      let checks = 0;
      const authorized = async () => {
        checks++;
        if ((phase === 'before_embedding' && checks === 2) ||
            (phase === 'after_embedding' && embed.mock.calls.length > 0)) {
          await settings.save({ ...await settings.get(), allowModelContent: false });
        }
        return true;
      };

      await expect(service.prepare('unmatched', ['guide'], 'client', authorized)).rejects.toThrow('scope_changed');
      expect(embed).toHaveBeenCalledTimes(phase === 'before_embedding' ? 0 : 1);
    }
  );

  it('binds cursors to their search, client and starting revision and honors subsequent client revocation', async () => {
    const { service, settings, repository } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const document = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'x'.repeat(100_000), capturedAt: 1, truncated: false
    }, 200_000);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    let authorized = true;
    const first = await service.prepare('unmatched', ['guide'], 'client', async () => authorized);
    const second = await service.prepare('unmatched', ['guide'], 'other', async () => true);
    const page = await service.delta(String(first.searchId), 'client', 0);
    expect(page.cursor).toEqual(expect.any(String));

    await expect(service.delta(String(first.searchId), 'other', 0, page.cursor!)).rejects.toThrow('search_expired');
    await expect(service.delta(String(second.searchId), 'other', 0, page.cursor!)).rejects.toThrow('invalid_cursor');
    await expect(service.delta(String(first.searchId), 'client', 1, page.cursor!)).rejects.toThrow('invalid_cursor');
    await expect(service.delta(String(first.searchId), 'client', 0, 'forged')).rejects.toThrow('invalid_cursor');
    authorized = false;
    await expect(service.delta(String(first.searchId), 'client', 0, page.cursor!)).rejects.toThrow('scope_changed');
  });

  it('rejects a page if the body revision changes while its scope digest is pending', async () => {
    const { service, settings, repository } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    const input = {
      bookmarkId: 'guide', url: 'https://example.com/guide', title: '指南',
      text: 'TypeScript', capturedAt: 1, truncated: false
    };
    const document = await repository.put(input, 100_000);
    await repository.saveVectors('guide', document.version, 'embed-profile@1',
      (await repository.chunks('guide')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const prepared = await service.prepare('unmatched', ['guide'], 'client', async () => true);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let changed = false;
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
      const result = await digest(...args);
      if (!changed) {
        changed = true;
        await repository.put({ ...input, text: '新的正文' }, 100_000);
      }
      return result;
    });

    await expect(service.delta(String(prepared.searchId), 'client', 0)).rejects.toThrow('scope_changed');
  });

  it('pauses and resumes a capture without creating a second task', async () => {
    const { service, settings, runner, capture, tasks } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    const [taskId] = await service.queueCapture(['guide']);
    await service.pauseTask(taskId!);
    await runner.runUntilIdle();
    expect(capture).not.toHaveBeenCalled();
    expect((await tasks.get(taskId!))?.state).toBe('paused');

    await service.resumeTask(taskId!);
    await runner.runUntilIdle();

    expect(capture).toHaveBeenCalledTimes(1);
    expect((await tasks.get(taskId!))?.state).toBe('succeeded');
  });

  it('coalesces concurrent requests for the same capture instead of fetching the page twice', async () => {
    const { service, settings, runner, capture } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });

    const [first, second] = await Promise.all([service.queueCapture(['guide']), service.queueCapture(['guide'])]);
    await runner.runUntilIdle();

    expect(second).toEqual(first);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it.each(['search', 'chunk'])('does not release %s results after knowledge permission is revoked during a body read', async action => {
    const { service, settings, runner, repository, database, controls } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const chunkId = (await repository.chunks('guide'))[0]!.id;
    let hooked = false;
    database.knowledgeChunks.hook('reading', value => {
      if (!hooked) {
        hooked = true;
        controls.beforeRead = async () => {
          controls.beforeRead = undefined;
          await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS });
        };
      }
      return value;
    });
    await expect(action === 'search' ? service.search('类型收窄', ['guide']) : service.getChunk(chunkId, ['guide']))
      .rejects.toThrow();
  });

  it('does not query a previously selected model after its body permission is removed', async () => {
    const { service, settings, runner, embed, controls } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const calls = embed.mock.calls.length;
    controls.selected = async () => {
      controls.selected = undefined;
      await settings.save({ ...await settings.get(), allowModelContent: false });
    };

    await service.prepare('类型收窄', ['guide'], 'client', async () => true).catch(() => undefined);

    expect(embed).toHaveBeenCalledTimes(calls);
  });

  it('does not commit a capture after deletion finishes while its content hash is being computed', async () => {
    const { service, settings, repository, runner } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let started!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, input) => {
      started();
      await new Promise<void>(resolve => { release = resolve; });
      return digest(algorithm, input);
    });
    await service.queueCapture(['guide']);
    const pending = runner.runUntilIdle();
    await waiting;
    await service.remove('guide');
    release();
    await pending;

    expect(await repository.get('guide')).toBeUndefined();
  });

  it('does not attach old lexical citations to a new session after the document was deleted', async () => {
    const { service, settings, repository, runner, nodes, controls } = await setup();
    nodes.push({ id: 'second', parentId: 'work', index: 1, title: '另一个正文', url: 'https://example.com/second' });
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const second = await repository.put({
      bookmarkId: 'second', url: 'https://example.com/second', title: '另一个正文',
      text: '与查询无关的另一篇正文。', capturedAt: 1, truncated: false
    }, 1_048_576);
    const chunk = (await repository.chunks('second'))[0]!;
    await repository.saveVectors('second', second.version, 'embed-profile@1', [{ chunkId: chunk.id, vector: [1, 0, 0] }]);
    controls.selected = async () => {
      controls.selected = undefined;
      await repository.remove('guide');
    };

    const prepared = await service.prepare('类型收窄', ['guide', 'second'], 'client', async () => true);
    expect(prepared.available).toBe(true);
    expect((await service.resolve(String(prepared.searchId), 'client', [])).results).toEqual([]);
  });

  it('refuses a body export exceeding the same document count accepted by restore', async () => {
    const { service, settings, database, nodes } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    const documents = Array.from({ length: 1001 }, (_, index) => {
      const id = `doc-${index}`;
      nodes.push({ id, parentId: 'work', index, title: '短正文', url: `https://example.com/${id}` });
      return {
        bookmarkId: id, title: '短正文', url: `https://example.com/${id}`, text: '短正文',
        version: 'a'.repeat(64), capturedAt: 1, updatedAt: 1, bytes: 9, truncated: false, extractionVersion: 1 as const
      };
    });
    await database.knowledgeDocuments.bulkPut(documents);

    await expect(service.exportBodies()).rejects.toThrow();
  });

  it('requires explicit enablement and a selected scope before collecting any body text', async () => {
    const { service, capture, repository } = await setup();

    await expect(service.queueCapture(['guide'])).rejects.toThrow();

    expect(capture).not.toHaveBeenCalled();
    expect(await repository.list()).toEqual([]);
  });

  it('captures only selected bookmarks and searches saved chunks with exact original citations', async () => {
    const { service, repository, settings, runner, capture, embed } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();

    const snapshot = await repository.get('guide');
    expect(snapshot).toMatchObject({
      title: '类型指南', url: 'https://example.com/guide', truncated: false, extractionVersion: 1
    });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(embed).not.toHaveBeenCalled();
    const results = await service.search('类型收窄', ['guide']);
    expect(results).toMatchObject({
      mode: 'keyword', results: [{
        bookmarkId: 'guide', title: '类型指南', url: 'https://example.com/guide',
        documentVersion: snapshot?.version, source: 'original', capturedAt: expect.any(Number),
        excerpt: expect.stringContaining('控制流分析')
      }]
    });
    const first = results.results[0]!;
    expect(snapshot?.text.slice(first.start, first.end)).toBe(first.excerpt);
    await expect(service.queueCapture(['secret'])).rejects.toThrow();
  });

  it('indexes body chunks only after model-content permission and never modifies the original text', async () => {
    const { service, settings, repository, runner, embed } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      allowModelContent: true, profileId: 'embedding'
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();

    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]?.[0]).toEqual([expect.stringContaining('控制流分析')]);
    const vectors = await repository.vectors('embed-profile@1', ['guide']);
    expect(vectors).toMatchObject([{ vector: [1, 0, 0], dimensions: 3 }]);
    expect(await service.status()).toMatchObject({
      documents: [{ indexState: 'indexed', chunks: 1, vectors: 1 }],
      bytes: expect.any(Number), embedding: { model: 'test-embed', profileId: 'embedding' }
    });
  });

  it('does not restore body text deleted while a capture is still in flight', async () => {
    const { service, settings, repository, runner, capture } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    let started!: () => void;
    let release!: (value: unknown) => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    capture.mockImplementation(() => {
      started();
      return new Promise(resolve => { release = resolve; });
    });
    await service.queueCapture(['guide']);
    const running = runner.runUntilIdle();
    await waiting;
    await service.remove('guide');
    release({
      title: '已删除的正文', canonicalUrl: 'https://example.com/guide', text: '不应恢复的旧正文',
      description: '', keywords: [], language: '', truncated: false,
      policy: { body: 'allowed', screenshot: 'allowed' }
    });
    await running;

    expect(await repository.get('guide')).toBeUndefined();
  });

  it('does not release content moved outside the knowledge scope or a changed source URL', async () => {
    const { service, settings, runner, nodes } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    nodes.find(node => node.id === 'guide')!.parentId = 'private';
    expect((await service.search('类型收窄', ['guide'])).results).toEqual([]);
    nodes.find(node => node.id === 'guide')!.parentId = 'work';
    nodes.find(node => node.id === 'guide')!.url = 'https://example.com/changed';
    expect((await service.search('类型收窄', ['guide'])).results).toEqual([]);
  });

  it('exports authorized vector deltas and revalidates citations after the native vector query', async () => {
    const { service, settings, runner, repository, nodes } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      allowModelContent: true, profileId: 'embedding'
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const prepared = await service.prepare('类型收窄', ['guide'], 'client', async () => true, 10);
    expect(prepared).toMatchObject({
      available: true, dimensions: 3, queryVector: [1, 0, 0], searchId: expect.any(String)
    });
    const delta = await service.delta(String(prepared.searchId), 'client', 0);
    expect(delta).toMatchObject({ upserts: [{ id: expect.any(String), vector: [1, 0, 0] }], cursor: null });
    const vectors = await repository.vectors('embed-profile@1', ['guide']);
    expect(await service.resolve(String(prepared.searchId), 'client', [{ id: vectors[0]!.id, score: 1 }]))
      .toMatchObject({ mode: 'hybrid', results: [{ bookmarkId: 'guide', source: 'original' }] });
    nodes.find(node => node.id === 'guide')!.parentId = 'private';
    await expect(service.resolve(String(prepared.searchId), 'client', [{ id: vectors[0]!.id, score: 1 }]))
      .rejects.toThrow();
  });

  it('backs up original bodies without vectors and restores only URLs already in the selected scope', async () => {
    const { service, settings, repository, runner } = await setup();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'] });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const backup = await service.exportBodies();
    expect(backup).toMatchObject({
      format: 'siftmark-knowledge', version: 1, checksum: expect.any(String),
      documents: [{ url: 'https://example.com/guide', text: expect.stringContaining('控制流分析') }]
    });
    expect(JSON.stringify(backup)).not.toContain('vector');
    await service.clear();
    expect(await repository.list()).toEqual([]);
    expect(await service.restoreBodies(backup)).toEqual({ restored: 1, skipped: 0 });
    expect(await repository.get('guide')).toMatchObject({ text: backup.documents[0]?.text });
    await expect(service.restoreBodies({
      ...backup, documents: [{ ...backup.documents[0], text: '被修改的内容' }]
    })).rejects.toThrow();
  });

  it('rechecks model-content permission immediately before query embedding', async () => {
    const { service, settings, runner, embed } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      allowModelContent: true, profileId: 'embedding'
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const count = embed.mock.calls.length;
    let permission = true;
    await expect(service.prepare('类型收窄', ['guide'], 'client', async () => {
      if (permission) { permission = false; return true; }
      return false;
    }, 10)).rejects.toThrow();
    expect(embed).toHaveBeenCalledTimes(count);
  });

  it('continues to serve saved originals after model access is disabled, without extra model calls', async () => {
    const { service, settings, runner, repository, embed } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      allowModelContent: true, profileId: 'embedding'
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const before = embed.mock.calls.length;
    await service.configure({ ...await settings.get(), allowModelContent: false });

    expect(await service.prepare('类型收窄', ['guide'], 'client', async () => true))
      .toEqual({ available: false });
    expect((await service.search('类型收窄', ['guide'])).results).toHaveLength(1);
    expect(embed).toHaveBeenCalledTimes(before);
    expect(await repository.get('guide')).toBeDefined();
  });

  it('deletes snapshots and vectors when a bookmark URL changes', async () => {
    const { service, settings, runner, repository, nodes } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    nodes.find(row => row.id === 'guide')!.url = 'https://example.com/updated';
    await service.reconcile();

    expect(await repository.get('guide')).toBeUndefined();
    expect(await repository.vectors('embed-profile@1', ['guide'])).toEqual([]);
  });

  it('does not delete a newly rebuilt vector with the same chunk identity in one sync page', async () => {
    const { repository } = await setup();
    const first = await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/first', title: '资料',
      text: '正文内容保持相同。', capturedAt: 1, truncated: false
    }, 1_048_576);
    const chunk = (await repository.chunks('guide'))[0]!;
    await repository.saveVectors('guide', first.version, 'space', [{ chunkId: chunk.id, vector: [1, 0] }]);
    await repository.put({
      bookmarkId: 'guide', url: 'https://example.com/second', title: '资料',
      text: first.text, capturedAt: 2, truncated: false
    }, 1_048_576);
    await repository.saveVectors('guide', first.version, 'space', [{ chunkId: chunk.id, vector: [0, 1] }]);
    const page = await repository.delta('space', 0, (await repository.state()).revision, ['guide']);

    expect(page.upserts).toMatchObject([{ vector: [0, 1] }]);
    expect(page.deletes).not.toContain(page.upserts[0]?.id);
  });

  it('rejects an old citation session after its source body changes before re-embedding', async () => {
    const { service, settings, runner, repository } = await setup();
    await settings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'], allowModelContent: true
    });
    await service.queueCapture(['guide']);
    await runner.runUntilIdle();
    const prepared = await service.prepare('类型收窄', ['guide'], 'client', async () => true);
    await repository.put({
      bookmarkId: 'guide', title: '新版', url: 'https://example.com/guide',
      text: '新内容与旧引用无关。', capturedAt: Date.now(), truncated: false
    }, 1_048_576);

    await expect(service.resolve(String(prepared.searchId), 'client', [])).rejects.toThrow();
  });
});
