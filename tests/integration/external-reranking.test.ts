// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ExternalApplicationService } from '../../src/external/application-service';
import { SearchReranker } from '../../src/search/reranking/search-reranker';
import { ChromeRerankSettingsRepository, DEFAULT_RERANK_SETTINGS, RERANK_SETTINGS_KEY } from '../../src/search/reranking/settings';
import type { BookmarkNode } from '../../src/bookmarks/types';
import type { BookmarkMetadata } from '../../src/storage/types';

async function setup() {
  const values: Record<string, unknown> = {};
  const reads: { beforeRead?: (key: string) => Promise<void> } = {};
  const storage = {
    get: async (key: string) => {
      await reads.beforeRead?.(key);
      return { [key]: values[key] };
    },
    set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
  };
  const library: { nodes: BookmarkNode[]; metadata: BookmarkMetadata[] } = {
    nodes: [
      { id: 'work', title: '工作', parentId: '', index: 0 },
      { id: 'private', title: '医疗私人目录', parentId: '', index: 1 },
      { id: 'first', title: 'TypeScript', url: 'https://example.com/first?token=secret', parentId: 'work', index: 0 },
      { id: 'second', title: 'TypeScript 入门', url: 'https://example.com/second', parentId: 'work', index: 1 },
      { id: 'hidden', title: 'TypeScript 私人医疗资料', url: 'https://private.example.com', parentId: 'private', index: 0 }
    ],
    metadata: [{
      bookmarkId: 'first', tags: ['开发'], summary: '编程指南', note: '不应发送的私人笔记',
      reason: '内部分析', confidence: 'high', health: 'healthy', updatedAt: 1
    }]
  };
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
    results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }]
  }));
  const settings = new ChromeRerankSettingsRepository(storage);
  await settings.save({
    ...DEFAULT_RERANK_SETTINGS, enabled: true, allowCandidateContent: true, externalQueries: true,
    endpoint: 'https://rank.example.com/v2/rerank', model: 'rank-test', apiKey: 'local-test-key'
  });
  const application = new ExternalApplicationService({
    storage,
    loadLibrary: async () => structuredClone(library),
    reranker: new SearchReranker(settings, fetcher)
  });
  await application.configure({ enabled: true, profileName: '工作浏览器' });
  const credentials = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: true });
  return { application, credentials, settings, fetcher, library, reads };
}

describe('external search reranking', () => {
  it.each(['revoke', 'disable', 'move'] as const)(
    'does not send candidates when %s occurs while model settings are loading',
    async action => {
      const { application, credentials, fetcher, library, reads } = await setup();
      let release!: () => void;
      let started!: () => void;
      const waiting = new Promise<void>(resolve => { started = resolve; });
      reads.beforeRead = key => {
        if (key !== RERANK_SETTINGS_KEY) return Promise.resolve();
        started();
        return new Promise<void>(resolve => { release = resolve; });
      };
      const pending = application.execute(credentials, {
        tool: 'siftmark_search', input: { text: 'TypeScript' }
      });
      await waiting;
      if (action === 'revoke') await application.revoke(credentials.clientId);
      else if (action === 'disable') await application.configure({ enabled: false, profileName: '工作浏览器' });
      else library.nodes.find(node => node.id === 'first')!.parentId = 'private';
      reads.beforeRead = undefined;
      release();

      expect(await pending).toMatchObject({ ok: false });
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it('reranks only authorized metadata and reuses the ranked snapshot when paging', async () => {
    const { application, credentials, fetcher } = await setup();
    const first = await application.execute(credentials, {
      tool: 'siftmark_search', input: { text: 'TypeScript', limit: 1 }
    });

    expect(first).toMatchObject({
      ok: true,
      data: { results: [{ id: 'second' }], ranking: { state: 'reranked' }, nextCursor: expect.any(String) }
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(request.documents).toHaveLength(2);
    expect(JSON.stringify(request)).not.toContain('私人');
    expect(JSON.stringify(request)).not.toContain('secret');
    expect(JSON.stringify(request)).not.toContain('内部分析');
    if (!first.ok) throw new Error('Expected first search page');
    expect(await application.execute(credentials, {
      tool: 'siftmark_search',
      input: { text: 'TypeScript', limit: 1, cursor: first.data.nextCursor }
    })).toMatchObject({
      ok: true,
      data: { results: [{ id: 'first' }], ranking: { state: 'reranked' }, nextCursor: null }
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps an existing cursor stable when another search with the same text gets a different order', async () => {
    const { application, credentials, fetcher } = await setup();
    const request = { tool: 'siftmark_search', input: { text: 'TypeScript', limit: 1 } };
    const original = await application.execute(credentials, request);
    if (!original.ok) throw new Error('Expected first search page');
    fetcher.mockImplementation(async () => Response.json({
      results: [{ index: 0, relevance_score: 0.9 }, { index: 1, relevance_score: 0.1 }]
    }));
    expect(await application.execute(credentials, request))
      .toMatchObject({ ok: true, data: { results: [{ id: 'first' }] } });

    expect(await application.execute(credentials, {
      tool: 'siftmark_search',
      input: { ...request.input, cursor: original.data.nextCursor }
    })).toMatchObject({ ok: true, data: { results: [{ id: 'first' }] } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not return a bookmark moved outside the granted folder while the model is running', async () => {
    const { application, credentials, fetcher, library } = await setup();
    let release!: (response: Response) => void;
    let started!: () => void;
    const requested = new Promise<void>(resolve => { started = resolve; });
    fetcher.mockImplementation(async () => {
      started();
      return new Promise<Response>(resolve => { release = resolve; });
    });
    const pending = application.execute(credentials, {
      tool: 'siftmark_search', input: { text: 'TypeScript' }
    });
    await requested;
    library.nodes.find(node => node.id === 'first')!.parentId = 'private';
    release(Response.json({
      results: [{ index: 0, relevance_score: 0.9 }, { index: 1, relevance_score: 0.1 }]
    }));

    const result = await pending;

    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(JSON.stringify(result)).not.toContain('first');
  });
});
