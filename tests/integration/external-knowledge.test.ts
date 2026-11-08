// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, expect, it } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { ChromeKnowledgeSettingsRepository, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { KnowledgeService } from '../../src/knowledge/service';
import { ExternalApplicationService } from '../../src/external/application-service';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import { DexieTaskRepository } from '../../src/tasks/task-repository';

const names: string[] = [];
afterEach(async () => { for (const name of names.splice(0)) await Dexie.delete(name); });

it('reads original citations independently of metadata availability and rechecks moved folders and revoked clients', async () => {
  const name = `external-knowledge-${crypto.randomUUID()}`;
  names.push(name);
  const database = openSiftmarkDatabase(name);
  const nodes = [
    { id: 'work', parentId: '0', index: 0, title: '工作' },
    { id: 'private', parentId: '0', index: 1, title: '私人' },
    { id: 'guide', parentId: 'work', index: 0, title: '指南', url: 'https://example.com/guide' },
    { id: 'secret', parentId: 'private', index: 0, title: '秘密', url: 'https://example.com/private' }
  ];
  const bookmarks: BookmarkRepository = {
    get: async id => nodes.find(node => node.id === id) ?? null,
    getTree: async () => structuredClone(nodes),
    create: async () => { throw new Error('Unexpected write'); },
    update: async () => { throw new Error('Unexpected write'); },
    move: async () => { throw new Error('Unexpected write'); },
    remove: async () => { throw new Error('Unexpected write'); }
  };
  const values: Record<string, unknown> = {};
  const storage = {
    get: async (key: string) => ({ [key]: values[key] }),
    set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
  };
  const repository = new KnowledgeRepository(database);
  const settings = new ChromeKnowledgeSettingsRepository(storage);
  await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work', 'private'] });
  for (const id of ['guide', 'secret']) {
    const node = nodes.find(row => row.id === id)!;
    await repository.put({
      bookmarkId: id, title: node.title, url: node.url!, capturedAt: 1, truncated: false,
      text: id === 'guide' ? '原文介绍类型收窄与控制流分析。' : '私人正文也提到类型收窄，但不能外泄。'
    }, 1_048_576);
  }
  let useEmbedding = false;
  const knowledge = new KnowledgeService({
    repository, settings, bookmarks, tasks: new DexieTaskRepository(database),
    capturePage: async () => { throw new Error('Unexpected capture'); },
    embedding: async () => useEmbedding ? {
      profileId: 'embedding', endpoint: 'https://model.example.com', model: 'test', spaceKey: 'space',
      embed: async () => {
        nodes.find(node => node.id === 'guide')!.parentId = 'private';
        return [[1, 0]];
      }
    } : null
  });
  let metadataAvailable = true;
  const application = new ExternalApplicationService({
    storage, knowledge, loadNodes: () => bookmarks.getTree(),
    loadLibrary: async () => {
      if (!metadataAvailable) throw new Error('Metadata unavailable');
      return { nodes: await bookmarks.getTree(), metadata: [] };
    }
  });
  await application.configure({ enabled: true, profileName: '浏览器' });
  const client = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: false });
  metadataAvailable = false;
  try {
    const result = await application.execute(client, {
      tool: 'siftmark_search_knowledge', input: { text: '类型收窄' }
    });
    expect(result).toMatchObject({ ok: true, data: { mode: 'keyword', results: [{ bookmarkId: 'guide', source: 'original' }] } });
    expect(JSON.stringify(result)).not.toContain('私人正文');
    const secretChunk = (await repository.chunks('secret'))[0]!;
    expect(await application.execute(client, {
      tool: 'siftmark_get_knowledge_chunk', input: { chunkId: secretChunk.id }
    })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    useEmbedding = true;
    await settings.save({ ...await settings.get(), allowModelContent: true });
    const document = (await repository.get('guide'))!;
    const chunk = (await repository.chunks('guide'))[0]!;
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk.id, vector: [1, 0] }]);
    expect(await application.execute(client, {
      tool: '_knowledge_prepare', input: { text: '类型收窄' }
    })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await application.revoke(client.clientId);
    expect(await application.execute(client, {
      tool: 'siftmark_search_knowledge', input: { text: '类型收窄' }
    })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  } finally {
    database.close();
  }
});
