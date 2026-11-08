// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { SearchService } from '../../src/search/search-service';
import { LocalSearchIndex } from '../../src/search/local-search-index';
import type { SearchDocument } from '../../src/search/types';
import { SearchReranker } from '../../src/search/reranking/search-reranker';
import { ChromeRerankSettingsRepository, DEFAULT_RERANK_SETTINGS } from '../../src/search/reranking/settings';

function document(bookmarkId: string, title: string): SearchDocument {
  return {
    bookmarkId, title, url: `https://example.com/${bookmarkId}`, folderId: 'work',
    folderPath: '工作', tags: [], summary: '开发教程', note: '私人笔记',
    health: 'unchecked', confidence: 'unknown', createdAt: 1, updatedAt: 1
  };
}

describe('ranked search', () => {
  it('invokes the browser fetch function with its required global receiver', async () => {
    const values: Record<string, unknown> = {};
    const settings = new ChromeRerankSettingsRepository({
      get: async key => ({ [key]: values[key] }),
      set: async items => { Object.assign(values, items); }
    });
    await settings.save({
      ...DEFAULT_RERANK_SETTINGS, enabled: true, allowCandidateContent: true,
      endpoint: 'https://rank.example.com/v2/rerank', model: 'rank-test'
    });
    vi.stubGlobal('fetch', function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(Response.json({
        results: [{ index: 0, relevance_score: 0.2 }, { index: 1, relevance_score: 0.9 }]
      }));
    });
    try {
      expect(await new SearchReranker(settings).rank('TypeScript', [
        document('first', 'TypeScript'), document('second', 'TypeScript 入门')
      ])).toMatchObject({ orderedIds: ['second', 'first'], info: { state: 'reranked' } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stops an already cancelled search without returning stale results', async () => {
    const settings = new ChromeRerankSettingsRepository({
      get: async () => ({}), set: async () => undefined
    });
    const index = new LocalSearchIndex();
    await index.rebuild([document('first', 'TypeScript')]);
    const service = new SearchService(index, undefined, {
      reranker: new SearchReranker(settings), documents: () => []
    });
    const controller = new AbortController();
    controller.abort();

    await expect(service.search({ text: 'TypeScript', filters: {} }, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reranks the recall pool before applying the requested result limit', async () => {
    const values: Record<string, unknown> = {};
    const settings = new ChromeRerankSettingsRepository({
      get: async key => ({ [key]: values[key] }),
      set: async items => { Object.assign(values, items); }
    });
    await settings.save({
      ...DEFAULT_RERANK_SETTINGS, enabled: true, allowCandidateContent: true,
      endpoint: 'https://rank.example.com/v2/rerank', model: 'rank-test'
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }]
    }));
    const documents = [document('first', 'TypeScript'), document('second', 'TypeScript 入门')];
    const index = new LocalSearchIndex();
    await index.rebuild(documents);
    const service = new SearchService(index, undefined, {
      reranker: new SearchReranker(settings, fetcher), documents: () => documents
    });

    const results = await service.search({ text: 'TypeScript', filters: {}, limit: 1 });

    expect(results).toMatchObject([{ bookmarkId: 'second', ranking: { state: 'reranked' } }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
