// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it, vi } from 'vitest';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import type { BookmarkNode } from '../../src/bookmarks/types';
import type { KnowledgeHit } from '../../src/knowledge/service';
import type { SearchResult } from '../../src/search/types';
import { knowledgeRetrievalFixture as fixture } from '../fixtures/knowledge-retrieval-v1';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { KnowledgeService } from '../../src/knowledge/service';
import { ChromeKnowledgeSettingsRepository, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { EmbeddingRepository } from '../../src/search/embedding/embedding-repository';
import { VectorSearch } from '../../src/search/embedding/vector-search';
import { fuseSearchResults } from '../../src/search/fuse-results';
import { ChromeRerankSettingsRepository, DEFAULT_RERANK_SETTINGS } from '../../src/search/reranking/settings';
import { SearchReranker } from '../../src/search/reranking/search-reranker';
import { KnowledgeVectorStore } from '../../scripts/mcp/vector-store';

function metrics(ids: string[], relevant: Record<string, number>) {
  const top = ids.slice(0, 3);
  const ideal = Object.values(relevant).sort((left, right) => right - left);
  const gain = (grades: number[]) => grades.reduce(
    (sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0
  );
  const first = top.findIndex(id => (relevant[id] ?? 0) > 0);
  return {
    recall: top.filter(id => (relevant[id] ?? 0) > 0).length / ideal.length,
    mrr: first < 0 ? 0 : 1 / (first + 1),
    ndcg: gain(top.map(id => relevant[id] ?? 0)) / gain(ideal.slice(0, 3))
  };
}

it('固定双语样本对照四条检索路径、真实向量后端、原文引用与未授权隔离', async () => {
  const database = openSiftmarkDatabase(`retrieval-evaluation-${crypto.randomUUID()}`);
  const vectorStore = new KnowledgeVectorStore(':memory:');
  try {
    const repository = new KnowledgeRepository(database);
    const embeddings = new EmbeddingRepository(database);
    const key = { profileId: 'fixture-v1', vectorVersion: '1', dimensions: 6 };
    const authorizedIds = fixture.documents.filter(document => document.id !== 'private').map(document => document.id);
    const nodes: BookmarkNode[] = [
      { id: 'allowed', parentId: '0', index: 0, title: '授权' },
      { id: 'denied', parentId: '0', index: 1, title: '未授权' },
      ...fixture.documents.map((document, index) => ({
        id: document.id, parentId: document.id === 'private' ? 'denied' : 'allowed',
        index, title: document.title, url: `https://example.com/${document.id}`
      }))
    ];
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected bookmark write'); };
    const bookmarks: BookmarkRepository = {
      getTree: async () => structuredClone(nodes),
      get: async id => structuredClone(nodes.find(node => node.id === id) ?? null),
      create: unexpectedWrite, update: unexpectedWrite, move: unexpectedWrite, remove: unexpectedWrite
    };
    const values: Record<string, unknown> = {};
    const storage = {
      get: async (name: string) => ({ [name]: values[name] }),
      set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
    };
    const settings = new ChromeKnowledgeSettingsRepository(storage);
    const configuration = {
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['allowed'], allowModelContent: true
    };
    await settings.save(configuration);
    const rerankSettings = new ChromeRerankSettingsRepository(storage);
    await rerankSettings.save({
      ...DEFAULT_RERANK_SETTINGS, enabled: true, allowCandidateContent: true, externalQueries: true,
      endpoint: 'https://rerank.example.com/v1/rerank', model: 'fixture-v1'
    });
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; documents: string[] };
      const query = fixture.queries.find(row => row.text === body.query)!;
      const results = body.documents.map((value, index) => {
        const title = (JSON.parse(value) as { title: string }).title;
        const document = fixture.documents.find(row => row.title === title)!;
        const position = query.rerankOrder.indexOf(document.id);
        return { index, relevance_score: position < 0 ? 0.01 : 1 - position * 0.2 };
      }).sort((left, right) => right.relevance_score - left.relevance_score);
      return new Response(JSON.stringify({ results }));
    });
    const service = new KnowledgeService({
      repository, settings, bookmarks, tasks: new DexieTaskRepository(database),
      capturePage: unexpectedWrite,
      embedding: async () => ({
        spaceKey: 'fixture-v1', profileId: 'fixture-v1', endpoint: 'https://embed.example.com',
        model: 'fixture-v1',
        embed: async texts => texts.map(text => fixture.queries.find(query => query.text === text)!.vector)
      }),
      reranker: new SearchReranker(rerankSettings, fetcher)
    });
    for (const document of fixture.documents) {
      const saved = await repository.put({
        bookmarkId: document.id, title: document.title, url: `https://example.com/${document.id}`,
        text: document.text, capturedAt: 1, truncated: false
      }, 1_000_000);
      const chunks = await repository.chunks(document.id);
      expect(chunks).toHaveLength(1);
      await repository.saveVectors(document.id, saved.version, 'fixture-v1', [
        { chunkId: chunks[0]!.id, vector: document.vector }
      ]);
      if (document.id !== 'private') {
        await embeddings.put({
          bookmarkId: document.id, key, values: document.vector,
          inputHash: saved.version, stale: false, updatedAt: 1
        });
      }
    }
    const vectors = await repository.vectors('fixture-v1', authorizedIds);
    const vectorById = new Map(vectors.map(vector => [vector.id, vector]));
    const state = await repository.state();
    vectorStore.begin({
      namespace: 'evaluation', scopeKey: 'allowed', spaceKey: 'fixture-v1',
      dimensions: 6, revision: state.revision
    });
    vectorStore.apply('evaluation', {
      upserts: vectors.map(vector => ({ id: vector.id, vector: vector.vector })), deletes: []
    });
    vectorStore.commit('evaluation', state.revision);
    const rows: Record<string, ReturnType<typeof metrics>[]> = {
      keyword: [], oldFusion: [], newFusion: [], rerank: []
    };
    const validateCitations = async (hits: KnowledgeHit[]) => {
      for (const hit of hits) {
        expect(authorizedIds).toContain(hit.bookmarkId);
        expect(hit.source).toBe('original');
        const document = (await repository.get(hit.bookmarkId))!;
        expect(document.text.slice(hit.start, hit.end)).toBe(hit.excerpt);
        expect(hit.documentVersion).toBe(document.version);
      }
    };
    for (const query of fixture.queries) {
      await settings.save(configuration);
      const keyword = await service.search(query.text, ['allowed'], 20);
      await validateCitations(keyword.results);
      rows.keyword!.push(metrics(keyword.results.map(hit => hit.bookmarkId), query.relevant));
      const semantic = await new VectorSearch(embeddings).query(query.vector, key, 20);
      const currentVectors = vectorStore.query('evaluation', query.vector, 20);
      expect(currentVectors.map(hit => vectorById.get(hit.id)!.bookmarkId))
        .toEqual(semantic.map(hit => hit.bookmarkId));
      const lexical = await repository.lexical(query.text, authorizedIds, 20);
      const lexicalResults: SearchResult[] = [];
      for (const row of lexical) {
        const chunk = await service.getChunk(row.id, ['allowed']);
        lexicalResults.push({
          bookmarkId: chunk!.bookmarkId, title: chunk!.title, url: chunk!.url, score: row.score, mode: 'local'
        });
      }
      const oldFusion = fuseSearchResults(lexicalResults, semantic.map(row => ({
        ...row, title: row.bookmarkId, url: `https://example.com/${row.bookmarkId}`, mode: 'semantic'
      })));
      rows.oldFusion!.push(metrics(oldFusion.map(hit => hit.bookmarkId), query.relevant));
      const prepared = await service.prepare(query.text, ['allowed'], 'evaluation', async () => true, 20);
      expect(prepared.available).toBe(true);
      const hybrid = await service.resolve(String(prepared.searchId), 'evaluation', currentVectors);
      await validateCitations(hybrid.results);
      rows.newFusion!.push(metrics(hybrid.results.map(hit => hit.bookmarkId), query.relevant));
      await settings.save({ ...configuration, allowRerankContent: true });
      const rerankPrepared = await service.prepare(query.text, ['allowed'], 'evaluation', async () => true, 20);
      const reranked = await service.resolve(String(rerankPrepared.searchId), 'evaluation', currentVectors);
      expect(reranked.ranking).toEqual({ state: 'reranked' });
      await validateCitations(reranked.results);
      rows.rerank!.push(metrics(reranked.results.map(hit => hit.bookmarkId), query.relevant));
    }
    const averages = Object.fromEntries(Object.entries(rows).map(([name, results]) => [
      name, {
        recall: results.reduce((sum, row) => sum + row.recall, 0) / results.length,
        mrr: results.reduce((sum, row) => sum + row.mrr, 0) / results.length,
        ndcg: results.reduce((sum, row) => sum + row.ndcg, 0) / results.length
      }
    ]));
    // 门槛先于本轮运行固定；真实模型替换时必须复用同样本并另记结果。
    expect(averages.keyword!.mrr).toBeGreaterThanOrEqual(0.4);
    expect(averages.oldFusion!.recall).toBe(1);
    expect(averages.newFusion!.recall).toBe(1);
    expect(averages.newFusion!.ndcg).toBeGreaterThanOrEqual(averages.oldFusion!.ndcg);
    expect(averages.rerank!.ndcg).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(fixture.queries.length);
    const noAnswer = await service.search(fixture.noAnswer, ['allowed']);
    expect(noAnswer.results).toEqual([]);
    console.table(averages);
  } finally {
    vectorStore.close();
    database.close();
    await Dexie.delete(database.name);
  }
});
