import type { SiftmarkDatabase } from '../storage/database';
import Dexie from 'dexie';
import { KNOWLEDGE_VECTOR_ENCODING } from './vector-codec';
import { tokenize } from '../search/tokenize';
import { chunkKnowledgeText } from './chunk-text';
import type { KnowledgeChunk, KnowledgeDocument, KnowledgeState, KnowledgeVector } from './types';

type DocumentInput = Pick<KnowledgeDocument, 'bookmarkId' | 'url' | 'title' | 'text' | 'capturedAt' | 'truncated'>;

export class KnowledgeRepository {
  constructor(private readonly db: SiftmarkDatabase) {}

  async state(): Promise<KnowledgeState> {
    return this.db.transaction('rw', this.db.knowledgeState, () => this.ensureState());
  }

  async list(): Promise<KnowledgeDocument[]> {
    return this.db.knowledgeDocuments.toArray();
  }

  async get(bookmarkId: string): Promise<KnowledgeDocument | undefined> {
    return this.db.knowledgeDocuments.get(bookmarkId);
  }

  async documents(bookmarkIds: string[]): Promise<(KnowledgeDocument | undefined)[]> {
    if (bookmarkIds.length > 1000) throw new Error('Knowledge document batch exceeds limit');
    return this.db.knowledgeDocuments.bulkGet(bookmarkIds);
  }

  async chunks(bookmarkId: string): Promise<KnowledgeChunk[]> {
    return (await this.db.knowledgeChunks.where('bookmarkId').equals(bookmarkId).toArray())
      .sort((left, right) => left.ordinal - right.ordinal);
  }

  async put(input: DocumentInput, maxBytes: number, valid?: () => Promise<boolean>): Promise<KnowledgeDocument> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid knowledge capacity');
    const canonical = input.text.replace(/\r\n/g, '\n').replace(/\0/g, '');
    let end = Math.min(canonical.length, 200000);
    const before = canonical.charCodeAt(end - 1);
    const after = canonical.charCodeAt(end);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
    const text = canonical.slice(0, end);
    // WebCrypto 会跨异步任务边界；先算哈希，避免 IndexedDB 提前结束事务。
    const digest = await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(JSON.stringify({ text, extractionVersion: 1 }))
    );
    const version = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const document: KnowledgeDocument = {
      bookmarkId: input.bookmarkId, url: input.url, title: input.title, text, version,
      capturedAt: input.capturedAt, updatedAt: Date.now(),
      bytes: new TextEncoder().encode(text).byteLength,
      truncated: input.truncated || end < canonical.length, extractionVersion: 1
    };
    const chunks = chunkKnowledgeText(input.bookmarkId, text, version);
    return this.db.transaction('rw', [
      this.db.knowledgeDocuments, this.db.knowledgeChunks, this.db.knowledgeState,
      this.db.knowledgeVectors, this.db.knowledgeTombstones, this.db.tasks
    ], async () => {
      // 哈希计算后在事务内复核取消，避免删除已完成后旧采集再次落盘。
      if (valid && !await Dexie.waitFor(valid())) throw new Error('Knowledge capture no longer authorized');
      const state = await this.ensureState();
      const existing = await this.db.knowledgeDocuments.get(input.bookmarkId);
      state.bytes += document.bytes - (existing?.bytes ?? 0);
      if (state.bytes > maxBytes) throw new Error('Knowledge capacity exceeded');
      if (!existing || existing.version !== version || existing.url !== document.url) {
        await this.invalidateVectors(input.bookmarkId, state);
        await this.db.knowledgeChunks.where('bookmarkId').equals(input.bookmarkId).delete();
        await this.db.knowledgeChunks.bulkPut(chunks);
      }
      await this.db.knowledgeDocuments.put(document);
      // 正文和引用元数据也影响搜索快照；不能只让向量写入推进版本。
      state.revision++;
      await this.db.knowledgeState.put(state);
      return document;
    });
  }

  async saveVectors(
    bookmarkId: string, documentVersion: string, spaceKey: string,
    vectors: { chunkId: string; vector: number[] }[],
    valid?: () => Promise<boolean>
  ): Promise<void> {
    assertSpaceKey(spaceKey);
    const entries = vectors.map(entry => ({ chunkId: entry.chunkId, vector: Array.from(entry.vector) }));
    const seen = new Set<string>();
    const dimensions = entries[0]?.vector.length;
    for (const entry of entries) {
      if (seen.has(entry.chunkId) || entry.vector.length !== dimensions
        || entry.vector.length < 1 || entry.vector.length > 4096
        || !entry.vector.every(Number.isFinite) || !entry.vector.some(value => value !== 0)) {
        throw new Error('Invalid knowledge vectors');
      }
      seen.add(entry.chunkId);
    }
    await this.db.transaction('rw', [
      this.db.knowledgeDocuments, this.db.knowledgeChunks,
      this.db.knowledgeVectors, this.db.knowledgeState, this.db.tasks
    ], async () => {
      if (valid && !await Dexie.waitFor(valid())) throw new Error('Knowledge embedding no longer authorized');
      // 必须在同一写事务内重新确认版本，防止异步模型结果覆盖更新后的正文。
      const document = await this.db.knowledgeDocuments.get(bookmarkId);
      if (!document || document.version !== documentVersion) throw new Error('Stale knowledge document');
      const chunks = await this.db.knowledgeChunks.bulkGet(entries.map(entry => entry.chunkId));
      if (chunks.some(chunk => !chunk || chunk.bookmarkId !== bookmarkId
        || chunk.documentVersion !== documentVersion)) throw new Error('Invalid knowledge chunks');
      const existingSpace = await this.db.knowledgeVectors.where('spaceKey').equals(spaceKey).first();
      if (existingSpace && entries.some(entry => entry.vector.length !== existingSpace.dimensions)) {
        throw new Error('Invalid knowledge vectors');
      }
      const state = await this.ensureState();
      for (const entry of entries) {
        const id = `${spaceKey}:${entry.chunkId}`;
        const existing = await this.db.knowledgeVectors.get(id);
        if (existing && existing.vector.length === entry.vector.length
          && existing.vector.every((value, index) => value === entry.vector[index])) continue;
        await this.db.knowledgeVectors.put({
          id, chunkId: entry.chunkId, bookmarkId, documentVersion, spaceKey,
          dimensions: entry.vector.length, vector: entry.vector, revision: ++state.revision
        });
      }
      await this.db.knowledgeState.put(state);
    });
  }

  async vectors(spaceKey: string, bookmarkIds: string[]): Promise<KnowledgeVector[]> {
    assertSpaceKey(spaceKey);
    if (!bookmarkIds.length) return [];
    return this.db.knowledgeVectors.where('bookmarkId').anyOf(bookmarkIds)
      .and(vector => vector.spaceKey === spaceKey).toArray();
  }

  async firstVector(spaceKey: string, bookmarkIds: string[]): Promise<KnowledgeVector | undefined> {
    assertSpaceKey(spaceKey);
    for (const bookmarkId of bookmarkIds) {
      const document = await this.db.knowledgeDocuments.get(bookmarkId);
      if (!document) continue;
      // 主键已包含空间、正文版本和分块；前缀范围只解码一个当前向量，跳过历史空间的大数组。
      const prefix = `${spaceKey}:${bookmarkId}:${document.version}:`;
      const vector = await this.db.knowledgeVectors.where('id').between(prefix, `${prefix}\uffff`).first();
      if (vector) return vector;
    }
    return undefined;
  }

  async vectorsByIds(spaceKey: string, bookmarkIds: string[], ids: string[]): Promise<KnowledgeVector[]> {
    assertSpaceKey(spaceKey);
    if (ids.length > 100) throw new Error('Too many knowledge vector IDs');
    const allowed = new Set(bookmarkIds);
    if (!allowed.size || !ids.length) return [];
    const vectors = await this.db.knowledgeVectors.bulkGet([...new Set(ids)]);
    return vectors.filter((vector): vector is KnowledgeVector =>
      !!vector && vector.spaceKey === spaceKey && allowed.has(vector.bookmarkId));
  }

  async lexical(query: string, bookmarkIds: string[], limit = 50): Promise<{ id: string; score: number }[]> {
    const tokens = tokenize(query);
    if (!tokens.length || !bookmarkIds.length || limit <= 0) return [];
    const allowed = new Set(bookmarkIds);
    const candidates = new Map<string, KnowledgeChunk>();
    // 按词精确读取多值索引，允许 IndexedDB 批量取数，避免逐条游标造成大量异步往返。
    for (const token of [...tokens].sort(compareIds)) {
      const matches = await this.db.knowledgeChunks.where('tokens').equals(token).limit(5000).toArray();
      for (const chunk of matches) {
        if (allowed.has(chunk.bookmarkId)) candidates.set(chunk.id, chunk);
        if (candidates.size === 5000) break;
      }
      if (candidates.size === 5000) break;
    }
    return [...candidates.values()].map(chunk => ({
      id: chunk.id,
      score: tokens.filter(token => chunk.tokens.includes(token)).length + 1 / (chunk.ordinal + 2)
    })).sort((left, right) => right.score - left.score || compareIds(left.id, right.id))
      .slice(0, limit);
  }

  async delta(
    spaceKey: string, sinceRevision: number, untilRevision: number,
    bookmarkIds: string[], offset = 0, limit = 100,
    vectorEncoding?: typeof KNOWLEDGE_VECTOR_ENCODING
  ): Promise<{ upserts: KnowledgeVector[]; deletes: string[]; nextOffset: number | null }> {
    assertSpaceKey(spaceKey);
    if (![sinceRevision, untilRevision, offset, limit].every(Number.isSafeInteger)
      || sinceRevision < 0 || untilRevision < 0 || offset < 0 || limit < 1) {
      throw new Error('Invalid knowledge delta');
    }
    limit = Math.min(limit, vectorEncoding ? 1000 : 100);
    const empty = { upserts: [], deletes: [], nextOffset: null };
    // 保留参数和返回字段名；offset/nextOffset 现在表示最后消费的 revision，而非行数。
    const afterRevision = Math.max(sinceRevision, offset);
    if (!bookmarkIds.length || afterRevision >= untilRevision) return empty;
    const allowed = new Set(bookmarkIds);
    return this.db.transaction('r', [this.db.knowledgeVectors, this.db.knowledgeTombstones], async () => {
      const scoped = async <Entry extends { bookmarkId: string; revision: number }>(
        read: (after: number) => Promise<Entry[]>
      ): Promise<Entry[]> => {
        const result: Entry[] = [];
        let after = afterRevision;
        while (result.length < limit + 1) {
          const batch = await read(after);
          for (const row of batch) if (allowed.has(row.bookmarkId)) result.push(row);
          if (batch.length < limit + 1) break;
          after = batch.at(-1)!.revision;
        }
        return result.slice(0, limit + 1);
      };
      // and/filter 会让 IndexedDB 逐行跨进程游标；先按索引批量读，再在内存过滤授权范围。
      const [vectors, tombstones] = await Promise.all([
        scoped(after => this.db.knowledgeVectors.where('[spaceKey+revision]')
          .between([spaceKey, after], [spaceKey, untilRevision], false, true).limit(limit + 1).toArray()),
        scoped(after => this.db.knowledgeTombstones.where('[spaceKey+revision]')
          .between([spaceKey, after], [spaceKey, untilRevision], false, true).limit(limit + 1).toArray())
      ]);
      const events: { id: string; revision: number; vector?: KnowledgeVector }[] = [
        ...vectors.map(vector => ({ id: vector.id, revision: vector.revision, vector })),
        ...tombstones.map(row => ({ id: `${row.spaceKey}:${row.chunkId}`, revision: row.revision }))
      ];
      events.sort((left, right) => left.revision - right.revision || compareIds(left.id, right.id));
      const page: typeof events = [];
      // 按真实 UTF8 序列化大小计费，给 Native 包装、游标和响应字段保留 16 KiB。
      let bytes = 0;
      for (const event of events.slice(0, limit)) {
        const compactSize = event.vector && vectorEncoding
          ? new TextEncoder().encode(JSON.stringify({ id: event.id, vector: '' })).byteLength +
            4 * Math.ceil(event.vector.dimensions * 4 / 3)
          : null;
        const size = (compactSize ??
          new TextEncoder().encode(JSON.stringify(event.vector ?? event.id)).byteLength) + 1;
        if (bytes + size > 1_048_576 - 16_384) break;
        bytes += size;
        page.push(event);
      }
      if (!page.length && events.length) throw new Error('Knowledge vector exceeds native response budget');
      // 同一片段可能先删除再重建；本页只应用最新事件，避免删除掩盖新向量。
      const latest = new Map<string, typeof page[number]>();
      for (const event of page) latest.set(event.id, event);
      return {
        upserts: [...latest.values()].flatMap(event => event.vector ? [event.vector] : []),
        deletes: [...latest.values()].filter(event => !event.vector).map(event => event.id),
        nextOffset: events.length > page.length ? page.at(-1)!.revision : null
      };
    });
  }

  async remove(bookmarkId: string): Promise<void> {
    await this.db.transaction('rw', [
      this.db.knowledgeDocuments, this.db.knowledgeChunks, this.db.knowledgeVectors,
      this.db.knowledgeTombstones, this.db.knowledgeState
    ], async () => {
      const document = await this.db.knowledgeDocuments.get(bookmarkId);
      if (!document) return;
      const state = await this.ensureState();
      await this.invalidateVectors(bookmarkId, state);
      await this.db.knowledgeChunks.where('bookmarkId').equals(bookmarkId).delete();
      await this.db.knowledgeDocuments.delete(bookmarkId);
      state.bytes -= document.bytes;
      state.revision++;
      await this.db.knowledgeState.put(state);
    });
  }

  async clearIndex(): Promise<void> {
    await this.db.transaction('rw', [
      this.db.knowledgeVectors, this.db.knowledgeTombstones, this.db.knowledgeState
    ], async () => {
      const state = await this.ensureState();
      await this.db.knowledgeVectors.clear();
      await this.db.knowledgeTombstones.clear();
      await this.db.knowledgeState.put({ ...state, revision: 0, epoch: crypto.randomUUID() });
    });
  }

  async clear(): Promise<void> {
    await this.db.transaction('rw', [
      this.db.knowledgeDocuments, this.db.knowledgeChunks, this.db.knowledgeVectors,
      this.db.knowledgeTombstones, this.db.knowledgeState
    ], async () => {
      await this.db.knowledgeDocuments.clear();
      await this.db.knowledgeChunks.clear();
      await this.db.knowledgeVectors.clear();
      await this.db.knowledgeTombstones.clear();
      await this.db.knowledgeState.clear();
      await this.ensureState();
    });
  }

  private async invalidateVectors(bookmarkId: string, state: KnowledgeState): Promise<void> {
    const vectors = await this.db.knowledgeVectors.where('bookmarkId').equals(bookmarkId).toArray();
    for (const vector of vectors) {
      await this.db.knowledgeTombstones.add({
        chunkId: vector.chunkId, bookmarkId, spaceKey: vector.spaceKey, revision: ++state.revision
      });
    }
    await this.db.knowledgeVectors.bulkDelete(vectors.map(vector => vector.id));
  }

  private async ensureState(): Promise<KnowledgeState> {
    const existing = await this.db.knowledgeState.get('state');
    if (existing) return existing;
    const state: KnowledgeState = { id: 'state', revision: 0, bytes: 0, epoch: crypto.randomUUID() };
    await this.db.knowledgeState.put(state);
    return state;
  }
}

function assertSpaceKey(spaceKey: string): void {
  if (!spaceKey || spaceKey.length > 256) throw new Error('Invalid knowledge space');
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
