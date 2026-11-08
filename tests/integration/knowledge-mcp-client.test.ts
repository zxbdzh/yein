// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../scripts/mcp/server';
import { KnowledgeVectorStore } from '../../scripts/mcp/vector-store';
import { createKnowledgeInvoker, invokeKnowledgeNative, type KnowledgeNativeInvoke } from '../../scripts/mcp/knowledge-client';
import type { ExternalCredentials } from '../../src/external/contracts';

const credentials: ExternalCredentials = {
  instanceId: '00000000-0000-4000-8000-000000000001',
  clientId: '00000000-0000-4000-8000-000000000002',
  token: 'test-token-'.repeat(4)
};
const searchId = '00000000-0000-4000-8000-000000000003';
const nextCursor = '00000000-0000-4000-8000-000000000004';
const request = { tool: 'siftmark_search_knowledge', input: { text: '保存的正文', limit: 10 } } as const;
const namespace = `${credentials.instanceId}:${credentials.clientId}`;
const prepared = {
  available: true, searchId, scopeKey: 'scope-1', spaceKey: 'space-1',
  dimensions: 3, revision: 2, queryVector: [1, 0, 0]
};
const citation = {
  bookmarkId: 'bookmark-1', chunkId: 'original-1', title: '保存的文档', url: 'https://example.com',
  documentVersion: 'a'.repeat(64), capturedAt: 100, excerpt: '保存的正文', start: 0, end: 5,
  source: 'original'
};
const final = { ok: true, data: { mode: 'hybrid', results: [citation] } };
const keyword = { ok: true, data: { mode: 'keyword', results: [] } };
const stores: KnowledgeVectorStore[] = [];
const directories: string[] = [];
const cleanups: (() => Promise<void>)[] = [];

async function listen(handler: (socket: Socket) => void) {
  const endpoint = `\\\\.\\pipe\\siftmark-knowledge-test-${randomUUID()}`;
  const server = createServer(handler);
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => { server.off('error', reject); resolve(); });
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  return endpoint;
}

function openStore(path?: string) {
  if (!path) {
    const directory = mkdtempSync(join(tmpdir(), 'siftmark-knowledge-mcp-'));
    directories.push(directory);
    path = join(directory, 'vectors.sqlite');
  }
  const store = new KnowledgeVectorStore(path);
  stores.push(store);
  return { store, path };
}

function native() {
  return vi.fn<KnowledgeNativeInvoke>(async (_credentials, input) => {
    switch (input.tool) {
      case '_knowledge_prepare': return { ok: true, data: prepared };
      case '_knowledge_delta':
        return { ok: true, data: input.input.cursor
          ? { upserts: [{ id: 'original-1', vector: [1, 0, 0] }], deletes: ['removed'], cursor: null, revision: 2 }
          : { upserts: [{ id: 'removed', vector: [0, 1, 0] }], deletes: [], cursor: nextCursor, revision: 2 } };
      case '_knowledge_resolve': return final;
      default: return keyword;
    }
  });
}

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    const withinTemp = relative(resolve(tmpdir()), resolve(directory));
    if (!withinTemp || withinTemp.startsWith('..') || isAbsolute(withinTemp)) throw new Error('Unsafe cleanup');
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('MCP knowledge orchestration at the native boundary', () => {
  it('retries preparation without capability flags when an older extension rejects them', async () => {
    const { store } = openStore();
    const flags: unknown[] = [];
    const legacy = native();
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (identity, call, options) => {
      if (call.tool === '_knowledge_prepare') {
        flags.push(call.input.resumable);
        if (call.input.resumable) return {
          ok: false, error: { code: 'invalid_request', message: 'Unknown option' }
        };
      }
      return legacy(identity, call, options);
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual(final);
    expect(flags).toEqual([true, undefined]);
  });

  it('retains a verified page at the unchanged 60-second deadline and resumes it on the next request', async () => {
    const { store } = openStore();
    let clock = 0;
    let timedOut = false;
    const offsets: number[] = [];
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, resumable: true } };
      if (call.tool === '_knowledge_delta') {
        offsets.push(Number(call.input.afterRevision));
        if (offsets.length === 2) {
          timedOut = true;
          clock = 60_000;
        }
        const complete = Number(call.input.afterRevision) > 0;
        return { ok: true, data: {
          upserts: [{ id: complete ? 'original-1' : 'first', vector: [1, 0, 0] }],
          deletes: [], cursor: complete ? null : nextCursor, revision: 2,
          checkpoint: { afterRevision: complete ? 2 : 1, complete }
        } };
      }
      return call.tool === '_knowledge_resolve' ? final : keyword;
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store, now: () => clock });
    expect(await knowledge(credentials, request))
      .toMatchObject({ ok: true, data: { mode: 'keyword', sync: { state: 'paused', afterRevision: 1 } } });
    expect(timedOut).toBe(true);
    expect(() => store.query(namespace, [1, 0, 0], 10)).toThrow('incomplete');
    clock = 0;
    expect(await knowledge(credentials, request)).toEqual(final);
    expect(offsets).toEqual([0, 1, 1]);
  });

  it('keeps an already committed index when original resolution is temporarily offline', async () => {
    const { store } = openStore();
    let offline = true;
    let pages = 0;
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, resumable: true } };
      if (call.tool === '_knowledge_delta') {
        pages++;
        return { ok: true, data: {
          upserts: [{ id: 'original-1', vector: [1, 0, 0] }], deletes: [], cursor: null, revision: 2,
          checkpoint: { afterRevision: 2, complete: true }
        } };
      }
      if (call.tool === '_knowledge_resolve') return offline
        ? { ok: false, error: { code: 'unavailable', message: 'offline' } } : final;
      return keyword;
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    expect(await knowledge(credentials, request)).toMatchObject({ ok: true, data: { mode: 'keyword' } });
    offline = false;
    expect(await knowledge(credentials, request)).toEqual(final);
    expect(pages).toBe(1);
  });

  it('keeps the completed final page on cancellation and commits it on retry without another transfer', async () => {
    const { store } = openStore();
    const controller = new AbortController();
    const apply = store.apply.bind(store);
    const spy = vi.spyOn(store, 'apply').mockImplementation((current, delta, checkpoint) => {
      apply(current, delta, checkpoint);
      controller.abort();
    });
    let pages = 0;
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, resumable: true } };
      if (call.tool === '_knowledge_delta') {
        pages++;
        return { ok: true, data: {
          upserts: [{ id: 'original-1', vector: [1, 0, 0] }], deletes: [], cursor: null, revision: 2,
          checkpoint: { afterRevision: 2, complete: true }
        } };
      }
      return call.tool === '_knowledge_resolve' ? final : keyword;
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    expect(await knowledge(credentials, request, { signal: controller.signal }))
      .toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(() => store.query(namespace, [1, 0, 0], 10)).toThrow('incomplete');
    spy.mockRestore();
    expect(await knowledge(credentials, request)).toEqual(final);
    expect(pages).toBe(1);
  });

  it.each([
    { afterRevision: 0, complete: false }, { afterRevision: 3, complete: true },
    { afterRevision: 1, complete: true }, { afterRevision: 2, complete: false }, undefined
  ])('clears a malformed checkpoint rather than preserving uncertain progress: %j', async checkpoint => {
    const { store } = openStore();
    const clear = vi.spyOn(store, 'clear');
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, resumable: true } };
      if (call.tool === '_knowledge_delta') return { ok: true, data: {
        upserts: [], deletes: [], cursor: nextCursor, revision: 2, checkpoint
      } };
      return keyword;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request))
      .toMatchObject({ ok: true, data: { mode: 'keyword' } });
    expect(clear).toHaveBeenCalledWith(namespace);
    expect(store.query(namespace, [1, 0, 0], 10)).toEqual([]);
  });

  it.each([
    { scopeKey: 'changed-scope' }, { spaceKey: 'changed-model' }, { revision: 3 }
  ])('drops a checkpoint when scope, model or target revision changes: %j', async change => {
    const { store } = openStore();
    let changed = false;
    let pages = 0;
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return {
        ok: true, data: { ...prepared, ...(changed ? change : {}), resumable: true }
      };
      if (call.tool === '_knowledge_delta') {
        if (changed) {
          expect(call.input.afterRevision).toBe(0);
          return { ok: true, data: {
            upserts: [{ id: 'new', vector: [1, 0, 0] }], deletes: [], cursor: null,
            revision: change.revision ?? 2, checkpoint: { afterRevision: change.revision ?? 2, complete: true }
          } };
        }
        if (pages++ === 0) return { ok: true, data: {
          upserts: [{ id: 'stale', vector: [0, 1, 0] }], deletes: [], cursor: nextCursor,
          revision: 2, checkpoint: { afterRevision: 1, complete: false }
        } };
        return { ok: false, error: { code: 'unavailable', message: 'offline' } };
      }
      return call.tool === '_knowledge_resolve' ? final : keyword;
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    expect(await knowledge(credentials, request)).toMatchObject({ ok: true, data: { mode: 'keyword' } });
    changed = true;
    expect(await knowledge(credentials, request)).toEqual(final);
    expect(store.query(namespace, [1, 0, 0], 10).map(row => row.id)).toEqual(['new']);
  });

  it.each(['unauthorized', 'forbidden', 'malformed'] as const)(
    'discards a saved prefix after a %s response instead of resuming it', async failure => {
      const { store } = openStore();
      let pages = 0;
      let healed = false;
      const clear = vi.spyOn(store, 'clear');
      const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
        if (call.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, resumable: true } };
        if (call.tool === '_knowledge_delta') {
          if (healed) {
            expect(call.input.afterRevision).toBe(0);
            return { ok: true, data: {
              upserts: [], deletes: [], cursor: null, revision: 2,
              checkpoint: { afterRevision: 2, complete: true }
            } };
          }
          if (pages++ === 0) return { ok: true, data: {
            upserts: [{ id: 'stale', vector: [1, 0, 0] }], deletes: [], cursor: nextCursor,
            revision: 2, checkpoint: { afterRevision: 1, complete: false }
          } };
          return failure === 'malformed' ? { ok: true, data: { upserts: 'invalid' } } : {
            ok: false, error: { code: failure, message: failure }
          };
        }
        return call.tool === '_knowledge_resolve' ? final : keyword;
      });
      const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
      await knowledge(credentials, request);
      expect(clear).toHaveBeenCalledWith(namespace);
      healed = true;
      expect(await knowledge(credentials, request)).toEqual(final);
      expect(store.query(namespace, [1, 0, 0], 10)).toEqual([]);
    }
  );

  it('resumes only the saved prefix after a transport outage and SQLite reopen, without querying partial data', async () => {
    const first = openStore();
    let interrupted = true;
    const seen: number[] = [];
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return {
        ok: true, data: { ...prepared, searchId: interrupted ? searchId : nextCursor, resumable: true }
      };
      if (call.tool === '_knowledge_delta') {
        seen.push(Number(call.input.afterRevision ?? 0));
        if (interrupted && seen.length > 1) return {
          ok: false, error: { code: 'unavailable', message: 'transport interrupted' }
        };
        return {
          ok: true, data: Number(call.input.afterRevision ?? 0) === 0
            ? { upserts: [{ id: 'first', vector: [0, 1, 0] }], deletes: [], cursor: nextCursor,
                revision: 2, checkpoint: { afterRevision: 1, complete: false } }
            : { upserts: [{ id: 'original-1', vector: [1, 0, 0] }], deletes: [], cursor: null,
                revision: 2, checkpoint: { afterRevision: 2, complete: true } }
        };
      }
      return call.tool === '_knowledge_resolve' ? final : keyword;
    });
    const query = vi.spyOn(first.store, 'query');
    expect(await createKnowledgeInvoker({ invoke, store: () => first.store })(credentials, request))
      .toMatchObject({ ok: true, data: { mode: 'keyword' } });
    expect(query).not.toHaveBeenCalled();
    first.store.close();
    interrupted = false;
    const reopened = openStore(first.path).store;
    expect(await createKnowledgeInvoker({ invoke, store: () => reopened })(credentials, request)).toEqual(final);
    expect(seen).toEqual([0, 1, 1]);
    expect(reopened.query(namespace, [1, 0, 0], 10).map(row => row.id)).toEqual(['original-1', 'first']);
  });

  it('negotiates compact float32 pages and persists decoded vectors without changing public citations', async () => {
    const { store } = openStore();
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') {
        return { ok: true, data: { ...prepared, vectorEncoding: 'float32-base64' } };
      }
      if (call.tool === '_knowledge_delta') {
        expect(call.input.vectorEncoding).toBe('float32-base64');
        return {
          ok: true, data: {
            vectorEncoding: 'float32-base64',
            upserts: [{ id: 'original-1', vector: 'AACAPwAAAAAAAAAA' }],
            deletes: [], cursor: null, revision: 2
          }
        };
      }
      return call.tool === '_knowledge_resolve' ? final : keyword;
    });

    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual(final);
    expect(store.query(namespace, [1, 0, 0], 10)).toEqual([{ id: 'original-1', score: 1 }]);
  });

  it.each([
    '', '!!!', 'AACAPw==', 'AAAAAAAAAAAAAAAA', 'AACAfwAAAAAAAAAA', 'AADAfwAAAAAAAAAA'
  ])('rejects malformed, nonfinite or zero compact vectors and keeps keyword fallback: %s', async encoded => {
    const { store } = openStore();
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') {
        return { ok: true, data: { ...prepared, vectorEncoding: 'float32-base64' } };
      }
      if (call.tool === '_knowledge_delta') return {
        ok: true, data: {
          vectorEncoding: 'float32-base64', upserts: [{ id: 'untrusted', vector: encoded }],
          deletes: [], cursor: null, revision: 2
        }
      };
      return call.tool === 'siftmark_search_knowledge' ? keyword : final;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request))
      .toMatchObject({ ok: true, data: { mode: 'keyword', degradation: 'vector_backend_unavailable' } });
    expect(store.query(namespace, [1, 0, 0], 10)).toEqual([]);
  });

  it.each([
    ['AACAPw==', 'hybrid'], ['AACAPx==', 'keyword']
  ])('accepts only canonical padding bits for one-dimensional compact vectors: %s', async (encoded, mode) => {
    const { store } = openStore();
    const invoke = vi.fn<KnowledgeNativeInvoke>(async (_identity, call) => {
      if (call.tool === '_knowledge_prepare') return {
        ok: true, data: { ...prepared, dimensions: 1, queryVector: [1], vectorEncoding: 'float32-base64' }
      };
      if (call.tool === '_knowledge_delta') return {
        ok: true, data: {
          vectorEncoding: 'float32-base64', upserts: [{ id: 'original-1', vector: encoded }],
          deletes: [], cursor: null, revision: 2
        }
      };
      return call.tool === 'siftmark_search_knowledge' ? keyword : final;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request))
      .toMatchObject({ ok: true, data: { mode } });
  });

  it('removes a cached namespace when the extension no longer authorizes vector access', async () => {
    const { store } = openStore();
    store.begin({ namespace, scopeKey: 'old', spaceKey: 'space-1', dimensions: 3, revision: 1 });
    store.apply(namespace, { upserts: [{ id: 'old-vector', vector: [1, 0, 0] }], deletes: [] });
    store.commit(namespace, 1);
    const invoke: KnowledgeNativeInvoke = async (_credentials, call) =>
      call.tool === '_knowledge_prepare' ? { ok: true, data: { available: false } } : keyword;
    const client = createKnowledgeInvoker({ invoke, store: () => store });

    expect(await client(credentials, request)).toEqual(keyword);
    expect(store.query(namespace, [1, 0, 0], 10)).toEqual([]);
  });

  it('syncs every page into real persistent SQLite and resolves only committed top-50 hits', async () => {
    const { store, path } = openStore();
    const invoke = native();
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    expect(await knowledge(credentials, request)).toEqual(final);
    expect(invoke.mock.calls.map(([, input]) => input)).toEqual([
      { tool: '_knowledge_prepare', input: { ...request.input, resumable: true } },
      { tool: '_knowledge_delta', input: { searchId, sinceRevision: 0 } },
      { tool: '_knowledge_delta', input: { searchId, sinceRevision: 0, cursor: nextCursor } },
      { tool: '_knowledge_resolve', input: { searchId, hits: [{ id: 'original-1', score: 1 }] } }
    ]);
    expect(store.query(namespace, [1, 0, 0], 50)).toEqual([{ id: 'original-1', score: 1 }]);
    store.close();
    const reopened = openStore(path).store;
    const again = native();
    expect(await createKnowledgeInvoker({ invoke: again, store: () => reopened })(credentials, request)).toEqual(final);
    expect(again.mock.calls.map(([, input]) => input.tool)).toEqual(['_knowledge_prepare', '_knowledge_resolve']);
  });

  it('keeps keyword fallback available even when cleaning the previous native cache fails', async () => {
    const invoke = native();
    invoke.mockImplementationOnce(async () => ({ ok: true, data: { available: false } }));
    const store = vi.fn(() => { throw new Error('SQLite unavailable'); });
    expect(await createKnowledgeInvoker({ invoke, store })(credentials, request)).toEqual(keyword);
    expect(invoke.mock.calls.map(([, input]) => input)).toEqual([
      { tool: '_knowledge_prepare', input: { ...request.input, resumable: true } }, request
    ]);
    expect(store).toHaveBeenCalledTimes(1);
  });

  it('uses direct keyword results when prepare has no query embedding, without marking a local backend failure', async () => {
    const invoke = native();
    invoke.mockImplementationOnce(async () => ({ ok: true, data: { ...prepared, queryVector: [] } }));
    const store = vi.fn(() => { throw new Error('unexpected open'); });
    expect(await createKnowledgeInvoker({ invoke, store })(credentials, request)).toEqual(keyword);
    expect(store).not.toHaveBeenCalled();
    expect(invoke.mock.calls.at(-1)?.[1]).toEqual(request);
  });

  it.each(['open', 'begin', 'apply', 'commit', 'query'] as const)(
    'degrades a local %s failure to keyword results and clears any partial sync before retry',
    async (stage) => {
      const { store } = openStore();
      const invoke = native();
      const factory = vi.fn(() => store);
      if (stage === 'open') factory.mockImplementationOnce(() => { throw new Error(credentials.token); });
      else vi.spyOn(store, stage).mockImplementationOnce(() => { throw new Error(credentials.token); });
      const knowledge = createKnowledgeInvoker({ invoke, store: factory });
      const result = await knowledge(credentials, request);
      expect(result).toEqual({ ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' } });
      expect(JSON.stringify(result)).not.toContain(credentials.token);
      expect(invoke.mock.calls.at(-1)?.[1]).toEqual(request);
      expect(await knowledge(credentials, request)).toEqual(final);
    }
  );

  it.each([
    { ...prepared, dimensions: 2 },
    { ...prepared, queryVector: [0, 0, 0] },
    { ...prepared, queryVector: [Number.NaN, 0, 0] },
    { ...prepared, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...prepared, scopeKey: '' },
    { ...prepared, searchId: '../private' },
    { ...prepared, privatePayload: credentials.token }
  ])('rejects malformed prepare payloads before opening the store: %j', async (data) => {
    const invoke = native();
    invoke.mockImplementationOnce(async () => ({ ok: true, data }));
    const store = vi.fn(() => { throw new Error('unexpected open'); });
    expect(await createKnowledgeInvoker({ invoke, store })(credentials, request)).toEqual({
      ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' }
    });
    expect(store).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(([, input]) => input.tool)).toEqual(['_knowledge_prepare', request.tool]);
  });

  it.each([
    { upserts: [{ id: 'bad', vector: [1, 0] }], deletes: [], cursor: null, revision: 2 },
    { upserts: [], deletes: [], cursor: null, revision: 3 },
    { upserts: [], deletes: [], cursor: 'invalid', revision: 2 },
    { upserts: [], deletes: [''], cursor: null, revision: 2 },
    { upserts: [], deletes: [], cursor: null, revision: 2, vectors: [credentials.token] }
  ])('clears rejected deltas without resolving partial or stale results: %j', async (data) => {
    const { store } = openStore();
    const invoke = native();
    invoke.mockImplementationOnce(async () => ({ ok: true, data: prepared }))
      .mockImplementationOnce(async () => ({ ok: true, data }));
    const result = await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request);
    expect(result).toEqual({ ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' } });
    expect(invoke.mock.calls.some(([, input]) => input.tool === '_knowledge_resolve')).toBe(false);
    expect(store.begin({ namespace, ...prepared })).toEqual({ sinceRevision: 0 });
    store.commit(namespace, 2);
  });

  it('revalidates scope in resolve and falls back without exposing its stale body or private fields', async () => {
    const { store } = openStore();
    const invoke = native();
    invoke.mockImplementation(async (_credentials, input) => {
      if (input.tool === '_knowledge_prepare') return { ok: true, data: prepared };
      if (input.tool === '_knowledge_delta') return {
        ok: true, data: { upserts: [], deletes: [], cursor: null, revision: 2 }
      };
      if (input.tool === '_knowledge_resolve') return {
        ok: false, error: { code: 'forbidden', message: `scope changed ${credentials.token}` }
      };
      return keyword;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual({
      ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' }
    });
  });

  it('forwards other tools and chunk reads through the original invoker without opening SQLite', async () => {
    const invoke = native();
    const store = vi.fn(() => { throw new Error('unexpected open'); });
    const knowledge = createKnowledgeInvoker({ invoke, store });
    const controller = new AbortController();
    const options = { signal: controller.signal };
    for (const input of [
      { tool: 'siftmark_status', input: {} },
      { tool: 'siftmark_get_knowledge_chunk', input: { chunkId: 'original-1' } }
    ] as const) {
      expect(await knowledge(credentials, input, options)).toEqual(keyword);
      expect(invoke.mock.calls.at(-1)).toEqual([credentials, input, options]);
    }
    expect(store).not.toHaveBeenCalled();
  });

  it('serializes one namespace through resolve, while other clients and ordinary reads continue', async () => {
    const { store } = openStore();
    const invoke = native();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let resolving!: () => void;
    const ready = new Promise<void>(resolve => { resolving = resolve; });
    const firstNative = native();
    invoke.mockImplementation(async (current, input, options) => {
      if (current.clientId === credentials.clientId && input.tool === '_knowledge_resolve') {
        resolving();
        await held;
      }
      return firstNative(current, input, options);
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    const first = knowledge(credentials, request);
    await ready;
    const queued = knowledge(credentials, request);
    const otherClient = { ...credentials, clientId: nextCursor };
    expect(await knowledge(otherClient, request)).toEqual(final);
    expect(await knowledge(credentials, { tool: 'siftmark_status', input: {} })).toEqual(keyword);
    expect(invoke.mock.calls.filter(([current, input]) =>
      current.clientId === credentials.clientId && input.tool === '_knowledge_prepare')).toHaveLength(1);
    release();
    expect(await first).toEqual(final);
    expect(await queued).toEqual(final);
  });

  it.each([
    { scopeKey: 'scope-2' },
    { spaceKey: 'space-2' },
    { dimensions: 2, queryVector: [1, 0] },
    { revision: 1 }
  ])('resets a previous index when namespace metadata changes: %j', async (change) => {
    const { store } = openStore();
    const invoke = native();
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    expect(await knowledge(credentials, request)).toEqual(final);
    invoke.mockClear();
    invoke.mockImplementation(async (_current, input) => {
      if (input.tool === '_knowledge_prepare') return { ok: true, data: { ...prepared, ...change } };
      if (input.tool === '_knowledge_delta') return {
        ok: true, data: { upserts: [], deletes: [], cursor: null, revision: change.revision ?? 2 }
      };
      if (input.tool === '_knowledge_resolve') return { ok: true, data: { mode: 'hybrid', results: [] } };
      return keyword;
    });
    expect(await knowledge(credentials, request)).toEqual({ ok: true, data: { mode: 'hybrid', results: [] } });
    expect(invoke.mock.calls[1]?.[1]).toEqual({
      tool: '_knowledge_delta', input: { searchId, sinceRevision: 0 }
    });
    expect(invoke.mock.calls[2]?.[1]).toEqual({ tool: '_knowledge_resolve', input: { searchId, hits: [] } });
  });

  it('never starts a native call for a read already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const invoke = native();
    const { store } = openStore();
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request, {
      signal: controller.signal
    })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('stops waiting for an uncooperative native call on abort, clears partial sync, and unlocks the next search', async () => {
    const { store } = openStore();
    const invoke = native();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const normal = native();
    invoke.mockImplementation(async (current, input, options) => {
      if (input.tool === '_knowledge_delta') {
        entered();
        return new Promise(() => {});
      }
      return normal(current, input, options);
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    const controller = new AbortController();
    const pending = knowledge(credentials, request, { signal: controller.signal });
    await ready;
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(invoke.mock.calls.map(([, input]) => input.tool)).toEqual(['_knowledge_prepare', '_knowledge_delta']);
    invoke.mockImplementation(normal);
    expect(await knowledge(credentials, request)).toEqual(final);
  });

  it('aborts a queued search without taking over or clearing the active namespace', async () => {
    const { store } = openStore();
    const invoke = native();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const normal = native();
    invoke.mockImplementation(async (current, input, options) => {
      if (input.tool === '_knowledge_delta') { entered(); await held; }
      return normal(current, input, options);
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    const first = knowledge(credentials, request);
    await ready;
    const controller = new AbortController();
    const queued = knowledge(credentials, request, { signal: controller.signal });
    controller.abort();
    expect(await queued).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(invoke.mock.calls.filter(([, input]) => input.tool === '_knowledge_prepare')).toHaveLength(1);
    release();
    expect(await first).toEqual(final);
  });

  it('rejects a repeated cursor after at most two pages and never commits partial data', async () => {
    const { store } = openStore();
    const invoke = native();
    let pages = 0;
    invoke.mockImplementation(async (_current, input) => {
      if (input.tool === '_knowledge_prepare') return { ok: true, data: prepared };
      if (input.tool === '_knowledge_delta') {
        if (++pages > 3) throw new Error('Test boundary exhausted; cursor must have been rejected earlier');
        return { ok: true, data: { upserts: [], deletes: [], cursor: nextCursor, revision: 2 } };
      }
      return keyword;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual({
      ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' }
    });
    expect(invoke.mock.calls.filter(([, input]) => input.tool === '_knowledge_delta')).toHaveLength(2);
  }, 1000);

  it('enforces the 60-second wall clock even if the native boundary never settles', async () => {
    vi.useFakeTimers();
    const { store } = openStore();
    const invoke = native();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    invoke.mockImplementation(async (_current, input) => {
      if (input.tool === '_knowledge_prepare') { entered(); return new Promise(() => {}); }
      return keyword;
    });
    const pending = createKnowledgeInvoker({ invoke, store: () => store })(credentials, request);
    await ready;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await pending).toEqual({ ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' } });
    expect(invoke.mock.calls.map(([, input]) => input.tool)).toEqual(['_knowledge_prepare', request.tool]);
  });

  it('carries private synchronization over the real native pipe without expanding public discovery', async () => {
    const frames: unknown[] = [];
    const endpoint = await listen(socket => socket.once('data', frame => {
      frames.push(JSON.parse(frame.toString('utf8')));
      socket.end(`${JSON.stringify({ ok: true, data: prepared })}\n`);
    }));
    expect(await invokeKnowledgeNative(credentials, {
      tool: '_knowledge_prepare', input: request.input
    }, { endpoint })).toEqual({ ok: true, data: prepared });
    expect(frames).toEqual([{
      id: expect.any(String), version: 1, credentials,
      request: { tool: '_knowledge_prepare', input: request.input }
    }]);
  });

  it.each([
    { tool: '_knowledge_resolve', input: { searchId, hits: Array.from({ length: 101 }, () => ({ id: 'a', score: 1 })) } },
    { tool: '_knowledge_delta', input: { searchId, sinceRevision: -1 } },
    { tool: '_knowledge_prepare', input: { ...request.input, extensionPath: 'C:\\untrusted.dll' } }
  ])('rejects invalid private native requests before opening a pipe: %j', async input => {
    expect(await invokeKnowledgeNative(credentials, input as never)).toMatchObject({
      ok: false, error: { code: 'invalid_request' }
    });
  });

  it('bounds a fragmented private response and read abort without leaking credentials or payloads', async () => {
    const endpoint = await listen(socket => {
      socket.write(Buffer.alloc(1024 * 1024 + 1, 97));
    });
    expect(await invokeKnowledgeNative(credentials, { tool: '_knowledge_prepare', input: request.input }, {
      endpoint, timeoutMs: 100
    })).toEqual({ ok: false, error: { code: 'unavailable', message: '本机知识连接暂不可用' } });
    const controller = new AbortController();
    controller.abort();
    expect(await invokeKnowledgeNative(credentials, { tool: '_knowledge_prepare', input: request.input }, {
      endpoint, signal: controller.signal
    })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('returns only validated original citations through real MCP SDK text and structured content', async () => {
    const { store } = openStore();
    const invoke = native();
    const normal = native();
    invoke.mockImplementation(async (current, input, options) => {
      if (input.tool === '_knowledge_resolve') return {
        ok: true, data: {
          ...final.data, queryVector: [1, 0, 0], privatePayload: credentials.token,
          results: [{ ...citation, vector: [1, 0, 0], privatePayload: credentials.token }]
        }
      };
      return normal(current, input, options);
    });
    const knowledge = createKnowledgeInvoker({ invoke, store: () => store });
    const server = createMcpServer({
      credentials, invoke: (current, input, signal) => knowledge(current, input, { signal })
    });
    const client = new Client({ name: 'knowledge-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    cleanups.push(async () => { await client.close(); await server.close(); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const response = await client.callTool({ name: request.tool, arguments: request.input });
    expect(response.structuredContent).toEqual(final);
    expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(final) }]);
    for (const secret of ['queryVector', 'privatePayload', credentials.token, 'vector']) {
      expect(JSON.stringify(response)).not.toContain(secret);
    }
    expect((await client.listTools()).tools).toHaveLength(19);
  });

  it.each([
    { mode: 'hybrid', results: [{ ...citation, source: 'summary' }] },
    { mode: 'hybrid', results: [{ ...citation, end: -1 }] },
    { mode: 'hybrid', results: [{ ...citation, capturedAt: Number.NaN }] },
    { mode: 'hybrid', results: Array.from({ length: 21 }, () => citation) },
    { mode: 'hybrid', results: [{ ...citation, excerpt: undefined }] }
  ])('falls back rather than exposing invalid or summary-only final bodies: %j', async data => {
    const { store } = openStore();
    const invoke = native();
    const normal = native();
    invoke.mockImplementation(async (current, input, options) =>
      input.tool === '_knowledge_resolve' ? { ok: true, data } : normal(current, input, options));
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual({
      ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' }
    });
  });

  it('stops an otherwise valid never-ending stream at 25,000 pages before query or resolve', async () => {
    // 页数上限用外部 store 协议桩，正文与持久化路径已由前面的真实 SQLite 用例覆盖。
    const store = {
      begin: () => ({ sinceRevision: 0 }), apply: () => {}, commit: vi.fn(),
      query: vi.fn(() => []), clear: vi.fn()
    };
    let pages = 0;
    const invoke = native();
    invoke.mockImplementation(async (_current, input) => {
      if (input.tool === '_knowledge_prepare') return { ok: true, data: prepared };
      if (input.tool === '_knowledge_delta') {
        if (++pages > 25_001) throw new Error('Test boundary exhausted');
        return {
          ok: true, data: { upserts: [], deletes: [], cursor: randomUUID(), revision: 2 }
        };
      }
      return keyword;
    });
    expect(await createKnowledgeInvoker({ invoke, store: () => store })(credentials, request)).toEqual({
      ok: true, data: { ...keyword.data, degradation: 'vector_backend_unavailable' }
    });
    expect(pages).toBe(25_000);
    expect(store.commit).not.toHaveBeenCalled();
    expect(store.query).not.toHaveBeenCalled();
    expect(store.clear).toHaveBeenCalledWith(namespace);
  }, 5000);
});
