// @vitest-environment node
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KnowledgeVectorStore } from '../../scripts/mcp/vector-store';

let temporaryRoot: string;
let databasePath: string;
const stores: KnowledgeVectorStore[] = [];
const initial = {
  namespace: 'library',
  scopeKey: 'scope-1',
  spaceKey: 'model-1',
  dimensions: 3,
  revision: 1
};

function openStore() {
  const store = new KnowledgeVectorStore(databasePath);
  stores.push(store);
  return store;
}

function seed(store: KnowledgeVectorStore, namespace = 'library') {
  store.begin({ ...initial, namespace });
  store.apply(namespace, { upserts: [{ id: 'shared-id', vector: [1, 0, 0] }], deletes: [] });
  store.commit(namespace, 1);
}

beforeEach(() => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'siftmark-vector-test-'));
  databasePath = join(mkdtempSync(join(temporaryRoot, 'database-')), 'vectors.sqlite');
});

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  const directory = resolve(databasePath, '..');
  const withinRoot = relative(resolve(temporaryRoot), directory);
  // 只清理本用例创建的子目录，拒绝越过临时目录边界。
  if (!withinRoot || withinRoot.startsWith('..') || isAbsolute(withinRoot)) {
    throw new Error('Unsafe temporary cleanup path');
  }
  rmSync(directory, { recursive: true, force: true });
  rmdirSync(temporaryRoot);
});

describe('KnowledgeVectorStore with the real sqlite-vec extension', () => {
  it('starts opt-in checkpoints at the committed revision and completes unchanged targets', () => {
    const store = openStore();
    expect(store.begin({ ...initial, resumable: true })).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 0, complete: false }
    });
    expect(store.begin({ ...initial, namespace: 'empty', revision: 0, resumable: true })).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 0, complete: true }
    });
    seed(store, 'committed');
    expect(store.begin({ ...initial, namespace: 'committed', resumable: true })).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 1, complete: true }
    });
  });

  it('resumes durable pages and partial deletes after close without changing the original delta boundary', () => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    const input = { ...initial, revision: 4, resumable: true };
    expect(store.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 1, complete: false }
    });
    store.apply('library', {
      upserts: [{ id: 'page-one', vector: [0, 1, 0] }],
      deletes: ['shared-id']
    }, { afterRevision: 2, complete: false });
    store.close();
    const reopened = openStore();
    expect(() => reopened.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
    expect(() => reopened.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    reopened.apply('library', {
      upserts: [{ id: 'page-two', vector: [1, 0, 0] }],
      deletes: ['shared-id', 'missing']
    }, { afterRevision: 4, complete: true });
    reopened.commit('library', 4);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([
      { id: 'page-two', score: 1 }, { id: 'page-one', score: 0 }
    ]);
    expect(reopened.query('other', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 4, checkpoint: { afterRevision: 4, complete: true }
    });
    reopened.commit('library', 4);
  });

  it.each([true, false])('enforces per-page checkpoint negotiation for resumable=%s', (resumable) => {
    const store = openStore();
    store.begin({ ...initial, resumable });
    expect(() => store.apply('library', {
      upserts: [{ id: 'unaccepted', vector: [1, 0, 0] }], deletes: []
    }, resumable ? undefined : { afterRevision: 1, complete: true })).toThrow(/checkpoint/i);
    expect(() => store.commit('library', 1)).toThrow(/failed/i);
    expect(() => store.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
  });

  it.each([
    ['regression', { afterRevision: 1, complete: false }],
    ['past target', { afterRevision: 5, complete: false }],
    ['premature complete', { afterRevision: 3, complete: true }],
    ['negative', { afterRevision: -1, complete: false }],
    ['fraction', { afterRevision: 2.5, complete: false }],
    ['NaN', { afterRevision: NaN, complete: false }],
    ['infinity', { afterRevision: Infinity, complete: false }],
    ['unsafe integer', { afterRevision: Number.MAX_SAFE_INTEGER + 1, complete: false }],
    ['non-boolean complete', { afterRevision: 2, complete: 1 }],
    ['missing complete', { afterRevision: 2 }],
    ['null checkpoint', null]
  ])('rejects an invalid page checkpoint: %s', (_name, checkpoint) => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 4, resumable: true };
    store.begin(input);
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 2, complete: false });
    expect(() => store.apply('library', {
      upserts: [{ id: 'invalid-page', vector: [0, 1, 0] }], deletes: ['shared-id']
    }, checkpoint as Parameters<KnowledgeVectorStore['apply']>[2])).toThrow(/checkpoint|revision/i);
    expect(() => store.commit('library', 4)).toThrow(/failed/i);
    store.close();
    expect(openStore().begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
  });

  it('requires an explicitly complete checkpoint before commit and allows unchanged revision reuse', () => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 2, resumable: true };
    store.begin(input);
    expect(() => store.commit('library', 2)).toThrow(/checkpoint|incomplete/i);
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 2, complete: false });
    expect(() => store.commit('library', 2)).toThrow(/checkpoint|incomplete/i);
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 2, complete: true });
    store.close();
    const reopened = openStore();
    expect(() => reopened.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: true }
    });
    reopened.commit('library', 2);
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 2, checkpoint: { afterRevision: 2, complete: true }
    });
    reopened.apply('library', { upserts: [], deletes: [] }, { afterRevision: 2, complete: true });
    reopened.commit('library', 2);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
  });

  it.each([
    { name: 'upsert', delta: { upserts: [{ id: 'late', vector: [0, 1, 0] }], deletes: [] }, complete: true },
    { name: 'delete', delta: { upserts: [], deletes: ['shared-id'] }, complete: true },
    { name: 'clear complete', delta: { upserts: [], deletes: [] }, complete: false }
  ])('seals a completed checkpoint against $name while allowing exact empty retries', ({ delta, complete }) => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 3, resumable: true };
    store.begin(input);
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    expect(() => store.apply('library', delta, { afterRevision: 3, complete })).toThrow(/complete/i);
    expect(() => store.commit('library', 3)).toThrow(/failed/i);
    store.close();
    const reopened = openStore();
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 3, complete: true }
    });
    reopened.commit('library', 3);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
  });

  it.each([false, true])('suspends durable progress and retries with reopen=%s', (reopen) => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 3, resumable: true };
    store.begin(input);
    store.apply('library', {
      upserts: [{ id: 'page-one', vector: [0, 1, 0] }], deletes: []
    }, { afterRevision: 2, complete: false });
    store.suspend('library');
    expect(() => store.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    expect(() => store.commit('library', 3)).toThrow(/active/i);
    expect(() => store.apply('library', { upserts: [], deletes: [] },
      { afterRevision: 3, complete: true })).toThrow(/active/i);
    expect(() => store.suspend('library')).toThrow(/active/i);
    if (reopen) store.close();
    const retry = reopen ? openStore() : store;
    expect(retry.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
    retry.apply('library', { upserts: [], deletes: ['shared-id'] }, { afterRevision: 2, complete: false });
    retry.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    retry.commit('library', 3);
    expect(retry.query('library', [1, 0, 0], 10)).toEqual([{ id: 'page-one', score: 0 }]);
  });

  it('rolls back vectors, deletions and the checkpoint together when SQLite rejects the page', () => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 4, resumable: true };
    store.begin(input);
    store.apply('library', {
      upserts: [{ id: 'page-one', vector: [0, 1, 0] }], deletes: []
    }, { afterRevision: 2, complete: false });
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const inspection = new DatabaseSync(databasePath);
    try {
      // 在最后一条进度写入之后注入 SQLite 失败，验证整页事务而非仅预校验。
      inspection.exec(`CREATE TRIGGER reject_checkpoint AFTER UPDATE OF applied_revision
        ON vector_namespaces WHEN NEW.applied_revision = 4
        BEGIN SELECT RAISE(ABORT, 'injected checkpoint write failure'); END`);
      expect(() => store.apply('library', {
        upserts: [{ id: 'ghost', vector: [0, 0, 1] }],
        deletes: ['shared-id', 'page-one']
      }, { afterRevision: 4, complete: true })).toThrow(/injected checkpoint/i);
      expect(inspection.prepare(`SELECT committed_revision, applied_revision, page_complete, syncing
        FROM vector_namespaces WHERE namespace = 'library'`).get()).toEqual({
        committed_revision: 1, applied_revision: 2, page_complete: 0, syncing: 1
      });
      expect(() => store.commit('library', 4)).toThrow(/failed/i);
      expect(() => store.suspend('library')).toThrow(/failed/i);
      expect(() => store.begin(input)).toThrow(/active/i);
      expect(() => store.apply('library', { upserts: [], deletes: [] },
        { afterRevision: 4, complete: true })).toThrow(/failed/i);
      expect(() => store.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
      inspection.exec('DROP TRIGGER reject_checkpoint');
    } finally {
      inspection.close();
    }
    store.close();
    const reopened = openStore();
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
    reopened.apply('library', { upserts: [], deletes: [] }, { afterRevision: 4, complete: true });
    reopened.commit('library', 4);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([
      { id: 'shared-id', score: 1 }, { id: 'page-one', score: 0 }
    ]);
  });

  it.each([
    { name: 'scope', change: { scopeKey: 'scope-2' } },
    { name: 'model', change: { spaceKey: 'model-2' } },
    { name: 'dimensions', change: { dimensions: 4 } },
    { name: 'higher target', change: { revision: 5 } },
    { name: 'lower target above committed', change: { revision: 2 } },
    { name: 'rollback below committed', change: { revision: 0 } }
  ])('discards old durable progress when $name changes', ({ change }) => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    const input = { ...initial, revision: 4, resumable: true };
    store.begin(input);
    store.apply('library', {
      upserts: [{ id: 'old-page', vector: [0, 1, 0] }], deletes: []
    }, { afterRevision: 2, complete: false });
    store.close();
    const reopened = openStore();
    const changed = { ...input, ...change };
    expect(reopened.begin(changed)).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 0, complete: changed.revision === 0 }
    });
    expect(() => reopened.query('library', Array(changed.dimensions).fill(1), 10)).toThrow(/sync/i);
    if (changed.revision > 0) {
      reopened.apply('library', {
        upserts: [{ id: 'fresh', vector: Array(changed.dimensions).fill(1) }], deletes: []
      }, { afterRevision: changed.revision, complete: true });
    }
    reopened.commit('library', changed.revision);
    expect(reopened.query('library', Array(changed.dimensions).fill(1), 10).map((hit) => hit.id))
      .toEqual(changed.revision > 0 ? ['fresh'] : []);
    expect(reopened.query('other', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
  });

  it.each([
    { sourceResumable: true, nextResumable: undefined },
    { sourceResumable: true, nextResumable: false },
    { sourceResumable: false, nextResumable: true },
    { sourceResumable: false, nextResumable: undefined }
  ])('restarts dirty legacy sessions from zero: $sourceResumable to $nextResumable',
    ({ sourceResumable, nextResumable }) => {
      const store = openStore();
      seed(store);
      store.begin({ ...initial, revision: 3, resumable: sourceResumable });
      store.apply('library', {
        upserts: [{ id: 'old-page', vector: [0, 1, 0] }], deletes: []
      }, sourceResumable ? { afterRevision: 2, complete: false } : undefined);
      store.suspend('library');
      store.close();
      const reopened = openStore();
      expect(reopened.begin({ ...initial, revision: 3, resumable: nextResumable })).toEqual(
        nextResumable
          ? { sinceRevision: 0, checkpoint: { afterRevision: 0, complete: false } }
          : { sinceRevision: 0 }
      );
      reopened.apply('library', {
        upserts: [{ id: 'fresh', vector: [1, 0, 0] }], deletes: []
      }, nextResumable ? { afterRevision: 3, complete: true } : undefined);
      reopened.commit('library', 3);
      expect(reopened.query('library', [1, 0, 0], 10)).toEqual([{ id: 'fresh', score: 1 }]);
    });

  it('keeps checkpoints separate for otherwise identical namespaces', () => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 3, resumable: true };
    store.begin(input);
    store.apply('library', {
      upserts: [{ id: 'library-page', vector: [0, 1, 0] }], deletes: []
    }, { afterRevision: 2, complete: false });
    store.suspend('library');
    expect(store.begin({ ...input, namespace: 'other' })).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 0, complete: false }
    });
    store.apply('other', {
      upserts: [{ id: 'other-page', vector: [1, 0, 0] }], deletes: []
    }, { afterRevision: 1, complete: false });
    store.suspend('other');
    store.close();
    const reopened = openStore();
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
    expect(reopened.begin({ ...input, namespace: 'other' })).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 1, complete: false }
    });
    reopened.apply('other', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    reopened.commit('other', 3);
    expect(() => reopened.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    expect(reopened.query('other', [1, 0, 0], 10)).toEqual([{ id: 'other-page', score: 1 }]);
    reopened.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    reopened.commit('library', 3);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([
      { id: 'shared-id', score: 1 }, { id: 'library-page', score: 0 }
    ]);
  });

  it.each([
    { afterRevision: null, complete: null },
    { afterRevision: null, complete: 0 },
    { afterRevision: 0, complete: 0 },
    { afterRevision: 4, complete: 0 },
    { afterRevision: 2.5, complete: 0 },
    { afterRevision: 2, complete: null },
    { afterRevision: 2, complete: 2 },
    { afterRevision: 2, complete: 1 }
  ])('discards an invalid persisted checkpoint: $afterRevision/$complete', ({ afterRevision, complete }) => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 3, resumable: true };
    store.begin(input);
    store.apply('library', {
      upserts: [{ id: 'old-page', vector: [0, 1, 0] }], deletes: []
    }, { afterRevision: 2, complete: false });
    store.close();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const inspection = new DatabaseSync(databasePath);
    try {
      inspection.prepare(`UPDATE vector_namespaces SET applied_revision = ?, page_complete = ?
        WHERE namespace = 'library'`).run(afterRevision, complete);
    } finally {
      inspection.close();
    }
    const reopened = openStore();
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 0, checkpoint: { afterRevision: 0, complete: false }
    });
    reopened.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    reopened.commit('library', 3);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([]);
  });

  it('rolls back invalid vectors mid-page and retains the last successful checkpoint', () => {
    const store = openStore();
    seed(store);
    const input = { ...initial, revision: 3, resumable: true };
    store.begin(input);
    store.apply('library', { upserts: [], deletes: [] }, { afterRevision: 2, complete: false });
    expect(() => store.apply('library', {
      upserts: [
        { id: 'ghost', vector: [0, 1, 0] },
        { id: 'invalid', vector: [0, 0, 0] }
      ], deletes: ['shared-id']
    }, { afterRevision: 3, complete: true })).toThrow(/nonzero/i);
    expect(() => store.suspend('library')).toThrow(/failed/i);
    expect(() => store.commit('library', 3)).toThrow(/failed/i);
    store.close();
    const reopened = openStore();
    expect(reopened.begin(input)).toEqual({
      sinceRevision: 1, checkpoint: { afterRevision: 2, complete: false }
    });
    reopened.apply('library', { upserts: [], deletes: [] }, { afterRevision: 3, complete: true });
    reopened.commit('library', 3);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
  });

  it('persists committed cosine vectors and the revision across reopening', () => {
    const store = openStore();
    expect(store.begin(initial)).toEqual({ sinceRevision: 0 });
    store.apply('library', {
      upserts: [
        { id: 'aligned', vector: [1, 0, 0] },
        { id: 'orthogonal', vector: [0, 1, 0] },
        { id: 'opposite', vector: [-1, 0, 0] }
      ],
      deletes: []
    });
    store.commit('library', 1);
    store.close();
    const reopened = openStore();
    expect(reopened.query('library', [1, 0, 0], 3)).toEqual([
      { id: 'aligned', score: 1 },
      { id: 'orthogonal', score: 0 },
      { id: 'opposite', score: -1 }
    ]);
    expect(reopened.begin({ ...initial, revision: 2 })).toEqual({ sinceRevision: 1 });
    reopened.commit('library', 2);
  });

  it('applies repeated upserts and deletes idempotently without crossing namespaces', () => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    store.begin({ ...initial, revision: 2 });
    const delta = {
      upserts: [{ id: 'new-id', vector: [0, 1, 0] }],
      deletes: ['shared-id', 'missing']
    };
    store.apply('library', delta);
    store.apply('library', delta);
    store.commit('library', 2);
    expect(store.query('library', [1, 0, 0], 10)).toEqual([{ id: 'new-id', score: 0 }]);
    expect(store.query('other', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
    store.close();
    expect(openStore().query('library', [0, 1, 0], 10)).toEqual([{ id: 'new-id', score: 1 }]);
  });

  it('blocks partial queries, overlapping begin and stale commits until the target commits', () => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    store.begin({ ...initial, revision: 2 });
    store.apply('library', { upserts: [{ id: 'partial', vector: [0, 1, 0] }], deletes: [] });
    expect(() => store.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    expect(() => store.begin({ ...initial, revision: 3 })).toThrow(/sync/i);
    expect(() => store.commit('library', 1)).toThrow(/revision/i);
    expect(store.query('other', [1, 0, 0], 10)).toHaveLength(1);
    store.commit('library', 2);
    expect(store.query('library', [1, 0, 0], 10)).toHaveLength(2);
    expect(() => store.apply('library', { upserts: [], deletes: [] })).toThrow(/sync/i);
    expect(() => store.commit('library', 2)).toThrow(/sync/i);
  });

  it.each([
    { scopeKey: 'scope-2' },
    { spaceKey: 'model-2' },
    { dimensions: 2 },
    { revision: 0 }
  ])('resets only the changed namespace for %j', (change) => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    const input = { ...initial, revision: 2, ...change };
    expect(store.begin(input)).toEqual({ sinceRevision: 0 });
    store.commit('library', input.revision);
    expect(store.query('library', Array.from({ length: input.dimensions }, () => 1), 10)).toEqual([]);
    expect(store.query('other', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
    store.close();
    const reopened = openStore();
    expect(reopened.begin({ ...input, revision: input.revision + 1 })).toEqual({
      sinceRevision: input.revision
    });
    reopened.commit('library', input.revision + 1);
  });

  it('reuses a completed revision without rewriting its vectors', () => {
    const store = openStore();
    seed(store);
    expect(store.begin(initial)).toEqual({ sinceRevision: 1 });
    store.apply('library', { upserts: [], deletes: [] });
    store.commit('library', 1);
    expect(store.query('library', [1, 0, 0], 10)).toEqual([{ id: 'shared-id', score: 1 }]);
  });

  it('discards incomplete persisted changes on the next begin after reopening', () => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    store.begin({ ...initial, revision: 2 });
    store.apply('library', {
      upserts: [{ id: 'partial', vector: [0, 1, 0] }],
      deletes: ['shared-id']
    });
    store.close();
    const reopened = openStore();
    expect(() => reopened.query('library', [1, 0, 0], 10)).toThrow(/sync/i);
    // 即使调用方重试旧游标，已落盘的部分 delta 也必须从零重建。
    expect(reopened.begin(initial)).toEqual({ sinceRevision: 0 });
    reopened.commit('library', 1);
    expect(reopened.query('library', [1, 0, 0], 10)).toEqual([]);
    expect(reopened.query('other', [1, 0, 0], 10)).toHaveLength(1);
  });

  it.each([0, -1, 4097, 1.5, Number.NaN])('rejects invalid dimensions %s before creating a namespace', (dimensions) => {
    const store = openStore();
    expect(() => store.begin({ ...initial, dimensions })).toThrow(/dimensions/i);
    expect(store.begin(initial)).toEqual({ sinceRevision: 0 });
    store.commit('library', 1);
  });

  it.each([
    { namespace: '' },
    { namespace: 'x'.repeat(257) },
    { scopeKey: '' },
    { scopeKey: 'x'.repeat(257) },
    { spaceKey: '' },
    { spaceKey: 'x'.repeat(257) },
    { revision: -1 },
    { revision: 0.5 },
    { revision: Number.NaN },
    { revision: Number.MAX_SAFE_INTEGER + 1 }
  ])('rejects invalid namespace metadata %j', (change) => {
    expect(() => openStore().begin({ ...initial, ...change })).toThrow();
  });

  it.each([[0, 0, 0], [1, 2], [Number.NaN, 0, 1], [Number.POSITIVE_INFINITY, 0, 1], []])(
    'rejects invalid vector %j and never advances a failed sync',
    (...vector) => {
      const store = openStore();
      seed(store);
      store.begin({ ...initial, revision: 2 });
      expect(() => store.apply('library', {
        upserts: [
          { id: 'would-be-partial', vector: [0, 1, 0] },
          { id: 'invalid', vector }
        ],
        deletes: ['shared-id']
      })).toThrow(/vector/i);
      expect(() => store.commit('library', 2)).toThrow(/failed/i);
      store.close();
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
      const inspection = new DatabaseSync(databasePath);
      try {
        expect(inspection.prepare('SELECT committed_revision FROM vector_namespaces').get())
          .toMatchObject({ committed_revision: 1 });
        expect(inspection.prepare('SELECT opaque_id FROM vector_items').all())
          .toEqual([{ opaque_id: 'shared-id' }]);
      } finally {
        inspection.close();
      }
    }
  );

  it.each([0, -1, 101, 1.5, Number.NaN])('rejects invalid query limit %s', (limit) => {
    const store = openStore();
    seed(store);
    expect(() => store.query('library', [1, 0, 0], limit)).toThrow(/limit/i);
  });

  it('validates query vectors even for unknown namespaces and supports dimension bounds', () => {
    const store = openStore();
    expect(() => store.query('missing', [0, 0, 0], 10)).toThrow(/vector/i);
    expect(() => store.query('', [1], 1)).toThrow(/namespace/i);
    expect(store.query('missing', [1], 1)).toEqual([]);
    for (const dimensions of [1, 4096]) {
      const namespace = `dimensions-${dimensions}`;
      const vector = Array.from({ length: dimensions }, () => 1e200);
      store.begin({ ...initial, namespace, dimensions });
      store.apply(namespace, { upserts: [{ id: 'large-finite', vector }], deletes: [] });
      store.commit(namespace, 1);
      expect(store.query(namespace, vector, 100)[0]?.score).toBeCloseTo(1, 5);
    }
    seed(store);
    expect(() => store.query('library', [1], 1)).toThrow(/vector/i);
    expect(() => store.query('library', [Number.NaN, 1, 1], 1)).toThrow(/vector/i);
  });

  it.each(['', 'x'.repeat(257)])('rejects invalid opaque upsert/delete IDs %j', (id) => {
    const store = openStore();
    store.begin(initial);
    expect(() => store.apply('library', {
      upserts: [{ id, vector: [1, 0, 0] }], deletes: []
    })).toThrow(/id/i);
    store.close();
    const reopened = openStore();
    reopened.begin(initial);
    expect(() => reopened.apply('library', { upserts: [], deletes: [id] })).toThrow(/id/i);
  });

  it('clears one namespace or all namespaces, including pending syncs, durably', () => {
    const store = openStore();
    seed(store);
    seed(store, 'other');
    store.begin({ ...initial, namespace: 'different-dimension', dimensions: 2 });
    store.apply('different-dimension', { upserts: [{ id: 'two', vector: [1, 0] }], deletes: [] });
    store.commit('different-dimension', 1);
    store.begin({ ...initial, revision: 2 });
    store.clear('library');
    expect(() => store.commit('library', 2)).toThrow(/sync/i);
    expect(store.query('library', [1, 0, 0], 10)).toEqual([]);
    expect(store.query('other', [1, 0, 0], 10)).toHaveLength(1);
    store.clear('missing');
    expect(() => store.clear('')).toThrow(/namespace/i);
    store.clear();
    store.close();
    const reopened = openStore();
    expect(reopened.query('other', [1, 0, 0], 10)).toEqual([]);
    expect(reopened.query('different-dimension', [1, 0], 10)).toEqual([]);
    expect(reopened.begin(initial)).toEqual({ sinceRevision: 0 });
    reopened.commit('library', 1);
  });

  it('refuses nonempty deltas when reusing the same committed revision', () => {
    const store = openStore();
    seed(store);
    store.begin(initial);
    expect(() => store.apply('library', {
      upserts: [{ id: 'unexpected', vector: [0, 1, 0] }], deletes: []
    })).toThrow(/revision/i);
    expect(() => store.commit('library', 1)).toThrow(/failed/i);
  });

  it('keeps the cursor and entire batch unchanged on a real SQLite write failure', () => {
    const store = openStore();
    seed(store);
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const inspection = new DatabaseSync(databasePath);
    try {
      inspection.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON vector_items
        WHEN NEW.opaque_id = 'fail'
        BEGIN SELECT RAISE(ABORT, 'injected SQLite failure'); END`);
      store.begin({ ...initial, revision: 2 });
      expect(() => store.apply('library', {
        upserts: [
          { id: 'rolled-back', vector: [0, 1, 0] },
          { id: 'fail', vector: [1, 0, 0] }
        ], deletes: []
      })).toThrow(/injected SQLite failure/);
      expect(() => store.commit('library', 2)).toThrow(/failed/i);
      expect(inspection.prepare('SELECT committed_revision FROM vector_namespaces').get())
        .toMatchObject({ committed_revision: 1 });
      expect(inspection.prepare('SELECT opaque_id FROM vector_items').all())
        .toEqual([{ opaque_id: 'shared-id' }]);
    } finally {
      inspection.close();
    }
  });

  it('persists a real SQLite schema revision and rejects unsupported future schemas', () => {
    const store = openStore();
    seed(store);
    store.close();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const inspection = new DatabaseSync(databasePath);
    try {
      expect(inspection.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 2 });
      inspection.exec('PRAGMA user_version = 3');
      expect(() => openStore()).toThrow(/schema/i);
      expect(inspection.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 3 });
    } finally {
      inspection.close();
    }
  });

  it('migrates a schema v1 cache without inventing resumable progress', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const legacy = new DatabaseSync(databasePath);
    try {
      legacy.exec(`
        CREATE TABLE vector_namespaces (
          namespace_id INTEGER PRIMARY KEY,
          namespace TEXT NOT NULL UNIQUE,
          scope_key TEXT NOT NULL,
          space_key TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          committed_revision INTEGER NOT NULL,
          target_revision INTEGER NOT NULL,
          syncing INTEGER NOT NULL
        );
        CREATE TABLE vector_items (
          vector_id INTEGER PRIMARY KEY,
          namespace_id INTEGER NOT NULL REFERENCES vector_namespaces(namespace_id),
          opaque_id TEXT NOT NULL,
          UNIQUE(namespace_id, opaque_id)
        );
        INSERT INTO vector_namespaces VALUES (1, 'library', 'scope-1', 'model-1', 3, 1, 1, 0);
        INSERT INTO vector_namespaces VALUES (2, 'dirty', 'scope-1', 'model-1', 3, 1, 3, 1);
        PRAGMA user_version = 1;
      `);
    } finally {
      legacy.close();
    }
    const store = openStore();
    const inspection = new DatabaseSync(databasePath);
    try {
      expect(inspection.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
      expect(inspection.prepare(`SELECT committed_revision, applied_revision, page_complete
        FROM vector_namespaces ORDER BY namespace_id`).all()).toEqual([
        { committed_revision: 1, applied_revision: null, page_complete: null },
        { committed_revision: 1, applied_revision: null, page_complete: null }
      ]);
    } finally {
      inspection.close();
    }
    expect(store.begin({ ...initial, revision: 2 })).toEqual({ sinceRevision: 1 });
    store.commit('library', 2);
    expect(store.begin({ ...initial, namespace: 'dirty', revision: 3 })).toEqual({ sinceRevision: 0 });
    store.commit('dirty', 3);
    store.close();
    expect(openStore().query('library', [1, 0, 0], 10)).toEqual([]);
  });

  it('treats SQL-looking strings as opaque data and fails loudly for a missing trusted DLL', () => {
    expect(() => new KnowledgeVectorStore(databasePath, join(temporaryRoot, 'missing.dll'))).toThrow();
    const store = openStore();
    const namespace = "'; DROP TABLE vector_namespaces; --";
    const id = "'; DELETE FROM vector_items; --";
    store.begin({ ...initial, namespace, scopeKey: namespace, spaceKey: namespace });
    store.apply(namespace, { upserts: [{ id, vector: [1e-300, 0, 0] }], deletes: [] });
    store.commit(namespace, 1);
    expect(store.query(namespace, [1, 0, 0], 1)).toEqual([{ id, score: 1 }]);
    seed(store);
    expect(store.query('library', [1, 0, 0], 1)).toHaveLength(1);
  });
});
