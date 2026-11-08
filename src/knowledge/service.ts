import type { BookmarkRepository } from '../bookmarks/ports';
import type { BookmarkNode } from '../bookmarks/types';
import type { PageCapture } from '../capture/types';
import { isIntranetHost } from '../capture/page-policy';
import type { TaskHandlerContext, TaskHandlerResult } from '../tasks/types';
import type { TaskRepository } from '../tasks/task-repository';
import type { KnowledgeRepository } from './repository';
import type { ChromeKnowledgeSettingsRepository, KnowledgeSettings } from './settings';
import type { KnowledgeChunk, KnowledgeDocument } from './types';
import { z } from 'zod';
import { sanitizeModelText } from '../ai/security/model-input-sanitizer';
import type { SearchReranker } from '../search/reranking/search-reranker';
import { encodeKnowledgeVector, KNOWLEDGE_VECTOR_ENCODING } from './vector-codec';

interface KnowledgeSearchSession {
  clientId: string;
  bookmarkIds: string[];
  scopeKey: string;
  guardKey: string;
  spaceKey: string;
  revision: number;
  dimensions: number;
  text: string;
  limit: number;
  lexical: KnowledgeHit[];
  expiresAt: number;
  authorized: () => Promise<boolean | { nodes: BookmarkNode[] }>;
  cursors: Map<string, { offset: number; since: number }>;
  nodes: Map<string, BookmarkNode>;
  versions: Map<string, string | null>;
}

export interface KnowledgeHit {
  bookmarkId: string;
  chunkId: string;
  title: string;
  url: string;
  documentVersion: string;
  capturedAt: number;
  excerpt: string;
  start: number;
  end: number;
  source: 'original';
}

export interface KnowledgeStatus {
  settings: KnowledgeSettings;
  documents: {
    bookmarkId: string; title: string; url: string; capturedAt: number; bytes: number;
    version: string; truncated: boolean; chunks: number; vectors: number;
    indexState: 'keyword' | 'indexed' | 'stale';
  }[];
  folders: { id: string; path: string }[];
  bookmarks: { id: string; title: string; folderId: string }[];
  jobs: { id: string; type: string; state: string; bookmarkId?: string; errorCode?: string; completed: number; failed: number }[];
  bytes: number;
  embedding: Omit<KnowledgeEmbedding, 'embed'> | null;
}

export interface KnowledgeBackup {
  format: 'siftmark-knowledge';
  version: 1;
  exportedAt: string;
  documents: { url: string; title: string; text: string; capturedAt: number; truncated: boolean }[];
  checksum: string;
}

export interface KnowledgeEmbedding {
  spaceKey: string;
  profileId: string;
  endpoint: string;
  model: string;
  embed(texts: string[], signal: AbortSignal): Promise<number[][]>;
}

export class KnowledgeService {
  private readonly sessions = new Map<string, KnowledgeSearchSession>();
  private readonly urlPolicy = new Map<string, boolean>();
  private enqueuing: Promise<unknown> = Promise.resolve();
  constructor(private readonly dependencies: {
    repository: KnowledgeRepository;
    settings: ChromeKnowledgeSettingsRepository;
    bookmarks: BookmarkRepository;
    tasks: TaskRepository;
    capturePage: (bookmark: { id: string; url: string }, signal: AbortSignal) => Promise<PageCapture>;
    embedding: () => Promise<KnowledgeEmbedding | null>;
    reranker?: SearchReranker;
  }) {}

  queueCapture(bookmarkIds: string[]): Promise<string[]> {
    return this.enqueue(() => this.enqueueCapture(bookmarkIds));
  }

  private async enqueueCapture(bookmarkIds: string[]): Promise<string[]> {
    const ids = z.array(z.string().min(1).max(256)).min(1).max(200).parse(bookmarkIds);
    const allowed = await this.allowedBookmarks();
    if (ids.some(id => !allowed.some(node => node.id === id))) throw new Error('收藏不在知识库范围内');
    const tasks: string[] = [];
    const pending = await this.dependencies.tasks.listByState(['queued', 'running']);
    for (const id of new Set(ids)) {
      const existing = pending.find(task => task.type === 'knowledge-capture' &&
        (task.input as { bookmarkId?: string }).bookmarkId === id);
      if (existing) { tasks.push(existing.id); continue; }
      const bookmark = allowed.find(node => node.id === id)!;
      const now = Date.now();
      const taskId = crypto.randomUUID();
      await this.dependencies.tasks.put({
        id: taskId, type: 'knowledge-capture', state: 'queued',
        input: { bookmarkId: id, url: bookmark.url },
        completed: 0, failed: 0, retryCount: 0,
        idempotencyKey: `knowledge-capture:${taskId}`, createdAt: now, updatedAt: now
      });
      tasks.push(taskId);
    }
    return tasks;
  }

  async runCapture(context: TaskHandlerContext): Promise<TaskHandlerResult> {
    const input = context.task.input as { bookmarkId: string; url: string };
    try {
      const node = (await this.allowedBookmarks()).find(row => row.id === input.bookmarkId && row.url === input.url);
      if (!node || await this.cancelled(context)) return this.stopped(context);
      const capture = await this.dependencies.capturePage({ id: node.id, url: node.url! }, context.signal);
      if (capture.policy.body !== 'allowed' || !capture.text.trim()) throw new Error('capture_blocked');
      const latest = (await this.allowedBookmarks()).find(row => row.id === node.id && row.url === node.url);
      if (!latest || await this.cancelled(context)) return this.stopped(context);
      const settings = await this.dependencies.settings.get();
      await this.dependencies.repository.put({
        bookmarkId: node.id, title: node.title || capture.title, url: node.url!,
        text: capture.text, capturedAt: Date.now(), truncated: capture.truncated
      }, settings.maxBytes, async () =>
        !await this.cancelled(context) && (await this.allowedBookmarks([node.id])).some(row => row.url === node.url));
      if (settings.allowModelContent) await this.queueIndex([node.id]).catch(() => undefined);
      return { state: 'succeeded', completed: 1 };
    } catch {
      if (await this.cancelled(context)) return this.stopped(context);
      await this.failTask(context, 'capture_failed');
      return { state: context.signal.aborted ? 'cancelled' : 'failed', failed: 1 };
    }
  }

  queueIndex(bookmarkIds?: string[]): Promise<string[]> {
    return this.enqueue(() => this.enqueueIndex(bookmarkIds));
  }

  private async enqueueIndex(bookmarkIds?: string[]): Promise<string[]> {
    const settings = await this.dependencies.settings.get();
    if (!settings.enabled || !settings.allowModelContent) throw new Error('请先授权向嵌入模型发送正文片段');
    const embedding = await this.dependencies.embedding();
    if (!embedding || settings.profileId && settings.profileId !== embedding.profileId) throw new Error('嵌入模型不可用');
    const allowed = await this.allowedBookmarks(bookmarkIds);
    const output: string[] = [];
    const pending = await this.dependencies.tasks.listByState(['queued', 'running']);
    for (const node of allowed) {
      const document = await this.dependencies.repository.get(node.id);
      if (!document || document.url !== node.url) continue;
      const existing = pending.find(task => task.type === 'knowledge-embed' &&
        (task.input as { bookmarkId?: string; version?: string; spaceKey?: string }).bookmarkId === node.id &&
        (task.input as { version: string }).version === document.version &&
        (task.input as { spaceKey: string }).spaceKey === embedding.spaceKey);
      if (existing) { output.push(existing.id); continue; }
      const id = crypto.randomUUID();
      await this.dependencies.tasks.put({
        id, type: 'knowledge-embed', state: 'queued',
        input: { bookmarkId: node.id, version: document.version, url: node.url, spaceKey: embedding.spaceKey },
        completed: 0, failed: 0, retryCount: 0, idempotencyKey: `knowledge-embed:${id}`,
        createdAt: Date.now(), updatedAt: Date.now()
      });
      output.push(id);
    }
    return output;
  }

  private enqueue<Value>(work: () => Promise<Value>): Promise<Value> {
    const result = this.enqueuing.then(work);
    this.enqueuing = result.catch(() => undefined);
    return result;
  }

  async runEmbed(context: TaskHandlerContext): Promise<TaskHandlerResult> {
    const input = context.task.input as { bookmarkId: string; version: string; url: string; spaceKey: string };
    try {
      const embedding = await this.dependencies.embedding();
      if (!embedding || embedding.spaceKey !== input.spaceKey) return { state: 'cancelled' };
      const chunks = await this.dependencies.repository.chunks(input.bookmarkId);
      const existing = await this.dependencies.repository.vectors(input.spaceKey, [input.bookmarkId]);
      const done = new Set(existing.filter(row => row.documentVersion === input.version).map(row => row.chunkId));
      const pending = chunks.filter(chunk => chunk.documentVersion === input.version && !done.has(chunk.id));
      let completed = done.size;
      for (let offset = 0; offset < pending.length; offset += 8) {
        const batch = pending.slice(offset, offset + 8);
        if (!await this.embeddingAllowed(input, context)) return { ...await this.stopped(context), completed };
        const vectors = await boundedModelCall(signal => embedding.embed(
          batch.map(chunk => sanitizeModelText(chunk.text)), signal
        ), context.signal, 8000);
        if (!await this.embeddingAllowed(input, context)) return { ...await this.stopped(context), completed };
        if (vectors.length !== batch.length) throw new Error('invalid_embeddings');
        await this.dependencies.repository.saveVectors(input.bookmarkId, input.version, input.spaceKey,
          batch.map((chunk, index) => ({ chunkId: chunk.id, vector: vectors[index]! })),
          () => this.embeddingAllowed(input, context));
        completed += batch.length;
        await context.reportProgress({ completed, failed: 0 });
      }
      return { state: 'succeeded', completed };
    } catch {
      if (await this.cancelled(context)) return this.stopped(context);
      await this.failTask(context, 'embedding_failed');
      return { state: context.signal.aborted ? 'cancelled' : 'failed', failed: 1 };
    }
  }

  private async embeddingAllowed(
    input: { bookmarkId: string; version: string; url: string; spaceKey: string },
    context: TaskHandlerContext
  ) {
    const document = await this.dependencies.repository.get(input.bookmarkId);
    const allowed = await this.allowedBookmarks([input.bookmarkId]);
    const settings = await this.dependencies.settings.get();
    const selected = await this.dependencies.embedding();
    return settings.allowModelContent && allowed.some(node => node.url === input.url) &&
      document?.version === input.version && selected?.spaceKey === input.spaceKey && !await this.cancelled(context);
  }

  async status(): Promise<KnowledgeStatus> {
    const settings = await this.dependencies.settings.get();
    const nodes = await this.dependencies.bookmarks.getTree();
    const byId = new Map(nodes.map(node => [node.id, node]));
    const documents = await this.dependencies.repository.list();
    const embedding = await this.dependencies.embedding().catch(() => null);
    const output: KnowledgeStatus['documents'] = [];
    for (const document of documents) {
      const chunks = await this.dependencies.repository.chunks(document.bookmarkId);
      const vectors = embedding ? await this.dependencies.repository.vectors(embedding.spaceKey, [document.bookmarkId]) : [];
      const count = vectors.filter(row => row.documentVersion === document.version).length;
      output.push({
        bookmarkId: document.bookmarkId, title: document.title, url: document.url, version: document.version,
        capturedAt: document.capturedAt, bytes: document.bytes, truncated: document.truncated,
        chunks: chunks.length, vectors: count,
        indexState: count === chunks.length && count > 0 ? 'indexed' :
          count > 0 ? 'stale' : 'keyword'
      });
    }
    const tasks = await this.dependencies.tasks.listByState([
      'queued', 'running', 'paused', 'succeeded', 'failed', 'unknown', 'cancelled'
    ]);
    return {
      settings, documents: output, bytes: (await this.dependencies.repository.state()).bytes,
      embedding: embedding ? {
        profileId: embedding.profileId, model: embedding.model, endpoint: embedding.endpoint, spaceKey: embedding.spaceKey
      } : null,
      folders: nodes.filter(node => !node.url).map(node => {
        const parts: string[] = [];
        const seen = new Set<string>();
        let current: BookmarkNode | undefined = node;
        while (current && !seen.has(current.id)) {
          seen.add(current.id);
          if (current.title) parts.unshift(current.title);
          current = byId.get(current.parentId);
        }
        return { id: node.id, path: parts.join(' / ') || '所有收藏' };
      }),
      bookmarks: nodes.filter(node => node.url).map(node => ({ id: node.id, title: node.title, folderId: node.parentId })),
      jobs: tasks.filter(task => ['knowledge-capture', 'knowledge-embed'].includes(task.type))
        .sort((left, right) => right.createdAt - left.createdAt).slice(0, 20).map(task => ({
          id: task.id, type: task.type, state: task.state,
          bookmarkId: (task.input as { bookmarkId?: string }).bookmarkId,
          errorCode: (task.input as { errorCode?: string }).errorCode,
          completed: task.completed, failed: task.failed
        }))
    };
  }

  async configure(settings: KnowledgeSettings): Promise<KnowledgeStatus> {
    const nodes = await this.dependencies.bookmarks.getTree();
    if (settings.folderIds.some(id => !nodes.some(node => node.id === id && !node.url))) throw new Error('授权目录不存在');
    await this.dependencies.settings.save(settings);
    this.sessions.clear();
    if (!settings.enabled || !settings.allowModelContent) await this.cancelKnowledgeTasks(undefined, !settings.enabled ? false : true);
    return this.status();
  }

  async reconcile(): Promise<void> {
    const nodes = await this.dependencies.bookmarks.getTree();
    const existing = new Map(nodes.filter(node => node.url).map(node => [node.id, node]));
    for (const document of await this.dependencies.repository.list()) {
      const node = existing.get(document.bookmarkId);
      if (!node || node.url !== document.url) await this.remove(document.bookmarkId);
    }
    const settings = await this.dependencies.settings.get();
    if (settings.enabled && settings.autoCapture) {
      const captured = new Set((await this.dependencies.repository.list()).map(document => document.bookmarkId));
      const missing = (await this.allowedBookmarks()).filter(node => !captured.has(node.id));
      if (missing.length > 0 && missing.length <= 200) await this.queueCapture(missing.map(node => node.id));
    }
  }

  async queueScopeCapture() {
    const nodes = await this.allowedBookmarks();
    if (nodes.length > 200) throw new Error('单次最多采集 200 条，请选择更小的目录范围');
    return nodes.length ? this.queueCapture(nodes.map(node => node.id)) : [];
  }

  async remove(bookmarkId: string) {
    await this.cancelKnowledgeTasks(bookmarkId);
    await this.dependencies.repository.remove(bookmarkId);
  }
  async clearIndex() {
    await this.cancelKnowledgeTasks(undefined, true);
    await this.dependencies.repository.clearIndex();
  }
  async clear() {
    await this.cancelKnowledgeTasks();
    await this.dependencies.repository.clear();
  }
  private async cancelKnowledgeTasks(bookmarkId?: string, indexOnly = false) {
    const tasks = await this.dependencies.tasks.listByState(['queued', 'running', 'paused']);
    for (const task of tasks) {
      if ((task.type === 'knowledge-embed' || !indexOnly && task.type === 'knowledge-capture') &&
          (!bookmarkId || (task.input as { bookmarkId?: string }).bookmarkId === bookmarkId)) {
        await this.cancelTask(task.id);
      }
    }
  }
  async cancelTask(id: string) {
    const task = await this.dependencies.tasks.get(id);
    if (!task || !['knowledge-capture', 'knowledge-embed'].includes(task.type)) throw new Error('知识库任务不存在');
    if (['queued', 'running', 'paused'].includes(task.state)) {
      await this.dependencies.tasks.update(id, { state: 'cancelled', updatedAt: Date.now() });
    }
  }
  async pauseTask(id: string) {
    const task = await this.dependencies.tasks.get(id);
    if (!task || !['knowledge-capture', 'knowledge-embed'].includes(task.type)) throw new Error('知识库任务不存在');
    if (['queued', 'running'].includes(task.state)) {
      await this.dependencies.tasks.update(id, { state: 'paused', updatedAt: Date.now() });
    }
  }
  async resumeTask(id: string) {
    const task = await this.dependencies.tasks.get(id);
    if (!task || !['knowledge-capture', 'knowledge-embed'].includes(task.type) || task.state !== 'paused') {
      throw new Error('只有已暂停的知识库任务可以恢复');
    }
    if (task.type === 'knowledge-embed' && !(await this.dependencies.settings.get()).allowModelContent) {
      throw new Error('请先授权正文嵌入');
    }
    await this.dependencies.tasks.update(id, { state: 'queued', updatedAt: Date.now() });
  }

  async exportBodies(bookmarkIds?: string[]): Promise<KnowledgeBackup> {
    const allowed = await this.allowedBookmarks(bookmarkIds);
    const byId = new Map(allowed.map(node => [node.id, node.url]));
    const documents = (await this.dependencies.repository.list())
      .filter(document => byId.get(document.bookmarkId) === document.url)
      .map(({ url, title, text, capturedAt, truncated }) => ({ url, title, text, capturedAt, truncated }));
    if (documents.length > 1000) throw new Error('单个正文备份最多 1000 篇，请选择较小范围');
    const payload = { format: 'siftmark-knowledge' as const, version: 1 as const,
      exportedAt: new Date().toISOString(), documents };
    if (new TextEncoder().encode(JSON.stringify(payload)).length > 16 * 1024 * 1024) {
      throw new Error('单个正文备份最多 16 MiB，请选择较少的文档导出');
    }
    return { ...payload, checksum: await digestKnowledge(payload) };
  }

  async restoreBodies(backup: unknown): Promise<{ restored: number; skipped: number }> {
    const parsed = z.object({
      format: z.literal('siftmark-knowledge'), version: z.literal(1),
      exportedAt: z.string().datetime(),
      documents: z.array(z.object({
        url: z.string().url().max(8192), title: z.string().max(1000),
        text: z.string().min(1).max(200_000), capturedAt: z.number().finite().min(0),
        truncated: z.boolean()
      }).strict()).max(1000),
      checksum: z.string().regex(/^[a-f0-9]{64}$/)
    }).strict().parse(backup);
    if (new TextEncoder().encode(JSON.stringify(parsed)).length > 16 * 1024 * 1024) {
      throw new Error('备份文件超过 16 MiB');
    }
    const { checksum, ...payload } = parsed;
    if (checksum !== await digestKnowledge(payload)) throw new Error('正文备份校验失败');
    const allowed = await this.allowedBookmarks();
    const settings = await this.dependencies.settings.get();
    let restored = 0;
    let skipped = 0;
    for (const document of payload.documents) {
      const node = allowed.find(row => row.url === document.url);
      if (!node || !knowledgeUrlAllowed(document.url)) { skipped++; continue; }
      const latest = (await this.allowedBookmarks([node.id])).find(row => row.url === document.url);
      if (!latest) { skipped++; continue; }
      await this.dependencies.repository.put({
        ...document, bookmarkId: node.id, title: node.title
      }, settings.maxBytes, async () =>
        (await this.allowedBookmarks([node.id])).some(row => row.url === document.url));
      restored++;
    }
    return { restored, skipped };
  }

  async search(text: string, bookmarkIds: string[], limit = 10): Promise<{
    mode: 'keyword' | 'hybrid'; results: KnowledgeHit[]; degradation?: string
  }> {
    z.string().max(2000).parse(text);
    z.number().int().min(1).max(20).parse(limit);
    const allowed = await this.allowedBookmarks(bookmarkIds);
    const matches = await this.dependencies.repository.lexical(text, allowed.map(row => row.id), 50);
    const results: KnowledgeHit[] = [];
    for (const match of matches) {
      const hit = await this.resolveChunk(match.id, allowed);
      if (hit) results.push(hit);
      if (results.length >= limit) break;
    }
    await this.validateHits(results, bookmarkIds);
    return { mode: 'keyword', results };
  }

  async getChunk(id: string, bookmarkIds: string[]): Promise<KnowledgeHit | null> {
    const result = await this.resolveChunk(id, await this.allowedBookmarks(bookmarkIds));
    if (result) await this.validateHits([result], bookmarkIds);
    return result;
  }

  async prepare(
    text: string, bookmarkIds: string[], clientId: string,
    authorized: () => Promise<boolean | { nodes: BookmarkNode[] }>, limit = 10, resumable = false
  ): Promise<Record<string, unknown>> {
    const lexical = await this.search(text, bookmarkIds, Math.min(limit, 20));
    const settings = await this.dependencies.settings.get();
    const embedding = await this.dependencies.embedding().catch(() => null);
    if (!settings.allowModelContent || !embedding) return { available: false };
    const scope = await this.scope(bookmarkIds);
    const first = await this.dependencies.repository.firstVector(embedding.spaceKey, scope.ids);
    if (!first) return { available: false };
    const document = await this.dependencies.repository.get(first.bookmarkId);
    if (!document || scope.nodes.get(first.bookmarkId)?.url !== document.url ||
        document.version !== first.documentVersion || !validVector(first.vector, first.dimensions) ||
        !await authorized()) return { available: false };
    const queryVector = (await boundedModelCall(async signal => {
      if (!await authorized()) throw new Error('scope_changed');
      const selected = await this.dependencies.embedding();
      const permission = await this.dependencies.settings.get();
      const latest = await this.scope(bookmarkIds);
      if (!permission.allowModelContent || selected?.spaceKey !== embedding.spaceKey ||
          latest.guardKey !== scope.guardKey) throw new Error('scope_changed');
      return embedding.embed([sanitizeModelText(text)], signal);
    }, new AbortController().signal, 8000))[0];
    if (!validVector(queryVector, first.dimensions)) throw new Error('invalid_query_vector');
    if (!await authorized()) throw new Error('scope_changed');
    const latest = await this.scope(bookmarkIds);
    if (latest.guardKey !== scope.guardKey) throw new Error('scope_changed');
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= Date.now()) this.sessions.delete(id);
    }
    if (this.sessions.size >= 20) this.sessions.delete(this.sessions.keys().next().value!);
    const searchId = crypto.randomUUID();
    this.sessions.set(searchId, {
      clientId, bookmarkIds, scopeKey: scope.scopeKey, guardKey: scope.guardKey,
      spaceKey: embedding.spaceKey, dimensions: first.dimensions, revision: scope.revision,
      text, lexical: lexical.results, limit, expiresAt: Date.now() + 600_000, authorized, cursors: new Map(),
      nodes: scope.nodes, versions: new Map([[document.bookmarkId, document.version]])
    });
    return {
      available: true, searchId, scopeKey: scope.scopeKey, spaceKey: embedding.spaceKey,
      revision: scope.revision, dimensions: first.dimensions, queryVector,
      vectorEncoding: KNOWLEDGE_VECTOR_ENCODING, ...(resumable ? { resumable: true as const } : {})
    };
  }

  async delta(
    searchId: string, clientId: string, sinceRevision: number, cursor?: string,
    vectorEncoding?: typeof KNOWLEDGE_VECTOR_ENCODING, resume?: { afterRevision?: number }
  ) {
    const session = this.storedSession(searchId, clientId);
    z.number().int().min(0).max(session.revision).parse(sinceRevision);
    if (cursor && resume?.afterRevision !== undefined) throw new Error('invalid_cursor');
    const afterRevision = resume?.afterRevision ?? 0;
    z.number().int().min(0).max(session.revision).parse(afterRevision);
    if (resume?.afterRevision !== undefined && afterRevision < sinceRevision) throw new Error('invalid_cursor');
    // 恢复位置只影响该客户端的召回完整性，绝不代替新会话、授权和版本校验。
    const position = cursor ? session.cursors.get(cursor) : { offset: afterRevision, since: sinceRevision };
    if (!position || position.since !== sinceRevision) throw new Error('invalid_cursor');
    const pageLimit = vectorEncoding
      ? Math.max(1, Math.min(1000, Math.floor((1_048_576 - 16_384) /
          (4 * Math.ceil(session.dimensions * 4 / 3) + 128))))
      : 100;
    const page = await this.dependencies.repository.delta(
      session.spaceKey, sinceRevision, session.revision,
      [...session.nodes.keys()],
      position.offset, pageLimit, vectorEncoding
    );
    const missing = [...new Set(page.upserts.map(row => row.bookmarkId))]
      .filter(id => !session.versions.has(id));
    // 正文版本仍核验，但同页一次提交读取，避免每篇正文各开一个 IndexedDB 事务。
    const documents = await this.dependencies.repository.documents(missing);
    for (const [index, id] of missing.entries()) {
      const document = documents[index];
      session.versions.set(id, document && document.url === session.nodes.get(id)?.url ? document.version : null);
    }
    const upserts = [];
    for (const row of page.upserts) {
      if (session.versions.get(row.bookmarkId) === row.documentVersion &&
          row.dimensions === session.dimensions && validVector(row.vector, session.dimensions)) {
        upserts.push({ id: row.id, vector: row.vector });
      }
    }
    // 查询后统一复核目录、授权、epoch 和 revision，覆盖等待 IndexedDB 时发生的撤权和更新。
    await this.session(searchId, clientId);
    let next: string | null = null;
    if (page.nextOffset !== null) {
      next = crypto.randomUUID();
      session.cursors.set(next, { offset: page.nextOffset, since: sinceRevision });
      if (session.cursors.size > 25_000) throw new Error('sync_limit');
    }
    const result = {
      upserts,
      deletes: page.deletes, cursor: next, revision: session.revision,
      ...(resume ? { checkpoint: {
        afterRevision: page.nextOffset ?? session.revision, complete: page.nextOffset === null
      } } : {})
    };
    // 私有协议先协商再编码；旧客户端仍可使用数值数组，压缩不会改变公开引用契约。
    if (vectorEncoding) return {
      ...result, vectorEncoding,
      upserts: upserts.map(row => ({ id: row.id, vector: encodeKnowledgeVector(row.vector) }))
    };
    return result;
  }

  async resolve(searchId: string, clientId: string, hits: { id: string; score: number }[]) {
    hits = z.array(z.object({ id: z.string().min(1).max(1024), score: z.number().finite() })).max(100).parse(hits);
    const session = await this.session(searchId, clientId);
    const allowed = await this.allowedBookmarks(session.bookmarkIds);
    const vectors = await this.dependencies.repository.vectorsByIds(
      session.spaceKey, allowed.map(node => node.id), hits.map(hit => hit.id));
    const byId = new Map(vectors.map(vector => [vector.id, vector]));
    const candidates = new Map<string, { hit: KnowledgeHit; score: number; semanticScore?: number }>();
    for (let index = 0; index < session.lexical.length; index++) {
      const original = session.lexical[index]!;
      const current = await this.resolveChunk(original.chunkId, allowed);
      if (current && current.documentVersion === original.documentVersion) {
        candidates.set(current.chunkId, { hit: current, score: 1 / (60 + index) });
      }
    }
    const seen = new Set<string>();
    for (let index = 0; index < hits.length; index++) {
      const row = hits[index]!;
      const vector = byId.get(row.id);
      if (!vector || seen.has(row.id)) continue;
      seen.add(row.id);
      const hit = await this.resolveChunk(vector.chunkId, allowed);
      if (!hit) continue;
      const prior = candidates.get(hit.chunkId);
      candidates.set(hit.chunkId, {
        hit, score: (prior?.score ?? 0) + 1 / (60 + index), semanticScore: row.score
      });
    }
    // 两路名次对调时 RRF 总分相同；用同一向量空间的相似度决胜，避免词法插入顺序压过语义相关性。
    let ordered = [...candidates.values()].sort((left, right) => right.score - left.score ||
      (right.semanticScore ?? -Infinity) - (left.semanticScore ?? -Infinity) ||
      left.hit.chunkId.localeCompare(right.hit.chunkId))
      .slice(0, 40).map(row => row.hit);
    let ranking: unknown;
    const settings = await this.dependencies.settings.get();
    if (settings.allowRerankContent && this.dependencies.reranker && ordered.length > 1) {
      const ranked = await this.dependencies.reranker.rank(session.text, ordered.map(hit => ({
        bookmarkId: hit.chunkId, title: hit.title, tags: [], summary: hit.excerpt
      })), { external: true, beforeSend: async () => { await this.session(searchId, clientId); } });
      const hitsById = new Map(ordered.map(hit => [hit.chunkId, hit]));
      ordered = ranked.orderedIds.map(id => hitsById.get(id)!).filter(Boolean);
      ranking = ranked.info;
    }
    await this.session(searchId, clientId);
    await this.validateHits(ordered, session.bookmarkIds);
    return {
      mode: 'hybrid' as const, results: ordered.slice(0, session.limit),
      ...(ranking ? { ranking } : {})
    };
  }

  private storedSession(id: string, clientId: string): KnowledgeSearchSession {
    const session = this.sessions.get(id);
    if (!session || session.clientId !== clientId || session.expiresAt <= Date.now()) throw new Error('search_expired');
    return session;
  }

  private async session(id: string, clientId: string): Promise<KnowledgeSearchSession> {
    const session = this.storedSession(id, clientId);
    // 授权回调可能异步等待外部存储；返回后再读快照，避免等待期间的变更漏检。
    const authorization = await session.authorized();
    if (!authorization) throw new Error('scope_changed');
    const embedding = await this.dependencies.embedding();
    const scope = await this.scope(session.bookmarkIds,
      typeof authorization === 'object' ? authorization.nodes : undefined);
    if (scope.guardKey !== session.guardKey || embedding?.spaceKey !== session.spaceKey) throw new Error('scope_changed');
    return session;
  }

  private async scope(bookmarkIds: string[], snapshot?: BookmarkNode[]) {
    const nodes = new Map((await this.allowedBookmarks(bookmarkIds, snapshot)).map(node => [node.id, { ...node }]));
    const settings = await this.dependencies.settings.get();
    const state = await this.dependencies.repository.state();
    const scopeKey = await digestKnowledge([
      state.epoch, settings, [...nodes.values()].map(node => [node.id, node.url])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
    ]);
    // 所有正文写入/删除和向量变更共用 revision，避免每页读取全部正文来重算版本摘要。
    const guardKey = await digestKnowledge([scopeKey, state.revision]);
    const latest = await this.dependencies.repository.state();
    // WebCrypto 摘要会让出执行权；只复核小状态行即可发现等待期间的正文更新或索引重建。
    if (latest.epoch !== state.epoch || latest.revision !== state.revision) throw new Error('scope_changed');
    return { ids: [...nodes.keys()], nodes, revision: state.revision, scopeKey,
      guardKey };
  }

  private async resolveChunk(id: string, allowed: BookmarkNode[]): Promise<KnowledgeHit | null> {
    const bookmarkId = id.replace(/:[a-f0-9]{64}:\d+$/, '');
    const node = allowed.find(row => row.id === bookmarkId);
    if (!node) return null;
    const document = await this.dependencies.repository.get(bookmarkId);
    if (!document || document.url !== node.url) return null;
    const chunk = (await this.dependencies.repository.chunks(bookmarkId)).find(row =>
      row.id === id && row.documentVersion === document.version);
    return chunk ? presentChunk(document, chunk) : null;
  }

  private async validateHits(hits: KnowledgeHit[], bookmarkIds: string[]) {
    const allowed = await this.allowedBookmarks(bookmarkIds);
    for (const hit of hits) {
      const current = await this.resolveChunk(hit.chunkId, allowed);
      if (!current || JSON.stringify(current) !== JSON.stringify(hit)) throw new Error('knowledge_changed');
    }
    const latest = await this.allowedBookmarks(bookmarkIds);
    if (hits.some(hit => !latest.some(node => node.id === hit.bookmarkId && node.url === hit.url))) {
      throw new Error('knowledge_scope_changed');
    }
  }

  private urlAllowed(url: string): boolean {
    const cached = this.urlPolicy.get(url);
    if (cached !== undefined) return cached;
    const allowed = knowledgeUrlAllowed(url);
    // 只复用纯 URL 格式规则；授权、目录和正文版本仍每次读取，URL 改变会使用新的键。
    if (url.length <= 4096) {
      if (this.urlPolicy.size >= 10_000) this.urlPolicy.clear();
      this.urlPolicy.set(url, allowed);
    }
    return allowed;
  }

  private async allowedBookmarks(extraIds?: string[], snapshot?: BookmarkNode[]): Promise<BookmarkNode[]> {
    const settings = await this.dependencies.settings.get();
    if (!settings.enabled) throw new Error('请先开启正文知识库并选择范围');
    const nodes = snapshot ?? await this.dependencies.bookmarks.getTree();
    const byId = new Map(nodes.map(node => [node.id, node]));
    const extra = extraIds ? new Set(extraIds) : null;
    return nodes.filter(node => {
      if (!node.url || !this.urlAllowed(node.url)) return false;
      if (extra) {
        let scopeNode: BookmarkNode | undefined = node;
        const scopes = new Set<string>();
        let accepted = false;
        while (scopeNode && !scopes.has(scopeNode.id)) {
          if (extra.has(scopeNode.id)) { accepted = true; break; }
          scopes.add(scopeNode.id);
          scopeNode = byId.get(scopeNode.parentId);
        }
        if (!accepted) return false;
      }
      const visited = new Set<string>();
      let current: BookmarkNode | undefined = node;
      while (current && !visited.has(current.id)) {
        if (!current.url && settings.folderIds.includes(current.id)) return true;
        visited.add(current.id);
        current = byId.get(current.parentId);
      }
      return false;
    });
  }

  private async cancelled(context: TaskHandlerContext): Promise<boolean> {
    const state = (await this.dependencies.tasks.get(context.task.id))?.state;
    return context.signal.aborted || state === 'cancelled' || state === 'paused';
  }
  private async stopped(context: TaskHandlerContext): Promise<TaskHandlerResult> {
    return { state: (await this.dependencies.tasks.get(context.task.id))?.state === 'paused' ? 'paused' : 'cancelled' };
  }

  private async failTask(context: TaskHandlerContext, errorCode: string) {
    await this.dependencies.tasks.update(context.task.id, {
      input: { ...(context.task.input as object), errorCode }
    });
  }
}

function presentChunk(document: KnowledgeDocument, chunk: KnowledgeChunk): KnowledgeHit {
  return {
    bookmarkId: document.bookmarkId, chunkId: chunk.id, title: document.title, url: document.url,
    documentVersion: document.version, capturedAt: document.capturedAt, excerpt: chunk.text,
    start: chunk.start, end: chunk.end, source: 'original'
  };
}

export function knowledgeUrlAllowed(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
      !isIntranetHost(url.hostname) && !/\.(?:local|internal|localhost)$/i.test(url.hostname) &&
      !/(?:^|\/)(?:login|signin|oauth|sso|checkout|payment|billing)(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

async function boundedModelCall<Value>(
  call: (signal: AbortSignal) => Promise<Value>,
  parent: AbortSignal,
  timeout: number
): Promise<Value> {
  parent.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      call(controller.signal),
      new Promise<never>((_, reject) => {
        onAbort = () => { controller.abort(); reject(parent.reason); };
        parent.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => { controller.abort(); reject(new Error('model_timeout')); }, timeout);
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) parent.removeEventListener('abort', onAbort);
  }
}

function validVector(vector: number[] | undefined, dimensions: number): vector is number[] {
  return Boolean(vector && vector.length === dimensions && vector.every(Number.isFinite) &&
    vector.some(value => value !== 0));
}

async function digestKnowledge(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
