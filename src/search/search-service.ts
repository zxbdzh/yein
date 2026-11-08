import { LocalSearchIndex } from './local-search-index';
import type { SearchDocument, SearchQuery, SearchResult } from './types';
import { fuseSearchResults } from './fuse-results';
import type { SearchReranker } from './reranking/search-reranker';

export interface SemanticSearchPort { search(query: SearchQuery, signal?: AbortSignal): Promise<SearchResult[]> }
export class SearchService {
  constructor(
    private readonly local: LocalSearchIndex,
    private readonly semantic?: SemanticSearchPort,
    private readonly ranking?: { reranker: SearchReranker; documents: () => readonly SearchDocument[] }
  ) {}
  get semanticEnabled(): boolean { return Boolean(this.semantic); }
  async search(query: SearchQuery, signal?: AbortSignal): Promise<SearchResult[]> {
    signal?.throwIfAborted();
    const limit = query.limit ?? 100;
    // 重排前保留足够候选，不能先按最终条数截断，否则模型无法改善首位结果。
    const recall = this.ranking ? { ...query, limit: Math.max(limit, 40) } : query;
    let results = this.local.search(recall);
    if (this.semantic && query.text.trim()) {
      try {
        const semantic = await this.semantic.search(recall, signal);
        if (semantic.length > 0) results = fuseSearchResults(results, semantic, recall.limit ?? 100);
      } catch {
        signal?.throwIfAborted();
      }
    }
    signal?.throwIfAborted();
    if (!this.ranking) return results;
    const documents = new Map(this.ranking.documents().map(document => [document.bookmarkId, document]));
    const candidates = results.flatMap(result => {
      const document = documents.get(result.bookmarkId);
      return document ? [document] : [];
    });
    const outcome = await this.ranking.reranker.rank(query.text, candidates, { signal });
    signal?.throwIfAborted();
    const positions = new Map(outcome.orderedIds.map((id, position) => [id, position]));
    return results.sort((left, right) =>
      (positions.get(left.bookmarkId) ?? Number.MAX_SAFE_INTEGER) -
      (positions.get(right.bookmarkId) ?? Number.MAX_SAFE_INTEGER)
    ).slice(0, limit).map(result => ({ ...result, ranking: outcome.info }));
  }
}
