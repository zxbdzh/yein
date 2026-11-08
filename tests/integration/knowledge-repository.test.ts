// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import {
  ChromeKnowledgeSettingsRepository,
  DEFAULT_KNOWLEDGE_SETTINGS,
  KNOWLEDGE_SETTINGS_KEY
} from '../../src/knowledge/settings';
import { chunkKnowledgeText } from '../../src/knowledge/chunk-text';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
});

function setup() {
  const database = openSiftmarkDatabase(`knowledge-repository-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, repository: new KnowledgeRepository(database) };
}

const input = (bookmarkId = 'guide', text = 'Hello 类型收窄') => ({
  bookmarkId, url: `https://example.com/${bookmarkId}`, title: 'Guide',
  text, capturedAt: 123, truncated: false
});

function settingsStore(initial: unknown = undefined) {
  const values: Record<string, unknown> = { [KNOWLEDGE_SETTINGS_KEY]: initial };
  return new ChromeKnowledgeSettingsRepository({
    get: async key => structuredClone({ [key]: values[key] }),
    set: async items => { Object.assign(values, structuredClone(items)); }
  });
}

describe('knowledge settings', () => {
  it('defaults to explicit opt-in and round-trips an authorized scope without duplicate folders', async () => {
    const settings = settingsStore();
    expect(await settings.get()).toEqual({
      enabled: false, folderIds: [], autoCapture: false,
      allowModelContent: false, allowRerankContent: false,
      maxBytes: 67108864, profileId: ''
    });
    const selected = { ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work', 'work', 'notes'] };
    await settings.save(selected);
    const result = await settings.get();
    expect(result).toEqual({ ...selected, folderIds: ['work', 'notes'] });
    result.folderIds.push('private');
    expect((await settings.get()).folderIds).toEqual(['work', 'notes']);
  });

  it.each([
    { enabled: true },
    { folderIds: [''] },
    { folderIds: Array.from({ length: 101 }, (_, index) => `folder-${index}`) },
    { maxBytes: 1048575 },
    { maxBytes: 536870913 },
    { maxBytes: 1048576.5 },
    { maxBytes: Infinity },
    { profileId: 'x'.repeat(257) },
    { apiKey: 'unrecognized-field' },
    { enabled: 'true' }
  ])('rejects invalid configuration atomically and fails closed on stored data: %j', async patch => {
    const settings = settingsStore();
    await expect(settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, ...patch } as never)).rejects.toThrow('Invalid knowledge settings');
    expect(await settings.get()).toEqual(DEFAULT_KNOWLEDGE_SETTINGS);
    expect(await settingsStore({ ...DEFAULT_KNOWLEDGE_SETTINGS, ...patch }).get()).toEqual(DEFAULT_KNOWLEDGE_SETTINGS);
  });

  it.each([1048576, 536870912])('accepts the inclusive capacity boundary %i', async maxBytes => {
    const settings = settingsStore();
    await settings.save({ ...DEFAULT_KNOWLEDGE_SETTINGS, maxBytes, profileId: 'p'.repeat(256) });
    expect((await settings.get()).maxBytes).toBe(maxBytes);
  });
});

describe('knowledge chunking', () => {
  it('keeps exact UTF16 offsets, 150-character overlap, stable identities and search tokens', () => {
    const text = `  English 类型收窄\n${'x'.repeat(2200)}  `;
    const chunks = chunkKnowledgeText('bookmark', text, 'v1');
    expect(chunks.map(chunk => [chunk.start, chunk.end])).toEqual([[0, 1000], [850, 1850], [1700, 2217]]);
    for (const [ordinal, chunk] of chunks.entries()) {
      expect(chunk).toMatchObject({
        id: `bookmark:v1:${ordinal}`, bookmarkId: 'bookmark',
        documentVersion: 'v1', ordinal, text: text.slice(chunk.start, chunk.end)
      });
    }
    expect(chunks[0]?.tokens).toEqual(expect.arrayContaining(['english', '类型', '型收', '收窄']));
    expect(chunkKnowledgeText('bookmark', '', 'v1')).toEqual([]);
  });

  it('prefers complete paragraphs while always advancing past short paragraph boundaries', () => {
    const text = `${'a'.repeat(598)}\n\n${'b'.repeat(1400)}`;
    const chunks = chunkKnowledgeText('b', text, 'v');
    expect(chunks.map(chunk => [chunk.start, chunk.end])).toEqual([[0, 600], [450, 1450], [1300, 2000]]);
    expect(chunkKnowledgeText('b', `a\n\n${'b'.repeat(1000)}`, 'v')).toHaveLength(2);
  });

  it.each([849, 999])('never splits a surrogate pair at the end or overlapping start (%i)', prefixLength => {
    const text = `${'x'.repeat(prefixLength)}😀${'尾'.repeat(1600)}  `;
    const chunks = chunkKnowledgeText('b', text, 'v');
    expect(chunks.at(-1)?.end).toBe(text.length);
    for (const chunk of chunks) {
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end));
      expect(chunk.text.length).toBeLessThanOrEqual(1000);
      expect(chunk.text.isWellFormed()).toBe(true);
    }
    expect(chunks.map(chunk => chunk.start)).toEqual([...new Set(chunks.map(chunk => chunk.start))]);
  });
});

describe('knowledge repository', () => {
  it.each([false, true])('finds authorized changes beyond a full batch of excluded rows (deleted=%s)', async deleted => {
    const { repository } = setup();
    const excluded = await repository.put(input('excluded', 'x'.repeat(18_000)), 100_000);
    await repository.saveVectors('excluded', excluded.version, 'space',
      (await repository.chunks('excluded')).map(chunk => ({ chunkId: chunk.id, vector: [1, 0] })));
    if (deleted) await repository.remove('excluded');
    const selected = await repository.put(input('selected'), 100_000);
    const chunks = await repository.chunks('selected');
    await repository.saveVectors('selected', selected.version, 'space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [0, 1] })));
    const page = await repository.delta('space', 0, (await repository.state()).revision, ['selected'], 0, 20);
    expect(page.upserts.map(vector => vector.chunkId)).toEqual(chunks.map(chunk => chunk.id));
    expect(page.deletes).toEqual([]);
    expect(page.nextOffset).toBeNull();
  });

  it.each([
    { text: 'changed body' }, { url: 'https://example.com/moved' }, { title: 'Renamed' },
    { capturedAt: 999 }, { truncated: true }
  ])('advances the session revision for an unindexed document change: %j', async change => {
    const { repository } = setup();
    await repository.put(input(), 10000);
    const before = await repository.state();
    await repository.put({ ...input(), ...change }, 10000);
    expect((await repository.state()).revision).toBeGreaterThan(before.revision);
  });

  it('advances the session revision when deleting an unindexed document', async () => {
    const { repository } = setup();
    await repository.put(input(), 10000);
    const before = await repository.state();
    await repository.remove('guide');
    expect((await repository.state()).revision).toBeGreaterThan(before.revision);
  });

  it('fits at least twenty 384-dimensional vectors in one native response page', async () => {
    const { repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(18_000)), 100_000);
    const chunks = await repository.chunks('guide');
    const vector = Array.from({ length: 384 }, () => -1.2345678901234567e-100);
    await repository.saveVectors('guide', document.version, 'space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector })));

    const page = await repository.delta('space', 0, (await repository.state()).revision, ['guide'], 0, 100);

    expect(page.upserts.length).toBeGreaterThanOrEqual(20);
    expect(page.upserts.map(row => row.chunkId)).toEqual(chunks.map(chunk => chunk.id));
    expect(page.nextOffset).toBeNull();
    expect(Buffer.byteLength(JSON.stringify({ ok: true, data: page }), 'utf8')).toBeLessThan(1_048_576);
  });

  it('delivers every vector once across pages without loading already emitted payloads again', async () => {
    const { database, repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(18_000)), 100_000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 2, 3] })));
    const readIds: string[] = [];
    database.knowledgeVectors.hook('reading', row => {
      readIds.push(row.id);
      return row;
    });
    const emitted = new Set<string>();
    let cursor = 0;
    do {
      readIds.length = 0;
      const page = await repository.delta('space', 0, (await repository.state()).revision, ['guide'], cursor, 5);
      expect(readIds.filter(id => emitted.has(id))).toEqual([]);
      for (const row of page.upserts) {
        expect(emitted.has(row.id)).toBe(false);
        emitted.add(row.id);
      }
      if (page.nextOffset === null) break;
      expect(page.nextOffset).toBeGreaterThan(cursor);
      cursor = page.nextOffset;
    } while (cursor > 0);
    expect([...emitted]).toEqual(chunks.map(chunk => `space:${chunk.id}`));
  });

  it('rebuilds deleted IDs correctly across pages and suppresses same-page deletes for their latest upserts', async () => {
    const { repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(1800)), 100_000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 0, 0] })));
    const before = (await repository.state()).revision;
    const mirror = new Map((await repository.vectors('space', ['guide'])).map(row => [row.id, row.vector]));
    await repository.remove('guide');
    const rebuilt = await repository.put(input('guide', 'x'.repeat(1800)), 100_000);
    await repository.saveVectors('guide', rebuilt.version, 'space',
      chunks.map(chunk => ({ chunkId: chunk.id, vector: [0, 1, 0] })));
    const until = (await repository.state()).revision;
    let cursor = 0;
    const emitted: string[] = [];
    do {
      const page = await repository.delta('space', before, until, ['guide'], cursor, 1);
      for (const id of page.deletes) mirror.delete(id);
      for (const row of page.upserts) {
        emitted.push(row.id);
        mirror.set(row.id, row.vector);
      }
      if (page.nextOffset === null) break;
      cursor = page.nextOffset;
    } while (cursor > 0);
    const current = await repository.vectors('space', ['guide']);
    expect([...mirror]).toEqual(current.map(row => [row.id, row.vector]));
    expect(new Set(emitted).size).toBe(current.length);
    expect(await repository.delta('space', before, until, ['guide'])).toEqual({
      upserts: current, deletes: [], nextOffset: null
    });
  });

  it('persists one UUID epoch and empty state across concurrent callers and database reopening', async () => {
    const { database, repository } = setup();
    const states = await Promise.all([repository.state(), repository.state()]);
    expect(states[0]).toMatchObject({ id: 'state', revision: 0, bytes: 0 });
    expect(states[0]?.epoch).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    expect(states[1]).toEqual(states[0]);
    database.close();
    await database.open();
    expect(await new KnowledgeRepository(database).state()).toEqual(states[0]);
  });

  it('stores canonical plaintext, deterministic versioned chunks and exact UTF8 byte accounting', async () => {
    const { database, repository } = setup();
    const text = '  Hello\r\n类型\0收窄  \n\n  body\t ';
    const canonical = '  Hello\n类型收窄  \n\n  body\t ';
    const before = Date.now();
    const document = await repository.put(input('guide', text), 1000);
    expect(document).toEqual({
      ...input('guide', canonical),
      version: createHash('sha256').update(JSON.stringify({ text: canonical, extractionVersion: 1 })).digest('hex'),
      bytes: new TextEncoder().encode(canonical).byteLength,
      extractionVersion: 1, updatedAt: expect.any(Number)
    });
    expect(document.updatedAt).toBeGreaterThanOrEqual(before);
    expect(await repository.get('guide')).toEqual(document);
    expect(await repository.get('unknown')).toBeUndefined();
    expect(await repository.list()).toEqual([document]);
    expect(await repository.chunks('guide')).toEqual(chunkKnowledgeText('guide', canonical, document.version));
    expect(await repository.chunks('unknown')).toEqual([]);
    expect((await repository.state()).bytes).toBe(document.bytes);
    expect(await database.bookmarkMetadata.count()).toBe(0);
    expect(await database.searchIndex.count()).toBe(0);
  });

  it('truncates at 200000 UTF16 units without breaking a surrogate pair and preserves supplied truncation', async () => {
    const { repository } = setup();
    const document = await repository.put(input('long', `${'x'.repeat(199999)}😀tail`), 1000000);
    expect(document.text.length).toBe(199999);
    expect(document.text.isWellFormed()).toBe(true);
    expect(document.truncated).toBe(true);
    expect((await repository.chunks('long')).every(chunk => chunk.text.isWellFormed())).toBe(true);
    expect((await repository.put({ ...input('short'), truncated: true }, 1000000)).truncated).toBe(true);
  });

  it('atomically rejects over-capacity writes and serializes concurrent puts against the live byte total', async () => {
    const { database, repository } = setup();
    const document = await repository.put(input('first', '中文'), 12);
    const before = await repository.state();
    await expect(repository.put(input('first', '中文中文中文'), 12)).rejects.toThrow('Knowledge capacity exceeded');
    expect(await repository.get('first')).toEqual(document);
    expect(await repository.state()).toEqual(before);
    expect(await repository.chunks('first')).toEqual(chunkKnowledgeText('first', '中文', document.version));
    const otherConnection = openSiftmarkDatabase(database.name);
    try {
      const competing = new KnowledgeRepository(otherConnection);
      const results = await Promise.allSettled([
        repository.put(input('second', '中文'), 12),
        competing.put(input('third', '中文'), 12)
      ]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
      expect((await repository.state()).bytes).toBe(12);
      expect(await repository.list()).toHaveLength(2);
    } finally {
      otherConnection.close();
    }
  });

  it('saves idempotent vectors with global revisions and returns only explicitly authorized bookmarks in a space', async () => {
    const { repository } = setup();
    const document = await repository.put(input(), 1000);
    const [chunk] = await repository.chunks('guide');
    if (!chunk) throw new Error('Missing fixture chunk');
    const initialRevision = (await repository.state()).revision;
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk.id, vector: [0.5, -1] }]);
    const [saved] = await repository.vectors('space', ['guide', 'guide']);
    expect(saved).toEqual({
      id: `space:${chunk.id}`, chunkId: chunk.id, bookmarkId: 'guide',
      documentVersion: document.version, spaceKey: 'space',
      dimensions: 2, vector: [0.5, -1], revision: initialRevision + 1
    });
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk.id, vector: [0.5, -1] }]);
    expect((await repository.state()).revision).toBe(initialRevision + 1);
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk.id, vector: [0.5, -2] }]);
    expect((await repository.vectors('space', ['guide']))[0]?.revision).toBe(initialRevision + 2);
    await repository.saveVectors('guide', document.version, 'other', [{ chunkId: chunk.id, vector: [1] }]);
    expect((await repository.state()).revision).toBe(initialRevision + 3);
    expect(await repository.vectors('space', ['unknown'])).toEqual([]);
    expect(await repository.vectors('space', [])).toEqual([]);
    expect(await repository.vectors('unknown', ['guide'])).toEqual([]);
  });

  it.each<[string, number[]]>([
    ['empty', []], ['zero', [0, 0]], ['NaN', [NaN, 1]],
    ['infinite', [Infinity, 1]], ['negative infinity', [-Infinity, 1]],
    ['too wide', Array.from({ length: 4097 }, () => 1)]
  ])('rejects %s vectors without committing earlier batch entries', async (_label, vector) => {
    const { database, repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(1500)), 2000);
    const chunks = await repository.chunks('guide');
    const entries = chunks.map(chunk => ({ chunkId: chunk.id, vector: [1, 2] }));
    await repository.saveVectors('guide', document.version, 'space', entries);
    const before = await repository.vectors('space', ['guide']);
    const state = await repository.state();
    await expect(repository.saveVectors('guide', document.version, 'space', [
      { chunkId: chunks[0]!.id, vector: [3, 4] }, { chunkId: chunks[1]!.id, vector }
    ])).rejects.toThrow();
    expect(await repository.vectors('space', ['guide'])).toEqual(before);
    expect(await repository.state()).toEqual(state);
    expect(await database.knowledgeTombstones.count()).toBe(0);
  });

  it('rejects stale versions, foreign chunks, mixed dimensions, duplicate chunks and invalid space keys', async () => {
    const { repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(1500)), 10000);
    await repository.put(input('private'), 10000);
    const chunks = await repository.chunks('guide');
    const [foreign] = await repository.chunks('private');
    const initialState = await repository.state();
    const first = chunks[0]!;
    await expect(repository.saveVectors('guide', 'stale', 'space', [{ chunkId: first.id, vector: [1] }])).rejects.toThrow();
    await expect(repository.saveVectors('missing', document.version, 'space', [])).rejects.toThrow();
    await expect(repository.saveVectors('guide', document.version, 'space', [{ chunkId: foreign!.id, vector: [1] }])).rejects.toThrow();
    await expect(repository.saveVectors('guide', document.version, 'space', [{ chunkId: 'missing', vector: [1] }])).rejects.toThrow();
    await expect(repository.saveVectors('guide', document.version, 'space', chunks.map((chunk, index) => ({
      chunkId: chunk.id, vector: index ? [1, 2] : [1]
    })))).rejects.toThrow();
    await expect(repository.saveVectors('guide', document.version, 'space', [
      { chunkId: first.id, vector: [1] }, { chunkId: first.id, vector: [2] }
    ])).rejects.toThrow();
    for (const space of ['', 's'.repeat(257)]) {
      await expect(repository.saveVectors('guide', document.version, space, [{ chunkId: first.id, vector: [1] }])).rejects.toThrow();
      await expect(repository.vectors(space, ['guide'])).rejects.toThrow();
    }
    expect(await repository.vectors('space', ['guide'])).toEqual([]);
    expect(await repository.state()).toEqual(initialState);
    await repository.saveVectors('guide', document.version, 's'.repeat(256), [{
      chunkId: first.id, vector: Array.from({ length: 4096 }, () => -0.1)
    }]);
    expect((await repository.vectors('s'.repeat(256), ['guide']))[0]?.dimensions).toBe(4096);
  });

  it.each(['content', 'url'])('preserves vectors for metadata refresh, but invalidates them on %s changes', async change => {
    const { database, repository } = setup();
    const document = await repository.put(input(), 1000);
    const [chunk] = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk!.id, vector: [1] }]);
    await repository.saveVectors('guide', document.version, 'other', [{ chunkId: chunk!.id, vector: [2] }]);
    const oldVectors = await database.knowledgeVectors.toArray();
    const beforeRefresh = (await repository.state()).revision;
    const refreshed = await repository.put({
      ...input(), title: 'New title', capturedAt: 456, text: 'Hello 类型收窄\0'
    }, 1000);
    expect(refreshed).toMatchObject({ version: document.version, title: 'New title', capturedAt: 456 });
    expect(await database.knowledgeVectors.toArray()).toEqual(oldVectors);
    const refreshedRevision = (await repository.state()).revision;
    expect(refreshedRevision).toBeGreaterThan(beforeRefresh);
    const changed = await repository.put({
      ...input(), ...(change === 'content' ? { text: 'New body' } : { url: 'https://example.com/changed' })
    }, 1000);
    expect(await database.knowledgeVectors.count()).toBe(0);
    const tombstones = await database.knowledgeTombstones.toArray();
    expect(tombstones).toHaveLength(2);
    expect(tombstones.map(row => row.revision).sort()).toEqual([refreshedRevision + 1, refreshedRevision + 2]);
    expect(tombstones.map(row => row.spaceKey).sort()).toEqual(['other', 'space']);
    expect(tombstones.every(row => row.chunkId === chunk!.id && row.bookmarkId === 'guide')).toBe(true);
    expect(await repository.chunks('guide')).toEqual(chunkKnowledgeText('guide', changed.text, changed.version));
    expect((await repository.state()).bytes).toBe(new TextEncoder().encode(changed.text).byteLength);
  });

  it('keeps vectors, tombstones and revision unchanged when replacing a vectorized document exceeds capacity', async () => {
    const { database, repository } = setup();
    const document = await repository.put(input('guide', 'old'), 5);
    const [chunk] = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk!.id, vector: [1] }]);
    const before = await repository.state();
    const vectors = await repository.vectors('space', ['guide']);
    await expect(repository.put(input('guide', 'too large'), 5)).rejects.toThrow('Knowledge capacity exceeded');
    expect(await repository.get('guide')).toEqual(document);
    expect(await repository.state()).toEqual(before);
    expect(await repository.vectors('space', ['guide'])).toEqual(vectors);
    expect(await database.knowledgeTombstones.count()).toBe(0);
  });

  it('removes one document atomically, emits vector tombstones and treats a missing document as a no-op', async () => {
    const { database, repository } = setup();
    const document = await repository.put(input(), 1000);
    const kept = await repository.put(input('kept', 'keep'), 1000);
    const [chunk] = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk!.id, vector: [1] }]);
    const beforeRemove = (await repository.state()).revision;
    await repository.remove('guide');
    expect(await repository.get('guide')).toBeUndefined();
    expect(await repository.chunks('guide')).toEqual([]);
    expect(await repository.vectors('space', ['guide'])).toEqual([]);
    expect(await repository.get('kept')).toEqual(kept);
    const state = await repository.state();
    expect(state.bytes).toBe(kept.bytes);
    expect(state.revision).toBeGreaterThan(beforeRemove);
    expect(await database.knowledgeTombstones.toArray()).toEqual([{
      id: expect.any(Number), chunkId: chunk!.id, bookmarkId: 'guide', spaceKey: 'space', revision: beforeRemove + 1
    }]);
    await repository.remove('guide');
    await repository.remove('missing');
    expect(await repository.state()).toEqual(state);
    expect(await database.knowledgeTombstones.count()).toBe(1);
  });

  it('resets index epochs independently from plaintext, then clears only the five knowledge tables', async () => {
    const { database, repository } = setup();
    const metadata = {
      bookmarkId: 'native', summary: 'keep', tags: [], note: '',
      confidence: 'unknown' as const, reason: '', health: 'unchecked' as const, updatedAt: 1
    };
    await database.bookmarkMetadata.put(metadata);
    const search = { id: 'native-search', kind: 'keyword' as const, bookmarkId: 'native', keywordTokens: ['keep'], updatedAt: 1 };
    await database.searchIndex.put(search);
    const document = await repository.put(input(), 1000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunks[0]!.id, vector: [1] }]);
    await repository.remove('guide');
    await repository.put(input(), 1000);
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunks[0]!.id, vector: [2] }]);
    const before = await repository.state();
    await repository.clearIndex();
    const indexReset = await repository.state();
    expect(indexReset).toMatchObject({ revision: 0, bytes: document.bytes });
    expect(indexReset.epoch).not.toBe(before.epoch);
    expect(await repository.get('guide')).toBeDefined();
    expect(await repository.chunks('guide')).toEqual(chunks);
    expect(await database.knowledgeVectors.count()).toBe(0);
    expect(await database.knowledgeTombstones.count()).toBe(0);
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunks[0]!.id, vector: [3] }]);
    expect((await repository.state()).revision).toBe(1);
    await repository.clear();
    const cleared = await repository.state();
    expect(cleared).toMatchObject({ revision: 0, bytes: 0 });
    expect(cleared.epoch).not.toBe(indexReset.epoch);
    expect(await repository.list()).toEqual([]);
    expect(await database.knowledgeChunks.count()).toBe(0);
    expect(await database.knowledgeVectors.count()).toBe(0);
    expect(await database.knowledgeTombstones.count()).toBe(0);
    expect(await database.knowledgeState.count()).toBe(1);
    expect(await database.bookmarkMetadata.get('native')).toEqual(metadata);
    expect(await database.searchIndex.get('native-search')).toEqual(search);
  });

  it('ranks indexed exact English tokens and Chinese bigrams by matched words then chunk ordinal', async () => {
    const { repository } = setup();
    await repository.put(input('best', `JavaScript 类型 ${'x'.repeat(1100)} JavaScript 类型`), 10000);
    await repository.put(input('one', 'JavaScript only'), 10000);
    await repository.put(input('substring', 'JavaScriptish 类型'), 10000);
    await repository.put(input('private', 'JavaScript 类型'), 10000);
    const best = await repository.chunks('best');
    const hits = await repository.lexical('JAVASCRIPT 类型', ['best', 'one', 'substring']);
    expect(hits.slice(0, 2).map(hit => hit.id)).toEqual(best.map(chunk => chunk.id));
    expect(hits.every(hit => hit.score > 0)).toBe(true);
    expect(await repository.lexical('javascript', ['substring'])).toEqual([]);
    expect((await repository.lexical('型收', ['best']))).toEqual([]);
    expect(await repository.lexical('   ', ['best'])).toEqual([]);
    expect(await repository.lexical('javascript', [])).toEqual([]);
    expect(await repository.lexical('javascript', ['unknown'])).toEqual([]);
    expect(await repository.lexical('javascript', ['best', 'one'], 1)).toHaveLength(1);
  });

  it('paginates authorized vector changes in (since, until] order and returns tombstones as vector ids', async () => {
    const { repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(5000)), 10000);
    const chunks = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', chunks.map(chunk => ({ chunkId: chunk.id, vector: [1] })));
    const removed = await repository.put(input('removed'), 10000);
    const [removedChunk] = await repository.chunks('removed');
    await repository.saveVectors('removed', removed.version, 'space', [{ chunkId: removedChunk!.id, vector: [1] }]);
    const hidden = await repository.put(input('private'), 10000);
    const [hiddenChunk] = await repository.chunks('private');
    await repository.saveVectors('private', hidden.version, 'space', [{ chunkId: hiddenChunk!.id, vector: [1] }]);
    await repository.saveVectors('guide', document.version, 'other', [{ chunkId: chunks[0]!.id, vector: [1] }]);
    const beforeDelete = (await repository.state()).revision;
    await repository.remove('removed');
    const afterDelete = (await repository.state()).revision;
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunks[0]!.id, vector: [2] }]);
    const until = (await repository.state()).revision;
    const expected = await repository.vectors('space', ['guide']);
    const first = await repository.delta('space', 0, until, ['guide', 'removed'], 0, 5);
    expect(first.upserts.map(vector => vector.id)).toEqual(chunks.slice(1).map(chunk => `space:${chunk.id}`));
    expect(first.deletes).toEqual([]);
    expect(first.nextOffset).toBe(first.upserts.at(-1)?.revision);
    const second = await repository.delta('space', 0, until, ['guide', 'removed'], first.nextOffset!);
    expect(second.upserts).toEqual(expected.filter(row => row.chunkId === chunks[0]!.id));
    expect(second.deletes).toEqual([`space:${removedChunk!.id}`]);
    expect(second.nextOffset).toBeNull();
    expect(await repository.delta('space', beforeDelete, afterDelete, ['guide', 'removed'])).toEqual({
      upserts: [], deletes: [`space:${removedChunk!.id}`], nextOffset: null
    });
    expect(await repository.delta('space', until, until, ['guide', 'removed'])).toEqual({ upserts: [], deletes: [], nextOffset: null });
    expect(await repository.delta('space', 0, until, ['unknown'])).toEqual({ upserts: [], deletes: [], nextOffset: null });
    expect(await repository.delta('space', 0, until, [])).toEqual({ upserts: [], deletes: [], nextOffset: null });
    expect(await repository.delta('space', 0, until, ['guide'], until)).toEqual({ upserts: [], deletes: [], nextOffset: null });
  });

  it('keeps complete 4096-dimensional pagination below 1 MiB even with the longest finite JSON numbers', async () => {
    const { repository } = setup();
    const document = await repository.put(input('guide', 'x'.repeat(30_000)), 100_000);
    const chunks = await repository.chunks('guide');
    const vector = Array.from({ length: 4096 }, () => -1.0000000000000002e-6);
    await repository.saveVectors('guide', document.version, 'space', chunks.map(chunk => ({ chunkId: chunk.id, vector })));
    const ids: string[] = [];
    let cursor = 0;
    do {
      const page = await repository.delta('space', 0, (await repository.state()).revision, ['guide'], cursor, 100);
      expect(page.upserts.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(JSON.stringify({
        id: crypto.randomUUID(), version: 1, result: { ok: true, data: {
          upserts: page.upserts.map(row => ({ id: row.id, vector: row.vector })),
          deletes: page.deletes, cursor: page.nextOffset === null ? null : crypto.randomUUID(),
          revision: (await repository.state()).revision
        } }
      }) + '\n', 'utf8')).toBeLessThan(1_048_576);
      ids.push(...page.upserts.map(row => row.id));
      if (page.nextOffset === null) break;
      cursor = page.nextOffset;
    } while (cursor > 0);
    expect(ids).toEqual(chunks.map(chunk => `space:${chunk.id}`));
    expect(new Set(ids).size).toBe(ids.length);
    await expect(repository.delta('s'.repeat(257), 0, 6, ['guide'])).rejects.toThrow('Invalid knowledge space');
  });

  it('uses IndexedDB token and compound revision indexes without full object-store scans', async () => {
    const { repository } = setup();
    const document = await repository.put(input(), 1000);
    const [chunk] = await repository.chunks('guide');
    await repository.saveVectors('guide', document.version, 'space', [{ chunkId: chunk!.id, vector: [1] }]);
    const indexCursor = vi.spyOn(IDBIndex.prototype, 'openCursor');
    const indexAll = vi.spyOn(IDBIndex.prototype, 'getAll');
    const storeCursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
    const storeAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    expect(await repository.lexical('hello', ['guide'])).toHaveLength(1);
    expect((await repository.delta('space', 0, (await repository.state()).revision, ['guide'])).upserts).toHaveLength(1);
    expect(new Set([...indexCursor.mock.contexts, ...indexAll.mock.contexts]
      .map(index => index instanceof IDBIndex ? index.name : undefined)))
      .toEqual(new Set(['tokens', '[spaceKey+revision]']));
    expect(storeCursor).not.toHaveBeenCalled();
    expect(storeAll).not.toHaveBeenCalled();
  });

  it('scores at most 5000 indexed candidates, deduplicates multi-token hits and defaults to 50 results', async () => {
    const { database, repository } = setup();
    await database.knowledgeChunks.bulkPut(Array.from({ length: 5001 }, (_, ordinal) => ({
      id: `candidate:${String(ordinal).padStart(4, '0')}`, bookmarkId: 'allowed',
      documentVersion: 'fixture', ordinal, text: 'uncharted plaintext',
      start: 0, end: 20, tokens: ordinal === 5000 ? ['alpha', 'beta'] : ['alpha']
    })));
    expect(await repository.lexical('alpha', ['allowed'])).toHaveLength(50);
    const candidates = await repository.lexical('alpha beta', ['allowed'], 6000);
    expect(candidates).toHaveLength(5000);
    expect(new Set(candidates.map(hit => hit.id)).size).toBe(5000);
    expect(candidates.some(hit => hit.id === 'candidate:5000')).toBe(false);
    expect(await repository.lexical('uncharted', ['allowed'])).toEqual([]);
  });

  it.each([NaN, Infinity, -1, 1.5])('rejects invalid byte budgets (%s) without initializing or changing storage', async maxBytes => {
    const { database, repository } = setup();
    await expect(repository.put(input(), maxBytes)).rejects.toThrow('Invalid knowledge capacity');
    expect(await database.knowledgeState.count()).toBe(0);
    expect(await repository.list()).toEqual([]);
  });

  it('stores an empty document with a zero-byte budget and no chunks', async () => {
    const { repository } = setup();
    const document = await repository.put(input('empty', ''), 0);
    expect(document).toMatchObject({ text: '', bytes: 0, truncated: false });
    expect(await repository.chunks('empty')).toEqual([]);
  });

  it.each([
    { since: NaN, until: 1, offset: 0, limit: 5 },
    { since: 0, until: Infinity, offset: 0, limit: 5 },
    { since: -1, until: 1, offset: 0, limit: 5 },
    { since: 0, until: 1, offset: -1, limit: 5 },
    { since: 0, until: 1, offset: 0.5, limit: 5 },
    { since: 0, until: 1, offset: 0, limit: 0 },
    { since: 0, until: 1, offset: 0, limit: NaN }
  ])('rejects malformed delta windows or pagination before opening an index cursor: %j', async parameters => {
    const { repository } = setup();
    await expect(repository.delta(
      'space', parameters.since, parameters.until, ['guide'], parameters.offset, parameters.limit
    )).rejects.toThrow('Invalid knowledge delta');
  });

  it('never keeps an old-version vector after a concurrent plaintext replacement', async () => {
    const { repository } = setup();
    const oldDocument = await repository.put(input('guide', 'old content'), 1000);
    const [oldChunk] = await repository.chunks('guide');
    const results = await Promise.allSettled([
      repository.put(input('guide', 'replacement'), 1000),
      repository.saveVectors('guide', oldDocument.version, 'space', [{ chunkId: oldChunk!.id, vector: [1] }])
    ]);
    expect(results[0]?.status).toBe('fulfilled');
    expect((await repository.get('guide'))?.text).toBe('replacement');
    expect(await repository.vectors('space', ['guide'])).toEqual([]);
    await expect(repository.saveVectors('guide', oldDocument.version, 'space', [
      { chunkId: oldChunk!.id, vector: [1] }
    ])).rejects.toThrow('Stale knowledge document');
  });

  it('keeps one vector dimension for an existing space across batches and bookmarks', async () => {
    const { repository } = setup();
    const first = await repository.put(input('first'), 1000);
    const second = await repository.put(input('second'), 1000);
    const [firstChunk] = await repository.chunks('first');
    const [secondChunk] = await repository.chunks('second');
    await repository.saveVectors('first', first.version, 'space', [{ chunkId: firstChunk!.id, vector: [1, 2] }]);
    const state = await repository.state();
    await expect(repository.saveVectors('second', second.version, 'space', [
      { chunkId: secondChunk!.id, vector: [1] }
    ])).rejects.toThrow('Invalid knowledge vectors');
    await expect(repository.saveVectors('first', first.version, 'space', [
      { chunkId: firstChunk!.id, vector: [1] }
    ])).rejects.toThrow('Invalid knowledge vectors');
    expect(await repository.state()).toEqual(state);
    expect((await repository.vectors('space', ['first', 'second'])).map(vector => vector.dimensions)).toEqual([2]);
  });
});
