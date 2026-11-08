import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import {
  externalCredentialsSchema, externalError, externalRequestSchema,
  type ExternalCredentials, type ExternalResult
} from '../../src/external/contracts';
import { knowledgeInternalRequest } from '../../src/knowledge/contracts';
import { decodeKnowledgeVector, KNOWLEDGE_VECTOR_ENCODING } from '../../src/knowledge/vector-codec';
import { invokeNative, type NativeInvokeOptions } from './pipe-client';
import type { KnowledgeVectorStore } from './vector-store';

type PublicRequest = z.infer<typeof externalRequestSchema>;
type NativeRequest = PublicRequest | z.infer<typeof knowledgeInternalRequest>;
export type KnowledgeNativeInvoke = (
  credentials: ExternalCredentials, request: NativeRequest, options?: NativeInvokeOptions
) => Promise<unknown>;
export type KnowledgeVectorBackend = Pick<KnowledgeVectorStore, 'begin' | 'apply' | 'commit' | 'query' | 'clear'>
  & Partial<Pick<KnowledgeVectorStore, 'suspend'>>;

const revision = z.number().int().nonnegative().safe();
const identifier = z.string().min(1).max(256);
const vector = z.array(z.number().finite()).min(1).max(4096)
  .refine(values => values.some(value => value !== 0), '向量不能为空向量');
const preparedSchema = z.object({
  available: z.literal(true), searchId: z.string().uuid(),
  scopeKey: identifier, spaceKey: identifier, dimensions: z.number().int().min(1).max(4096),
  revision, queryVector: z.union([vector, z.tuple([])]),
  vectorEncoding: z.literal(KNOWLEDGE_VECTOR_ENCODING).optional(), resumable: z.literal(true).optional()
}).strict().refine(value => !value.queryVector.length || value.queryVector.length === value.dimensions, '查询维度不一致');
const checkpointSchema = z.object({ afterRevision: revision, complete: z.boolean() }).strict();
const deltaSchema = z.union([z.object({
  upserts: z.array(z.object({ id: identifier, vector }).strict()).max(1000),
  deletes: z.array(identifier).max(1000),
  cursor: z.string().uuid().nullable(), revision, checkpoint: checkpointSchema.optional()
}).strict(), z.object({
  vectorEncoding: z.literal(KNOWLEDGE_VECTOR_ENCODING),
  upserts: z.array(z.object({ id: identifier, vector: z.string().max(21848) }).strict()).max(1000),
  deletes: z.array(identifier).max(1000),
  cursor: z.string().uuid().nullable(), revision, checkpoint: checkpointSchema.optional()
}).strict()]);
const hitSchema = z.object({
  id: identifier, score: z.number().finite().min(-1).max(1)
}).strict();
const citationSchema = z.object({
  bookmarkId: identifier, chunkId: z.string().min(1).max(1024),
  title: z.string().max(10000), url: z.string().url().max(8192),
  documentVersion: z.string().min(1).max(256), capturedAt: z.number().finite().nonnegative(),
  excerpt: z.string().max(100000), start: revision, end: revision, source: z.literal('original')
}).refine(value => value.end >= value.start);
const finalSchema = z.object({
  mode: z.enum(['keyword', 'hybrid']), results: z.array(citationSchema).max(20),
  degradation: z.string().max(256).optional()
});
const resultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.record(z.unknown()) }).strict(),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.enum([
        'unauthorized', 'invalid_request', 'not_found', 'invalid_cursor', 'unavailable',
        'version_mismatch', 'forbidden', 'conflict', 'outcome_unknown'
      ]),
      message: z.string().max(2000)
    }).strict()
  }).strict()
]);
const namespaceQueues = new Map<string, Promise<void>>();

export async function invokeKnowledgeNative(
  credentials: ExternalCredentials, request: NativeRequest, options: NativeInvokeOptions = {}
): Promise<ExternalResult> {
  const publicRequest = externalRequestSchema.safeParse(request);
  if (publicRequest.success) return invokeNative(credentials, publicRequest.data, options);
  const parsedCredentials = externalCredentialsSchema.safeParse(credentials);
  const parsedRequest = knowledgeInternalRequest.safeParse(request);
  if (!parsedCredentials.success || !parsedRequest.success) return externalError('invalid_request', '外部请求无效');
  const unavailable = () => externalError('unavailable', '本机知识连接暂不可用');
  if (options.signal?.aborted) return unavailable();
  const frame = Buffer.from(`${JSON.stringify({
    id: randomUUID(), version: 1, credentials: parsedCredentials.data, request: parsedRequest.data
  })}\n`, 'utf8');
  if (frame.length > 64 * 1024) return externalError('invalid_request', '外部请求无效');
  // 私有 schema 只用于本机通道，不合并到公共 schema 或 MCP 工具发现。
  return new Promise(resolve => {
    const socket = createConnection(options.endpoint ?? `\\\\.\\pipe\\siftmark-bridge-${parsedCredentials.data.instanceId}`);
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (result: ExternalResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', fail);
      socket.destroy();
      resolve(result);
    };
    const fail = () => finish(unavailable());
    const timer = setTimeout(fail, options.timeoutMs ?? 5000);
    options.signal?.addEventListener('abort', fail, { once: true });
    socket.once('error', fail);
    socket.once('end', fail);
    socket.once('close', fail);
    socket.once('connect', () => {
      if (!settled && !options.signal?.aborted) socket.write(frame);
      else fail();
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      const newline = chunk.indexOf(10);
      bytes += newline < 0 ? chunk.length : newline + 1;
      if (bytes > 1024 * 1024) { fail(); return; }
      // 先按字节拼接，中文跨帧时也不破坏原文和引用。
      chunks.push(newline < 0 ? chunk : chunk.subarray(0, newline));
      if (newline < 0) return;
      try {
        finish(resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      } catch {
        fail();
      }
    });
  });
}

function abortable<Value>(pending: Promise<Value>, signal: AbortSignal): Promise<Value> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('Knowledge read interrupted'));
    if (signal.aborted) {
      pending.catch(() => {});
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createKnowledgeInvoker(dependencies: {
  invoke: KnowledgeNativeInvoke;
  store: () => KnowledgeVectorBackend | Promise<KnowledgeVectorBackend>;
  now?: () => number;
}) {
  return async (
    credentials: ExternalCredentials, request: PublicRequest, options: NativeInvokeOptions = {}
  ): Promise<ExternalResult> => {
    if (!externalCredentialsSchema.safeParse(credentials).success || !externalRequestSchema.safeParse(request).success) {
      return externalError('invalid_request', '外部请求无效');
    }
    const unavailable = () => externalError('unavailable', '知识检索暂不可用');
    if (options.signal?.aborted) return unavailable();
    if (request.tool !== 'siftmark_search_knowledge') {
      return resultSchema.parse(await dependencies.invoke(credentials, request, options));
    }
    const clock = dependencies.now ?? (() => performance.now());
    const deadline = clock() + 60_000;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 60_000);
    let interrupted = false;
    let denied = false;
    const check = () => {
      if (clock() >= deadline) controller.abort();
      if (controller.signal.aborted) throw new Error('Knowledge read interrupted');
    };
    const call = async (input: NativeRequest) => {
      check();
      const payload = knowledgeInternalRequest.parse(input);
      let response: unknown;
      try {
        response = await abortable(dependencies.invoke(credentials, payload, {
          ...options, signal: controller.signal
        }), controller.signal);
      } catch (error) {
        interrupted = true;
        throw error;
      }
      check();
      const result = resultSchema.parse(response);
      if (!result.ok) {
        interrupted = result.error.code === 'unavailable';
        denied = result.error.code === 'unauthorized' || result.error.code === 'forbidden';
      }
      return result;
    };
    const namespace = `${credentials.instanceId}:${credentials.clientId}`;
    const previous = namespaceQueues.get(namespace) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const queued = previous.then(() => held);
    namespaceQueues.set(namespace, queued);
    let store: KnowledgeVectorBackend | undefined;
    let activeResume = false;
    let committed = false;
    let savedCheckpoint: z.infer<typeof checkpointSchema> | undefined;
    let targetRevision: number | undefined;
    const fallback = async (degraded: boolean): Promise<ExternalResult> => {
      if (options.signal?.aborted) return unavailable();
      try {
        const signal = AbortSignal.any([
          ...(options.signal ? [options.signal] : []),
          AbortSignal.timeout(Math.min(options.timeoutMs ?? 3000, 60_000))
        ]);
        const result = resultSchema.parse(await abortable(
          dependencies.invoke(credentials, request, { ...options, signal }), signal
        ));
        if (options.signal?.aborted) return unavailable();
        if (!result.ok) {
          if (result.error.code === 'unauthorized' || result.error.code === 'forbidden') {
            activeResume = false;
            try { store?.clear(namespace); } catch { /* 后端离线不影响撤权结果交付。 */ }
          }
          return result;
        }
        const data = finalSchema.parse(result.data);
        return { ok: true, data: {
          ...data, ...(degraded ? { degradation: 'vector_backend_unavailable' } : {}),
          ...(activeResume && savedCheckpoint ? { sync: {
            state: 'paused', afterRevision: savedCheckpoint.afterRevision, targetRevision
          } } : {})
        } };
      } catch {
        return unavailable();
      }
    };
    try {
      // 锁覆盖 prepare 到 resolve；排队取消不能清理前一个请求仍在使用的 namespace。
      await abortable(previous, controller.signal);
      check();
      let preparation = await call({
        tool: '_knowledge_prepare', input: { ...request.input, resumable: true }
      });
      if (!preparation.ok && preparation.error.code === 'invalid_request') {
        // 老扩展严格校验字段；只读准备允许退回旧参数，不把未知能力当成授权失败。
        preparation = await call({ tool: '_knowledge_prepare', input: request.input });
      }
      if (!preparation.ok) throw new Error('Preparation unavailable');
      if (z.object({ available: z.literal(false) }).safeParse(preparation.data).success) {
        // 知识库停用、正文删除或授权收回后，下一次访问清掉该客户端的派生向量。
        try { (await dependencies.store()).clear(namespace); } catch { /* 后端不可用不阻断关键词查询。 */ }
        return await fallback(false);
      }
      const prepared = preparedSchema.parse(preparation.data);
      if (!prepared.queryVector.length) return await fallback(false);
      const opened = await abortable(Promise.resolve(dependencies.store()), controller.signal);
      check();
      store = opened;
      activeResume = prepared.resumable === true && typeof store.suspend === 'function';
      targetRevision = prepared.revision;
      const started = store.begin({
        namespace, scopeKey: prepared.scopeKey, spaceKey: prepared.spaceKey,
        dimensions: prepared.dimensions, revision: prepared.revision,
        ...(activeResume ? { resumable: true } : {})
      });
      const { sinceRevision } = started;
      revision.max(prepared.revision).parse(sinceRevision);
      savedCheckpoint = started.checkpoint ? checkpointSchema.parse(started.checkpoint) : undefined;
      if (activeResume && (!savedCheckpoint ||
          savedCheckpoint.afterRevision < sinceRevision || savedCheckpoint.afterRevision > prepared.revision ||
          savedCheckpoint.complete !== (savedCheckpoint.afterRevision === prepared.revision))) {
        throw new Error('Invalid persisted knowledge checkpoint');
      }
      if (sinceRevision !== prepared.revision && !savedCheckpoint?.complete) {
        let cursor: string | null = null;
        const cursors = new Set<string>();
        let pages = 0;
        do {
          check();
          if (pages++ >= 25_000) throw new Error('Knowledge delta page budget exceeded');
          const page = await call({
            tool: '_knowledge_delta', input: {
              searchId: prepared.searchId, sinceRevision, ...(!activeResume && cursor ? { cursor } : {}),
              ...(prepared.vectorEncoding ? { vectorEncoding: prepared.vectorEncoding } : {}),
              ...(activeResume ? { resumable: true, afterRevision: savedCheckpoint?.afterRevision ?? sinceRevision } : {})
            }
          });
          if (!page.ok) throw new Error('Delta unavailable');
          const delta = deltaSchema.parse(page.data);
          const upserts = 'vectorEncoding' in delta
            ? delta.upserts.map(row => ({ id: row.id, vector: decodeKnowledgeVector(row.vector, prepared.dimensions) }))
            : delta.upserts;
          if (delta.revision !== prepared.revision ||
            upserts.some(item => item.vector.length !== prepared.dimensions)) {
            throw new Error('Delta version or dimensions changed');
          }
          if (delta.cursor && cursors.has(delta.cursor)) throw new Error('Knowledge cursor repeated');
          if (delta.cursor) cursors.add(delta.cursor);
          if (activeResume) {
            const checkpoint = checkpointSchema.parse(delta.checkpoint);
            if (checkpoint.afterRevision < (savedCheckpoint?.afterRevision ?? sinceRevision) ||
                checkpoint.afterRevision > prepared.revision ||
                checkpoint.complete !== (delta.cursor === null) ||
                (checkpoint.complete && checkpoint.afterRevision !== prepared.revision) ||
                (!checkpoint.complete && (checkpoint.afterRevision >= prepared.revision ||
                  checkpoint.afterRevision <= (savedCheckpoint?.afterRevision ?? sinceRevision)))) {
              throw new Error('Invalid knowledge checkpoint');
            }
            store.apply(namespace, { upserts, deletes: delta.deletes }, checkpoint);
            savedCheckpoint = checkpoint;
          } else store.apply(namespace, { upserts, deletes: delta.deletes });
          // 持久游标是 revision；新的请求不依赖旧会话的临时 cursor。
          cursor = delta.cursor;
        } while (cursor);
      }
      check();
      store.commit(namespace, prepared.revision);
      committed = true;
      activeResume = false;
      const hits = z.array(hitSchema).max(100).parse(store.query(namespace, prepared.queryVector, 50));
      const resolved = await call({ tool: '_knowledge_resolve', input: { searchId: prepared.searchId, hits } });
      if (!resolved.ok) throw new Error('Resolve unavailable');
      return { ok: true, data: finalSchema.parse(resolved.data) };
    } catch {
      // 只保留经校验且已原子落盘的前缀；内容/权限/协议错误继续清除，半成品永不查询。
      try {
        const keepCommitted = committed && (interrupted || controller.signal.aborted) && !denied;
        // 完整索引可在引用解析恢复后复用；下一次请求仍须重新鉴权并复核原文。
        if (!keepCommitted) {
          if (activeResume && savedCheckpoint && (interrupted || controller.signal.aborted) && !denied) {
            store?.suspend?.(namespace);
          } else {
            activeResume = false;
            if (store) store.clear(namespace);
            else if (denied) (await dependencies.store()).clear(namespace);
          }
        }
      } catch {
        activeResume = false;
        try { store?.clear(namespace); } catch { /* 清理失败仍须保留关键词检索通路。 */ }
      }
      return await fallback(true);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
      release();
      void queued.then(() => {
        if (namespaceQueues.get(namespace) === queued) namespaceQueues.delete(namespace);
      });
    }
  };
}
