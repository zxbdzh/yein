import { sanitizeModelText } from '../../ai/security/model-input-sanitizer';
import {
  ChromeRerankSettingsRepository,
  type RerankSettings
} from './settings';

export interface RerankCandidate {
  bookmarkId: string;
  title: string;
  tags: string[];
  summary: string;
}

export interface RerankInfo {
  state: 'disabled' | 'skipped' | 'reranked' | 'fallback';
  reason?:
    | 'not_configured'
    | 'content_not_allowed'
    | 'external_not_allowed'
    | 'not_needed'
    | 'timeout'
    | 'unavailable'
    | 'invalid_response';
}

export interface RerankOutcome {
  orderedIds: string[];
  info: RerankInfo;
}

export class SearchReranker {
  constructor(
    private readonly settings: ChromeRerankSettingsRepository,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async rank(
    text: string,
    candidates: readonly RerankCandidate[],
    options?: { signal?: AbortSignal; external?: boolean; beforeSend?: () => Promise<void> }
  ): Promise<RerankOutcome> {
    if (options?.signal?.aborted) {
      throw abortError();
    }
    const orderedIds = candidates.map((candidate) => candidate.bookmarkId);
    let settings: RerankSettings;
    try {
      settings = await withCancellation(
        () => this.settings.get(),
        options?.signal
      );
    } catch {
      if (options?.signal?.aborted) {
        throw abortError();
      }
      return { orderedIds, info: { state: 'fallback', reason: 'unavailable' } };
    }
    if (!settings.enabled) {
      return { orderedIds, info: { state: 'disabled' } };
    }
    if (options?.external && settings.externalQueries !== true) {
      return {
        orderedIds,
        info: { state: 'skipped', reason: 'external_not_allowed' }
      };
    }
    const query = sanitizeModelText(text, 2000);
    if (!query.trim() || candidates.length < 2) {
      return {
        orderedIds,
        info: { state: 'skipped', reason: 'not_needed' }
      };
    }
    const selected = candidates.slice(0, settings.candidateLimit);
    // 显式选择允许外发的字段，避免调用方对象上的笔记、URL、目录等随请求泄露。
    const documents = selected.map(({ title, tags, summary }) =>
      JSON.stringify({
        title: sanitizeModelText(title, 256),
        tags: tags.slice(0, 10).map((tag) => sanitizeModelText(tag, 64)),
        summary: sanitizeModelText(summary, 1024)
      })
    );
    const body = JSON.stringify({
      model: settings.model,
      query,
      documents,
      top_n: selected.length
    });
    // 字符数不足以约束中文、emoji 和 JSON 转义后的实际外发大小。
    if (new TextEncoder().encode(body).byteLength > 60_000) {
      return { orderedIds, info: { state: 'fallback', reason: 'unavailable' } };
    }
    try {
      return await withCancellation(
        (signal) => this.request(settings, body, selected, orderedIds, signal, options?.beforeSend),
        options?.signal,
        settings.timeoutMs
      );
    } catch (error) {
      if (options?.signal?.aborted) {
        throw abortError();
      }
      return {
        orderedIds,
        info: {
          state: 'fallback',
          reason: error instanceof RerankTimeout ? 'timeout' : 'unavailable'
        }
      };
    }
  }

  private async request(
    settings: RerankSettings,
    body: string,
    selected: readonly RerankCandidate[],
    orderedIds: string[],
    signal: AbortSignal,
    beforeSend?: () => Promise<void>
  ): Promise<RerankOutcome> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (settings.apiKey) {
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }
    // 权限可能在读取配置或等待本地数据时撤销，外发前由调用方复核最新范围。
    await beforeSend?.();
    signal.throwIfAborted();
    const response = await this.fetcher.call(globalThis, settings.endpoint, {
      method: 'POST',
      headers,
      body,
      credentials: 'omit',
      redirect: 'error',
      signal
    });
    if (!response.ok) {
      return { orderedIds, info: { state: 'fallback', reason: 'unavailable' } };
    }
    const responseText = await response.text();
    if (new TextEncoder().encode(responseText).byteLength > 1024 * 1024) {
      return {
        orderedIds,
        info: { state: 'fallback', reason: 'invalid_response' }
      };
    }
    let scores: number[] | undefined;
    try {
      scores = readScores(JSON.parse(responseText), selected.length);
    } catch {
      scores = undefined;
    }
    if (!scores) {
      return {
        orderedIds,
        info: { state: 'fallback', reason: 'invalid_response' }
      };
    }
    const ranked = selected
      .map((candidate, index) => ({
        bookmarkId: candidate.bookmarkId,
        index,
        score: scores[index]!
      }))
      .sort(
        (left, right) => right.score - left.score || left.index - right.index
      );
    return {
      orderedIds: [
        ...ranked.map((candidate) => candidate.bookmarkId),
        ...orderedIds.slice(selected.length)
      ],
      info: { state: 'reranked' }
    };
  }
}

class RerankTimeout extends Error {}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

async function withCancellation<Value>(
  work: (signal: AbortSignal) => Promise<Value>,
  callerSignal?: AbortSignal,
  timeoutMs?: number
): Promise<Value> {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const deadline = new Promise<never>((_resolve, reject) => {
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        reject(new RerankTimeout());
        controller.abort();
      }, timeoutMs);
    }
    onAbort = () => {
      reject(abortError());
      controller.abort();
    };
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    if (callerSignal?.aborted) {
      onAbort();
    }
  });
  // fetch 可忽略 signal；race 保证本地返回，显式处理后台任务的迟到拒绝。
  const pending = Promise.resolve().then(() => {
    if (controller.signal.aborted) {
      throw abortError();
    }
    return work(controller.signal);
  });
  void pending.catch(() => {});
  try {
    const value = await Promise.race([pending, deadline]);
    if (callerSignal?.aborted) {
      throw abortError();
    }
    // 同步 JSON 解析不能被 timer 抢占，结束后仍须拒绝已超过总预算的结果。
    if (timeoutMs !== undefined && Date.now() - startedAt >= timeoutMs) {
      controller.abort();
      throw new RerankTimeout();
    }
    return value;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onAbort);
  }
}

function readScores(payload: unknown, count: number): number[] | undefined {
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.results) ||
    payload.results.length !== count
  ) {
    return undefined;
  }
  const seen = new Set<number>();
  const scores: number[] = [];
  for (const result of payload.results) {
    if (
      !isRecord(result) ||
      typeof result.index !== 'number' ||
      !Number.isInteger(result.index) ||
      result.index < 0 ||
      result.index >= count ||
      seen.has(result.index) ||
      typeof result.relevance_score !== 'number' ||
      !Number.isFinite(result.relevance_score) ||
      result.relevance_score < 0 ||
      result.relevance_score > 1
    ) {
      return undefined;
    }
    seen.add(result.index);
    scores[result.index] = result.relevance_score;
  }
  return scores;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
