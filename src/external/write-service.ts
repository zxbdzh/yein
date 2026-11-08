import type { BookmarkRepository } from '../bookmarks/ports';
import type { MetadataRepository } from '../storage/types';
import type { OperationRepository } from '../operations/operation-repository';
import type { DexieExternalRequestRepository, ExternalWriteAudit, ExternalRequestRecord } from './request-repository';
import { BookmarkCommandService } from '../operations/bookmark-command-service';
import { UndoService } from '../operations/undo-service';
import type { ExternalClient, ExternalResult } from './contracts';
import { externalError, externalWriteRequestSchema } from './contracts';
import type { z } from 'zod';

type WriteRequest = z.infer<typeof externalWriteRequestSchema>;
type BookmarkWriteRequest = Exclude<WriteRequest, { tool: 'siftmark_undo_operation' }>;

class WriteGuardError extends Error {
  constructor(readonly code: 'forbidden' | 'conflict') { super(code); }
}

export class ExternalWriteService {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly dependencies: {
    bookmarks: BookmarkRepository;
    metadata: MetadataRepository;
    operations: OperationRepository;
    journal: DexieExternalRequestRepository;
  }) {}

  async getRequest(clientId: string, requestId: string): Promise<ExternalResult> {
    let record = await this.dependencies.journal.get(clientId, requestId);
    if (!record) return externalError('not_found', '请求不存在');
    if (record.state === 'pending' && !this.dependencies.journal.isActive(record.id)) {
      record = { ...record, state: 'outcome_unknown', updatedAt: Date.now(), result: unknownOutcome() };
      await this.dependencies.journal.finish(record);
    }
    return { ok: true, data: {
      requestId, state: record.state,
      ...(record.bookmarkId ? { bookmarkId: record.bookmarkId } : {}),
      ...(record.operationId ? { operationId: record.operationId } : {}),
      ...(record.planId ? { planId: record.planId } : {})
    } };
  }

  async recent(): Promise<ExternalWriteAudit[]> {
    for (const record of await this.dependencies.journal.listRecent()) {
      if (record.state === 'pending' && !this.dependencies.journal.isActive(record.id)) {
        await this.getRequest(record.clientId, record.requestId);
      }
    }
    return (await this.dependencies.journal.listRecent()).map(record => ({
      id: record.id, clientId: record.clientId, clientName: record.clientName,
      requestId: record.requestId, tool: record.tool, state: record.state, createdAt: record.createdAt,
      ...(record.bookmarkId ? { bookmarkId: record.bookmarkId } : {}),
      ...(record.operationId ? { operationId: record.operationId } : {})
    }));
  }

  execute(
    grant: ExternalClient,
    request: WriteRequest,
    authorized: () => Promise<boolean>,
    batch?: { batchId: string; batchIndex: number }
  ): Promise<ExternalResult> {
    // 一个后台实例内串行执行写入；相同请求的并发重试读取第一次持久化的结果。
    const pending = this.queue.then(async () => {
      const id = `${grant.id}:${request.input.requestId}`;
      this.dependencies.journal.markActive(id);
      try { return await this.executeRequest(grant, request, authorized, batch); }
      finally { this.dependencies.journal.clearActive(id); }
    });
    this.queue = pending.catch(() => undefined);
    return pending;
  }

  private async executeRequest(
    grant: ExternalClient,
    request: WriteRequest,
    authorized: () => Promise<boolean>,
    batch?: { batchId: string; batchIndex: number }
  ): Promise<ExternalResult> {
    if (!grant.allowWrites || !await authorized()) return externalError('forbidden', '客户端没有收藏写入权限');
    const fingerprint = await digest(JSON.stringify(request));
    const { journal, bookmarks, operations, metadata } = this.dependencies;
    const previous = await journal.get(grant.id, request.input.requestId);
    if (previous && previous.fingerprint !== fingerprint) {
      return externalError('conflict', '请求标识已经用于不同的操作或参数');
    }
    if (previous?.result && previous.fingerprint === fingerprint) return previous.result;
    if (previous) return unknownOutcome();
    const now = Date.now();
    const record = {
      id: `${grant.id}:${request.input.requestId}`,
      clientId: grant.id,
      clientName: grant.name,
      requestId: request.input.requestId,
      fingerprint,
      tool: request.tool,
      state: 'pending' as const,
      createdAt: now,
      updatedAt: now
    };
    if (!await journal.reserve(record)) return externalError('unavailable', '请求已经登记，请查询原请求结果');
    if (request.tool === 'siftmark_undo_operation') {
      return this.undo(grant, request.input.operationId, record, authorized);
    }
    const nodes = await bookmarks.getTree();
    const changingExisting = request.tool === 'siftmark_move_bookmark' ||
      request.tool === 'siftmark_rename_bookmark' || request.tool === 'siftmark_set_tags';
    const parentId = 'parentId' in request.input ? request.input.parentId : request.input.expected.parentId;
    const parent = nodes.find(node => node.id === parentId && !node.url);
    const source = changingExisting
      ? nodes.find(node => node.id === request.input.id && node.url) : undefined;
    if (!parent || !inScope(parent.id, nodes, grant.folderIds) ||
        (changingExisting &&
          (!source || !inScope(source.id, nodes, grant.folderIds))) ||
        !await authorized()) {
      const result = externalError('forbidden', '目标目录不在授权范围内');
      await journal.finish({ ...record, state: 'failed', result });
      return result;
    }
    if ('expected' in request.input && source) {
      const expected = request.input.expected;
      if (source.parentId !== expected.parentId || source.index !== expected.index ||
          source.title !== expected.title || source.url !== expected.url) {
        const result = externalError('conflict', '收藏已经变化，请重新读取后操作');
        await journal.finish({ ...record, state: 'failed', result });
        return result;
      }
    }
    const checkedBookmarks = this.guardedBookmarks(request, grant, authorized);
    const commands = new BookmarkCommandService(checkedBookmarks, operations, {
      get: id => metadata.get(id),
      list: () => metadata.list(),
      softDelete: (id, at) => metadata.softDelete(id, at),
      restore: id => metadata.restore(id),
      purgeDeletedBefore: at => metadata.purgeDeletedBefore(at),
      put: async value => {
        if (request.tool === 'siftmark_set_tags') {
          await journal.waitFor(this.checkMutation(request, grant, authorized));
        } else await this.checkMutation(request, grant, authorized);
        await metadata.put(value);
      }
    });
    try {
      const mutate = async (): Promise<ExternalResult> => {
        const currentMetadata = request.tool === 'siftmark_set_tags' ? await metadata.get(request.input.id) : null;
        if (request.tool === 'siftmark_set_tags' &&
            JSON.stringify(currentMetadata?.tags ?? []) !== JSON.stringify(request.input.expectedTags)) {
          const result = externalError('conflict', '标签已经变化，请重新读取后操作');
          await journal.finish({ ...record, state: 'failed', result });
          return result;
        }
        const operation = request.tool === 'siftmark_move_bookmark'
          ? await commands.move({
            ...batch,
            bookmarkId: request.input.id, parentId: parent.id, index: request.input.index,
            expected: { parentId: request.input.expected.parentId, index: request.input.expected.index }
          })
          : request.tool === 'siftmark_rename_bookmark'
            ? await commands.rename({
              ...batch,
              bookmarkId: request.input.id, title: request.input.title,
              expectedTitle: request.input.expected.title, expectedUrl: request.input.expected.url
            })
            : request.tool === 'siftmark_set_tags'
              ? await commands.updateMetadata({
                ...(currentMetadata ?? {
                  bookmarkId: request.input.id, summary: '', note: '', reason: '',
                  confidence: 'unknown' as const, health: 'unchecked' as const
                }),
                tags: request.input.tags, updatedAt: Date.now()
              }, batch?.batchId, batch?.batchIndex)
              : await commands.create({
                ...batch,
                parentId: parent.id,
                index: request.input.index ?? nodes.filter(node => node.parentId === parent.id).length,
                title: request.input.title,
                ...(request.tool === 'siftmark_save_bookmark' ? { url: request.input.url } : {}),
                idempotencyKey: record.id
              });
        if (!operation.ok) {
          const result = externalError('conflict', '收藏状态已变化，操作未完成');
          await journal.finish({ ...record, state: 'failed', result });
          return result;
        }
        const result: ExternalResult = { ok: true, data: {
          requestId: request.input.requestId,
          state: 'succeeded',
          bookmarkId: operation.value.bookmarkId,
          operationId: operation.value.id
        } };
        await journal.finish({
          ...record, state: 'succeeded', updatedAt: Date.now(), result,
          bookmarkId: operation.value.bookmarkId, operationId: operation.value.id
        });
        return result;
      };
      // 标签读改写与日志落在同一事务，避免覆盖另一窗口刚编辑的私人笔记。
      return request.tool === 'siftmark_set_tags' ? await journal.metadataTransaction(mutate) : await mutate();
    } catch (error) {
      const result = error instanceof WriteGuardError
        ? externalError(error.code, error.code === 'forbidden' ? '写入权限或目录范围已经变化' : '收藏状态已经变化')
        : unknownOutcome();
      await journal.finish({
        ...record, state: error instanceof WriteGuardError ? 'failed' : 'outcome_unknown',
        updatedAt: Date.now(), result
      });
      return result;
    }
  }

  private async undo(
    grant: ExternalClient,
    operationId: string,
    record: ExternalRequestRecord,
    authorized: () => Promise<boolean>
  ): Promise<ExternalResult> {
    const { journal, bookmarks, operations, metadata } = this.dependencies;
    const finishFailure = async (result: ExternalResult) => {
      await journal.finish({ ...record, state: 'failed', updatedAt: Date.now(), result });
      return result;
    };
    if (!await journal.ownsOperation(grant.id, operationId)) {
      return finishFailure(externalError('not_found', '操作不存在或不属于当前客户端'));
    }
    const operation = await operations.get(operationId);
    if (!operation) return finishFailure(externalError('not_found', '操作记录不存在'));
    const nodes = await bookmarks.getTree();
    if (!operation.undoneAt) {
      const current = nodes.find(node => node.id === operation.bookmarkId);
      const previousParent = operation.type === 'move' ? String(operation.before.parentId) : undefined;
      if (!current || !inScope(current.id, nodes, grant.folderIds) ||
          (previousParent && !inScope(previousParent, nodes, grant.folderIds)) || !await authorized()) {
        return finishFailure(externalError('forbidden', '撤销对象或目标目录不在授权范围内'));
      }
      if (operation.type === 'create' && !current.url && nodes.some(node => node.parentId === current.id)) {
        return finishFailure(externalError('conflict', '目录已有内容，不能通过撤销删除'));
      }
      if (operation.type === 'create' && await metadata.get(operation.bookmarkId)) {
        return finishFailure(externalError('conflict', '收藏已有后续元数据，不能通过撤销创建删除'));
      }
    }
    try {
      const checkUndo = async () => {
        const latest = await bookmarks.getTree();
        const node = latest.find(row => row.id === operation.bookmarkId);
        if (!node || !inScope(node.id, latest, grant.folderIds)) throw new WriteGuardError('forbidden');
        if (operation.type === 'move' && !inScope(String(operation.before.parentId), latest, grant.folderIds)) {
          throw new WriteGuardError('forbidden');
        }
        if (operation.type === 'create' && !node.url && latest.some(row => row.parentId === node.id)) {
          throw new WriteGuardError('conflict');
        }
        // 创建日志只含浏览器字段；后续标签或笔记也属于必须保护的新编辑。
        if (operation.type === 'create' && await metadata.get(operation.bookmarkId)) {
          throw new WriteGuardError('conflict');
        }
        if (operation.type !== 'metadata' && Object.entries(operation.after).some(([key, value]) =>
          node[key as keyof typeof node] !== value)) throw new WriteGuardError('conflict');
        if (!await authorized()) throw new WriteGuardError('forbidden');
      };
      const checkedBookmarks: BookmarkRepository = {
        get: id => bookmarks.get(id), getTree: () => bookmarks.getTree(),
        create: async () => { throw new WriteGuardError('forbidden'); },
        update: async (id, patch) => { await checkUndo(); return bookmarks.update(id, patch); },
        move: async (id, parentId, index) => { await checkUndo(); return bookmarks.move(id, parentId, index); },
        remove: async id => { await checkUndo(); return bookmarks.remove(id); }
      };
      const checkedMetadata: MetadataRepository = {
        get: id => metadata.get(id), list: () => metadata.list(),
        softDelete: async (id, at) => {
          await journal.waitFor(checkUndo());
          return metadata.softDelete(id, at);
        },
        restore: id => metadata.restore(id),
        purgeDeletedBefore: at => metadata.purgeDeletedBefore(at),
        put: async value => { await journal.waitFor(checkUndo()); return metadata.put(value); }
      };
      const applyUndo = () => new UndoService(checkedBookmarks, operations, checkedMetadata).undo(operationId);
      const undone = operation.type === 'metadata'
        ? await journal.metadataTransaction(applyUndo) : await applyUndo();
      if (!undone.ok) return finishFailure(externalError('conflict', '收藏已有后续变化，无法安全撤销'));
      const result: ExternalResult = { ok: true, data: {
        requestId: record.requestId, state: 'succeeded', bookmarkId: operation.bookmarkId, operationId
      } };
      await journal.finish({
        ...record, state: 'succeeded', updatedAt: Date.now(),
        bookmarkId: operation.bookmarkId, operationId, result
      });
      return result;
    } catch (error) {
      const result = error instanceof WriteGuardError
        ? externalError(error.code, '授权或收藏状态已经变化，未执行撤销') : unknownOutcome();
      await journal.finish({
        ...record, state: error instanceof WriteGuardError ? 'failed' : 'outcome_unknown',
        updatedAt: Date.now(), result
      });
      return result;
    }
  }

  private guardedBookmarks(
    request: BookmarkWriteRequest,
    grant: ExternalClient,
    authorized: () => Promise<boolean>
  ): BookmarkRepository {
    const bookmarks = this.dependencies.bookmarks;
    return {
      get: id => bookmarks.get(id),
      getTree: () => bookmarks.getTree(),
      create: async input => {
        await this.checkMutation(request, grant, authorized);
        return bookmarks.create(input);
      },
      update: async (id, patch) => {
        await this.checkMutation(request, grant, authorized);
        return bookmarks.update(id, patch);
      },
      move: async (id, parentId, index) => {
        await this.checkMutation(request, grant, authorized);
        return bookmarks.move(id, parentId, index);
      },
      remove: async () => { throw new WriteGuardError('forbidden'); }
    };
  }

  private async checkMutation(
    request: BookmarkWriteRequest,
    grant: ExternalClient,
    authorized: () => Promise<boolean>
  ): Promise<void> {
    const nodes = await this.dependencies.bookmarks.getTree();
    if ('expected' in request.input) {
      const input = request.input;
      const source = nodes.find(node => node.id === input.id && node.url);
      if (!source || !inScope(source.id, nodes, grant.folderIds)) throw new WriteGuardError('forbidden');
      if (Object.entries(request.input.expected).some(([key, value]) =>
        source[key as keyof typeof source] !== value)) throw new WriteGuardError('conflict');
    }
    if ('parentId' in request.input) {
      const { parentId } = request.input;
      const parent = nodes.find(node => node.id === parentId && !node.url);
      if (!parent || parent.id === '0' || !inScope(parent.id, nodes, grant.folderIds)) {
        throw new WriteGuardError('forbidden');
      }
    }
    // 紧贴实际浏览器写入复核授权；此前 get()/索引查询的等待窗口不能视为持续授权。
    if (!await authorized()) throw new WriteGuardError('forbidden');
  }
}

function inScope(id: string, nodes: Awaited<ReturnType<BookmarkRepository['getTree']>>, roots: string[]): boolean {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const visited = new Set<string>();
  let current = byId.get(id);
  while (current && !visited.has(current.id)) {
    if (roots.includes(current.id) && !current.url) return true;
    visited.add(current.id);
    current = byId.get(current.parentId);
  }
  return false;
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function unknownOutcome(): ExternalResult {
  return externalError('outcome_unknown', '请求结果无法确认，请检查收藏与操作记录；同一请求不会自动重做');
}
