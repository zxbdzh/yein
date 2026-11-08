import type { ChromeBookmarkApi } from '../../src/platform/chrome/chrome-types';
import { ChromeBookmarkRepository } from '../../src/platform/chrome/bookmarks-adapter';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalNativeBridge } from '../../src/external/native-bridge';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { KnowledgeService } from '../../src/knowledge/service';
import { ChromeKnowledgeSettingsRepository, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { DexieMetadataRepository } from '../../src/storage/metadata-repository';
import { chunkKnowledgeText } from '../../src/knowledge/chunk-text';
import type { KnowledgeChunk, KnowledgeDocument, KnowledgeVector } from '../../src/knowledge/types';
import type { BookmarkMetadata } from '../../src/storage/types';

const configuration = Object.freeze({
  documents: 10_000, chunksPerDocument: 10, dimensions: 384, seed: 0x51f7a11,
  spaceKey: 'pipeline-controlled-384-v1'
});
const database = openSiftmarkDatabase('siftmark-pipeline-benchmark');
const repository = new KnowledgeRepository(database);
const settings = new ChromeKnowledgeSettingsRepository(chrome.storage.local);
const bookmarks = new ChromeBookmarkRepository(chrome.bookmarks as unknown as ChromeBookmarkApi);
const metadata = new DexieMetadataRepository(database);
const timing = { bookmarkCalls: 0, bookmarkMs: 0, metadataCalls: 0, metadataMs: 0, deltaCalls: 0, deltaMs: 0 };
const getTree = bookmarks.getTree.bind(bookmarks);
bookmarks.getTree = async () => {
  const started = performance.now();
  try { return await getTree(); }
  finally { timing.bookmarkCalls++; timing.bookmarkMs += performance.now() - started; }
};
const queryVector = Array.from({ length: configuration.dimensions }, (_, index) => index === 0 ? 1 : 0);
const knowledge = new KnowledgeService({
  repository, settings, bookmarks, tasks: new DexieTaskRepository(database),
  capturePage: async () => { throw new Error('采集不属于已建索引查询基准'); },
  embedding: async () => ({
    profileId: 'controlled', spaceKey: configuration.spaceKey,
    endpoint: 'https://controlled.invalid', model: 'deterministic-no-network',
    embed: async () => [queryVector]
  })
});
const application = new ExternalApplicationService({
  storage: chrome.storage.local, knowledge,
  loadNodes: () => bookmarks.getTree(),
  loadLibrary: async () => {
    const nodes = await bookmarks.getTree();
    const started = performance.now();
    try { return { nodes, metadata: await metadata.list() }; }
    finally { timing.metadataCalls++; timing.metadataMs += performance.now() - started; }
  }
});
const delta = knowledge.delta.bind(knowledge);
knowledge.delta = async (...parameters) => {
  const started = performance.now();
  try { return await delta(...parameters); }
  finally { timing.deltaCalls++; timing.deltaMs += performance.now() - started; }
};
const listeners = new Set<(message: unknown) => void>();
const globals = globalThis as typeof globalThis & {
  __pipelineNativePost?: (message: unknown) => Promise<void>;
  __pipelineBenchmark?: unknown;
};
const bridge = new ExternalNativeBridge({
  application,
  connect: () => ({
    postMessage: message => { void globals.__pipelineNativePost?.(message); },
    disconnect: () => undefined,
    onMessage: { addListener: listener => { listeners.add(listener); } },
    onDisconnect: { addListener: () => undefined }
  }),
  retry: async () => undefined, clearRetry: async () => undefined
});

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

async function seed() {
  const started = performance.now();
  const tree = await chrome.bookmarks.getTree();
  const root = tree[0]?.children?.find(node => !node.url);
  if (!root) throw new Error('Missing temporary native bookmark root');
  const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'Pipeline benchmark' });
  const ids: string[] = [];
  const next = random(configuration.seed);
  let totalBytes = 0;
  let revision = 0;
  // 只向临时 profile 写合成资料；批量导入跳过采集和模型耗时，查询仍走真实生产实现。
  for (let offset = 0; offset < configuration.documents; offset += 100) {
    const count = Math.min(100, configuration.documents - offset);
    const created = await Promise.all(Array.from({ length: count }, (_, index) => {
      const ordinal = offset + index;
      return chrome.bookmarks.create({
        parentId: folder.id, title: `离线资料 reference-${ordinal}`,
        url: `https://pipeline.example.com/${ordinal}`
      });
    }));
    ids.push(...created.map(node => node.id));
    const documents: KnowledgeDocument[] = [];
    const chunks: KnowledgeChunk[] = [];
    const vectors: KnowledgeVector[] = [];
    const metadataRows: BookmarkMetadata[] = [];
    for (const [index, node] of created.entries()) {
      const ordinal = offset + index;
      const prefix = ordinal === 0 ? 'pipelinesentinel 类型收窄 ' : `reference-${ordinal} `;
      const text = prefix + ('deterministic offline knowledge fixture 中英文资料 '.repeat(220)).slice(0, 8100 - prefix.length);
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      const version = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const document: KnowledgeDocument = {
        bookmarkId: node.id, title: node.title, url: node.url!, text, version,
        capturedAt: 1, updatedAt: 1, bytes: new TextEncoder().encode(text).length,
        truncated: false, extractionVersion: 1
      };
      const pieces = chunkKnowledgeText(node.id, text, version);
      if (pieces.length !== configuration.chunksPerDocument) throw new Error('Unexpected fixture chunk count');
      documents.push(document);
      chunks.push(...pieces);
      totalBytes += document.bytes;
      for (const chunk of pieces) {
        const vector = Array.from({ length: configuration.dimensions }, () => next() * 2 - 1);
        if (ordinal === 0 && chunk.ordinal === 0) vector.splice(0, vector.length, ...queryVector);
        vectors.push({
          id: `${configuration.spaceKey}:${chunk.id}`, chunkId: chunk.id, bookmarkId: node.id,
          documentVersion: version, spaceKey: configuration.spaceKey,
          dimensions: configuration.dimensions, vector, revision: ++revision
        });
      }
      metadataRows.push({
        bookmarkId: node.id, summary: prefix, tags: ['offline'], note: '', confidence: 'high',
        reason: '', health: 'unchecked', updatedAt: 1
      });
    }
    await database.transaction('rw', [
      database.knowledgeDocuments, database.knowledgeChunks, database.knowledgeVectors, database.bookmarkMetadata
    ], async () => {
      await database.knowledgeDocuments.bulkPut(documents);
      await database.knowledgeChunks.bulkPut(chunks);
      await database.knowledgeVectors.bulkPut(vectors);
      await database.bookmarkMetadata.bulkPut(metadataRows);
    });
  }
  await database.knowledgeState.put({ id: 'state', epoch: crypto.randomUUID(), bytes: totalBytes, revision });
  await settings.save({
    ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: [folder.id], allowModelContent: true,
    maxBytes: 512 * 1024 * 1024
  });
  await application.configure({ enabled: true, profileName: 'isolated-pipeline-benchmark' });
  const credentials = await application.pair({
    name: 'controlled-sdk-benchmark', folderIds: [folder.id], includeNotes: false
  });
  const counts = {
    documents: await database.knowledgeDocuments.count(),
    chunks: await database.knowledgeChunks.count(), vectors: await database.knowledgeVectors.count(),
    bookmarks: (await bookmarks.getTree()).filter(node => !!node.url).length
  };
  if (counts.documents !== configuration.documents || counts.chunks !== 100_000 ||
      counts.vectors !== 100_000 || counts.bookmarks !== configuration.documents) throw new Error('Incomplete scale fixture');
  return { credentials, counts, seedMs: performance.now() - started, totalBytes, sentinelId: ids[0] };
}

globals.__pipelineBenchmark = {
  configuration, seed,
  timing: () => ({ ...timing }),
  reopenFixture: async () => {
    const nodes = await bookmarks.getTree();
    const sentinel = nodes.find(node => node.url === 'https://pipeline.example.com/0');
    if (!sentinel?.parentId) throw new Error('Missing completed scale fixture');
    return {
      sentinelId: sentinel.id,
      credentials: await application.pair({
        name: 'controlled-sdk-benchmark', folderIds: [sentinel.parentId], includeNotes: false
      })
    };
  },
  receive: (message: unknown) => { for (const listener of listeners) listener(message); },
  connect: () => bridge.refresh(),
  status: () => bridge.status(),
  deleteOneDocument: async () => {
    const node = (await bookmarks.getTree()).find(node => node.url === 'https://pipeline.example.com/1');
    if (!node) throw new Error('Missing incremental fixture');
    return repository.remove(node.id);
  },
  counts: async () => ({
    documents: await database.knowledgeDocuments.count(), chunks: await database.knowledgeChunks.count(),
    vectors: await database.knowledgeVectors.count()
  }),
  close: () => database.close()
};
