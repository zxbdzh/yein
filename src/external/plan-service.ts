import type { z } from 'zod';
import type { BookmarkNode } from '../bookmarks/types';
import type { TaskHandlerContext, TaskHandlerResult } from '../tasks/types';
import type { BookmarkRepository } from '../bookmarks/ports';
import type { MetadataRepository } from '../storage/types';
import type { OperationRepository } from '../operations/operation-repository';
import type { OperationRecord } from '../operations/types';
import type { ExternalWriteService } from './write-service';
import type { DexieExternalPlanRepository } from './plan-repository';
import { DexieExternalRequestRepository } from './request-repository';
import {
  externalError, type ExternalClient, type ExternalResult,
  externalPlanItemSchema, externalPlanRequestSchema, externalWriteRequestSchema
} from './contracts';

export type ExternalPlanItem = z.infer<typeof externalPlanItemSchema>;
export type ExternalPlanCall = z.infer<typeof externalPlanRequestSchema>;
export interface ExternalPlanRecord {
  id: string;
  clientId: string;
  clientName: string;
  title: string;
  version: number;
  contentHash: string;
  state: 'pending' | 'approved' | 'queued' | 'running' | 'completed' | 'partial' | 'cancelled' | 'interrupted' |
    'undo_queued' | 'undo_running' | 'undone' | 'undo_partial';
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  items: {
    id: string;
    label: string;
    action: ExternalPlanItem;
    working: ExternalPlanItem;
    requestId: string;
    state: 'not_started' | 'running' | 'succeeded' | 'conflict' | 'failed' | 'outcome_unknown' | 'cancelled';
    code?: string;
    operationId?: string;
    bookmarkId?: string;
    undoState?: 'not_started' | 'running' | 'succeeded' | 'conflict' | 'failed' | 'outcome_unknown' | 'cancelled';
    undoRequestId?: string;
    undoCode?: string;
  }[];
  approval?: { version: number; contentHash: string; expiresAt: number; authorizationKey: string };
  taskId?: string;
  cancelRequested?: boolean;
}

export class ExternalPlanService {
  private queue: Promise<unknown> = Promise.resolve();
  private static readonly activeTasks = new Set<string>();
  private taskKey(id: string) { return `${this.dependencies.repository.database.name}:${id}`; }
  constructor(private readonly dependencies: {
    bookmarks: BookmarkRepository;
    metadata: MetadataRepository;
    operations: OperationRepository;
    writes: ExternalWriteService;
    repository: DexieExternalPlanRepository;
  }) {}

  async recent() { return this.dependencies.repository.recent(); }
  async get(id: string) { return this.dependencies.repository.get(id); }

  execute(grant: ExternalClient, call: ExternalPlanCall): Promise<ExternalResult> {
    const pending = this.queue.then(() => this.control(grant, call));
    this.queue = pending.catch(() => undefined);
    return pending;
  }

  private async control(grant: ExternalClient, call: ExternalPlanCall): Promise<ExternalResult> {
    if (call.tool === 'siftmark_get_plan') return this.executeCommand(grant, call);
    const journal = new DexieExternalRequestRepository(this.dependencies.repository.database);
    const fingerprint = await hashPlan(call);
    const previous = await journal.get(grant.id, call.input.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) return externalError('conflict', '请求标识已用于不同参数');
      return previous.result ?? externalError('outcome_unknown', '请求中断，请从设置页确认方案状态');
    }
    const now = Date.now();
    const record = {
      id: `${grant.id}:${call.input.requestId}`, clientId: grant.id, clientName: grant.name,
      requestId: call.input.requestId, fingerprint, tool: call.tool,
      state: 'pending' as const, createdAt: now, updatedAt: now
    };
    if (!await journal.reserve(record)) return externalError('outcome_unknown', '请求正在处理，请查询原请求');
    journal.markActive(record.id);
    try {
      const result = await this.executeCommand(grant, call);
      await journal.finish({
        ...record, result, state: result.ok ? 'succeeded' : 'failed', updatedAt: Date.now(),
        ...(result.ok && typeof result.data.planId === 'string' ? { planId: result.data.planId } : {})
      });
      return result;
    } catch {
      const result = externalError('outcome_unknown', '请求结果无法确认，请检查方案，不要自动重试');
      await journal.finish({ ...record, result, state: 'outcome_unknown', updatedAt: Date.now() });
      return result;
    } finally {
      journal.clearActive(record.id);
    }
  }

  private async executeCommand(grant: ExternalClient, call: ExternalPlanCall): Promise<ExternalResult> {
    if (call.tool === 'siftmark_undo_plan') return this.startUndo(grant, call.input.planId);
    if (call.tool === 'siftmark_cancel_plan') {
      const plan = await this.get(call.input.planId);
      return plan?.clientId === grant.id ? this.cancel(plan.id) : externalError('not_found', '方案不存在');
    }
    if (call.tool === 'siftmark_get_plan') {
      const plan = await this.get(call.input.planId);
      return plan && plan.clientId === grant.id ? summary(plan) : externalError('not_found', '方案不存在');
    }
    if (call.tool === 'siftmark_execute_plan') {
      return this.start(grant, call.input);
    }
    if (call.tool !== 'siftmark_propose_plan' && call.tool !== 'siftmark_update_plan') {
      return externalError('forbidden', '方案尚未经过设置页批准');
    }
    const nodes = await this.dependencies.bookmarks.getTree();
    const folders = new Set<string>();
    for (const item of call.input.items) {
      if ('expected' in item.input) {
        const input = item.input;
        const node = nodes.find(row => row.id === input.id && row.url);
        if (!node || !inScope(node.id, nodes, grant)) return externalError('forbidden', '收藏不在授权范围内');
        if (Object.entries(input.expected).some(([key, value]) => node[key as keyof BookmarkNode] !== value)) {
          return externalError('conflict', '收藏状态已经变化，请重新读取后提出方案');
        }
      }
      if ('parentId' in item.input) {
        const parentId = item.input.parentId;
        if (parentId.startsWith('$')) {
          if (!folders.has(parentId.slice(1))) return externalError('invalid_request', '只能引用前面步骤创建的目录');
        } else if (parentId === '0' || !nodes.some(row => row.id === parentId && !row.url) ||
            !inScope(parentId, nodes, grant)) return externalError('forbidden', '目标目录不在授权范围内');
      }
      if (item.tool === 'siftmark_create_folder') folders.add(item.id);
    }
    const items = call.input.items.map(action => ({
      id: action.id,
      label: 'id' in action.input ? nodes.find(node => node.id === ('id' in action.input ? action.input.id : ''))?.title ?? '' : action.input.title,
      action, working: structuredClone(action), requestId: crypto.randomUUID(), state: 'not_started' as const
    }));
    const contentHash = await hashPlan({ title: call.input.title, items: call.input.items });
    const now = Date.now();
    if (call.tool === 'siftmark_update_plan') {
      const input = call.input;
      return this.dependencies.repository.change(input.planId, async plan => {
        if (plan.clientId !== grant.id) return externalError('not_found', '方案不存在');
        if (!['pending', 'approved'].includes(plan.state) || plan.version !== input.expectedVersion ||
            plan.expiresAt <= now) return externalError('conflict', '方案已经变化或开始执行');
        plan.title = input.title;
        plan.version++;
        plan.contentHash = contentHash;
        plan.items = items;
        plan.approval = undefined;
        plan.state = 'pending';
        plan.updatedAt = now;
        await this.dependencies.repository.put(plan);
        return summary(plan);
      });
    }
    const plan: ExternalPlanRecord = {
      id: crypto.randomUUID(), clientId: grant.id, clientName: grant.name,
      title: call.input.title, version: 1, contentHash, state: 'pending',
      createdAt: now, updatedAt: now, expiresAt: now + 86_400_000, items
    };
    await this.dependencies.repository.put(plan);
    return summary(plan);
  }

  async approve(identity: { planId: string; version: number; contentHash: string }, grant: ExternalClient | null) {
    if (!grant?.allowWrites || !grant.allowBatchWrites) return externalError('forbidden', '请先授予单条及批量写入权限');
    return this.dependencies.repository.change(identity.planId, async plan => {
      if (plan.clientId !== grant.id || plan.version !== identity.version || plan.contentHash !== identity.contentHash ||
          !['pending', 'approved'].includes(plan.state) || plan.expiresAt <= Date.now()) {
        return externalError('conflict', '方案已经变化或失效，请重新检查');
      }
      plan.state = 'approved';
      plan.approval = { version: plan.version, contentHash: plan.contentHash,
        expiresAt: Math.min(plan.expiresAt, Date.now() + 900_000), authorizationKey: authorizationKey(grant) };
      plan.updatedAt = Date.now();
      await this.dependencies.repository.put(plan);
      return summary(plan);
    });
  }

  async cancel(id: string): Promise<ExternalResult> {
    return this.dependencies.repository.change(id, async plan => {
      plan.cancelRequested = true;
      plan.approval = undefined;
      if (!['running', 'undo_running'].includes(plan.state)) {
        if (plan.state === 'undo_queued') plan.state = 'undo_partial';
        if (['pending', 'approved', 'queued'].includes(plan.state)) plan.state = 'cancelled';
        plan.items.forEach(item => { if (item.state === 'not_started') item.state = 'cancelled'; });
        plan.items.forEach(item => { if (item.undoState === 'not_started') item.undoState = 'cancelled'; });
        if (plan.taskId) await this.dependencies.repository.database.tasks
          .where('id').equals(plan.taskId).filter(task => task.state === 'queued')
          .modify({ state: 'cancelled', updatedAt: Date.now() });
      }
      plan.updatedAt = Date.now();
      await this.dependencies.repository.put(plan);
      return summary(plan);
    });
  }
  async reject(identity: { planId: string; version: number; contentHash: string }): Promise<ExternalResult> {
    return this.dependencies.repository.change(identity.planId, async plan => {
      if (!['pending', 'approved'].includes(plan.state) || plan.version !== identity.version ||
          plan.contentHash !== identity.contentHash) return externalError('conflict', '方案已经变化，请重新检查');
      plan.state = 'cancelled';
      plan.approval = undefined;
      plan.cancelRequested = true;
      plan.items.forEach(item => { item.state = 'cancelled'; });
      plan.updatedAt = Date.now();
      await this.dependencies.repository.put(plan);
      return summary(plan);
    });
  }

  async invalidate(clientId?: string): Promise<void> {
    const rows = await this.dependencies.repository.database.externalPlans.toArray();
    for (const plan of rows) {
      if ((!clientId || plan.clientId === clientId) &&
          ['approved', 'queued', 'running', 'undo_queued', 'undo_running'].includes(plan.state)) {
        await this.cancel(plan.id);
      }
    }
  }

  private async start(grant: ExternalClient, identity: { planId: string; version: number; contentHash: string }) {
    if (!grant.allowWrites || !grant.allowBatchWrites) return externalError('forbidden', '客户端没有批量写入权限');
    return this.dependencies.repository.change(identity.planId, async plan => {
      if (plan.clientId !== grant.id) return externalError('not_found', '方案不存在');
      if (plan.version !== identity.version || plan.contentHash !== identity.contentHash) {
        return externalError('conflict', '方案版本不匹配');
      }
      if (plan.taskId) return summary(plan);
      if (plan.state !== 'approved' || !approved(plan, grant)) return externalError('forbidden', '方案尚未获得有效批准');
      const now = Date.now();
      plan.state = 'queued';
      plan.taskId = crypto.randomUUID();
      plan.updatedAt = now;
      await this.dependencies.repository.database.tasks.put({
        id: plan.taskId, type: 'external-plan', state: 'queued', input: { planId: plan.id, mode: 'execute' },
        completed: 0, failed: 0, retryCount: 0, idempotencyKey: `${plan.id}:${plan.version}`,
        createdAt: now, updatedAt: now
      });
      await this.dependencies.repository.put(plan);
      return summary(plan);
    });
  }

  async startUndo(grant: ExternalClient | null, id: string): Promise<ExternalResult> {
    if (!grant?.allowWrites || !grant.allowBatchWrites) return externalError('forbidden', '客户端没有批量撤销权限');
    return this.dependencies.repository.change(id, async plan => {
      if (plan.clientId !== grant.id) return externalError('not_found', '方案不存在');
      if (['undo_queued', 'undo_running', 'undone'].includes(plan.state)) return summary(plan);
      if (!['completed', 'partial', 'cancelled', 'interrupted', 'undo_partial'].includes(plan.state) ||
          !plan.items.some(item => item.state === 'succeeded' &&
            item.undoState !== 'succeeded' && item.undoState !== 'outcome_unknown')) {
        return externalError('conflict', '当前没有可安全重新撤销的步骤，请检查结果不确定的记录');
      }
      plan.cancelRequested = false;
      plan.state = 'undo_queued';
      plan.taskId = crypto.randomUUID();
      for (const item of plan.items) {
        if (item.state === 'succeeded' && item.undoState !== 'succeeded' && item.undoState !== 'outcome_unknown') {
          item.undoState = 'not_started'; item.undoRequestId = crypto.randomUUID();
        }
      }
      plan.updatedAt = Date.now();
      await this.dependencies.repository.database.tasks.put({
        id: plan.taskId, type: 'external-plan', state: 'queued', input: { planId: plan.id, mode: 'undo' },
        completed: 0, failed: 0, retryCount: 0, idempotencyKey: `${plan.id}:undo`,
        createdAt: Date.now(), updatedAt: Date.now()
      });
      await this.dependencies.repository.put(plan);
      return summary(plan);
    });
  }

  async recover(): Promise<void> {
    const database = this.dependencies.repository.database;
    for (const plan of await database.externalPlans.where('state').anyOf('queued', 'running', 'undo_queued', 'undo_running').toArray()) {
      if (plan.taskId && ExternalPlanService.activeTasks.has(this.taskKey(plan.taskId))) continue;
      if (plan.state === 'queued' || plan.state === 'undo_queued') {
        const task = plan.taskId ? await database.tasks.get(plan.taskId) : undefined;
        if (task?.state === 'queued') continue;
      }
      const undo = plan.state === 'undo_running' || plan.state === 'undo_queued';
      plan.state = undo ? 'undo_partial' : 'interrupted';
      plan.approval = undefined;
      plan.items.forEach(item => {
        if (item.state === 'running') item.state = 'outcome_unknown';
        if (item.state === 'not_started') item.state = 'cancelled';
        if (item.undoState === 'running') item.undoState = 'outcome_unknown';
        if (item.undoState === 'not_started') item.undoState = 'cancelled';
      });
      plan.updatedAt = Date.now();
      await this.dependencies.repository.put(plan);
      if (plan.taskId) await database.tasks.update(plan.taskId, { state: 'unknown', updatedAt: Date.now() });
    }
  }

  async run(context: TaskHandlerContext, grantFor: (clientId: string) => Promise<ExternalClient | null>): Promise<TaskHandlerResult> {
    const key = this.taskKey(context.task.id);
    if (ExternalPlanService.activeTasks.has(key)) return { state: 'unknown' };
    ExternalPlanService.activeTasks.add(key);
    try {
      return await this.runTask(context, grantFor);
    } catch {
      ExternalPlanService.activeTasks.delete(key);
      await this.recover();
      return { state: 'unknown' };
    } finally {
      ExternalPlanService.activeTasks.delete(key);
    }
  }

  private async runTask(context: TaskHandlerContext, grantFor: (clientId: string) => Promise<ExternalClient | null>): Promise<TaskHandlerResult> {
    const id = (context.task.input as { planId?: string }).planId;
    let plan = id ? await this.dependencies.repository.claim(id, context.task.id) : undefined;
    if (plan?.state === 'undo_running') return this.runUndo(context, plan, grantFor);
    if (!plan || plan.state !== 'running') return { state: 'unknown' };
    for (let index = 0; index < plan.items.length; index++) {
      plan = (await this.get(plan.id))!;
      const item = plan.items[index]!;
      const grant = await grantFor(plan.clientId);
      if (!grant || !approved(plan, grant) || plan.cancelRequested || context.signal.aborted) {
        plan.cancelRequested = true;
        await this.dependencies.repository.progress(plan);
        break;
      }
      const input = { ...item.working.input };
      if ('parentId' in input && input.parentId.startsWith('$')) {
        const reference = plan.items.find(row => row.id === input.parentId.slice(1));
        if (!reference?.bookmarkId || reference.state !== 'succeeded' ||
            reference.action.tool !== 'siftmark_create_folder') {
          item.state = 'cancelled';
          item.code = 'dependency_failed';
          await this.dependencies.repository.progress(plan);
          continue;
        }
        input.parentId = reference.bookmarkId;
      }
      const request = externalWriteRequestSchema.parse({
        tool: item.working.tool, input: { ...input, requestId: item.requestId }
      });
      item.state = 'running';
      await this.dependencies.repository.progress(plan);
      const result = await this.dependencies.writes.execute(grant, request, async () => {
        const latest = await this.get(plan!.id);
        const current = await grantFor(plan!.clientId);
        return Boolean(latest && !latest.cancelRequested && current && approved(latest, current));
      }, { batchId: plan.id, batchIndex: index });
      item.state = result.ok ? 'succeeded' : result.error.code === 'conflict' ? 'conflict' :
        result.error.code === 'outcome_unknown' ? 'outcome_unknown' : 'failed';
      if (result.ok) {
        item.operationId = String(result.data.operationId);
        item.bookmarkId = String(result.data.bookmarkId);
        const operation = await this.dependencies.operations.get(item.operationId);
        if (operation) advanceExpected(plan, index, operation);
      } else item.code = result.error.code;
      plan.updatedAt = Date.now();
      await this.dependencies.repository.progress(plan);
      await context.reportProgress({
        completed: plan.items.filter(row => row.state === 'succeeded').length,
        failed: plan.items.filter(row => ['failed', 'conflict', 'outcome_unknown'].includes(row.state)).length
      });
      if (item.state === 'outcome_unknown') break;
    }
    plan = (await this.get(plan.id))!;
    plan.items.forEach(item => { if (item.state === 'not_started') item.state = 'cancelled'; });
    if (plan.cancelRequested || context.signal.aborted) {
      plan.items.forEach(item => { if (item.state === 'not_started') item.state = 'cancelled'; });
      plan.state = 'cancelled';
    } else plan.state = plan.items.every(item => item.state === 'succeeded') ? 'completed' : 'partial';
    await this.dependencies.repository.put(plan);
    return { state: plan.state === 'completed' ? 'succeeded' : plan.state === 'cancelled' ? 'cancelled' : 'failed' };
  }

  private async runUndo(
    context: TaskHandlerContext,
    plan: ExternalPlanRecord,
    grantFor: (clientId: string) => Promise<ExternalClient | null>
  ): Promise<TaskHandlerResult> {
    plan.state = 'undo_running';
    await this.dependencies.repository.progress(plan);
    for (let index = plan.items.length - 1; index >= 0; index--) {
      plan = (await this.get(plan.id))!;
      const item = plan.items[index]!;
      if (item.state !== 'succeeded' || item.undoState === 'succeeded' || item.undoState === 'outcome_unknown') continue;
      const grant = await grantFor(plan.clientId);
      if (!grant?.allowWrites || !grant.allowBatchWrites || plan.cancelRequested || context.signal.aborted) break;
      item.undoState = 'running';
      await this.dependencies.repository.progress(plan);
      const result = await this.dependencies.writes.execute(grant, {
        tool: 'siftmark_undo_operation',
        input: { requestId: item.undoRequestId!, operationId: item.operationId! }
      }, async () => {
        const current = await grantFor(plan.clientId);
        const latest = await this.get(plan.id);
        return Boolean(current?.allowWrites && current.allowBatchWrites && latest && !latest.cancelRequested);
      });
      item.undoState = result.ok ? 'succeeded' : result.error.code === 'conflict' ? 'conflict' :
        result.error.code === 'outcome_unknown' ? 'outcome_unknown' : 'failed';
      if (!result.ok) item.undoCode = result.error.code;
      await this.dependencies.repository.progress(plan);
      await context.reportProgress({
        completed: plan.items.filter(row => row.undoState === 'succeeded').length,
        failed: plan.items.filter(row => ['failed', 'conflict', 'outcome_unknown'].includes(row.undoState ?? '')).length
      });
      if (item.undoState === 'outcome_unknown') break;
    }
    plan = (await this.get(plan.id))!;
    plan.items.forEach(item => { if (item.undoState === 'not_started') item.undoState = 'cancelled'; });
    plan.state = plan.items.filter(item => item.state === 'succeeded').every(item => item.undoState === 'succeeded')
      ? 'undone' : 'undo_partial';
    await this.dependencies.repository.progress(plan);
    return { state: plan.state === 'undone' ? 'succeeded' : 'failed' };
  }
}

function advanceExpected(plan: ExternalPlanRecord, completedIndex: number, operation: OperationRecord) {
  for (const future of plan.items.slice(completedIndex + 1)) {
    const input = future.working.input;
    if (!('expected' in input)) continue;
    const expected = input.expected;
    if (input.id === operation.bookmarkId) {
      if (operation.type === 'move') {
        expected.parentId = String(operation.after.parentId);
        expected.index = Number(operation.after.index);
      }
      if (operation.type === 'rename') expected.title = String(operation.after.title);
      if (operation.type === 'metadata' && 'expectedTags' in input) {
        input.expectedTags = [...operation.after.tags as string[]];
      }
      continue;
    }
    // 只推导本批次确定造成的同级位置变化，不把重新读取的外部修改当作己方结果。
    if (operation.type === 'move' && expected.parentId === operation.before.parentId &&
        expected.index > Number(operation.before.index)) expected.index--;
    if ((operation.type === 'move' || operation.type === 'create') &&
        expected.parentId === operation.after.parentId && expected.index >= Number(operation.after.index)) expected.index++;
  }
}

function approved(plan: ExternalPlanRecord, grant: ExternalClient): boolean {
  return Boolean(grant.allowWrites && grant.allowBatchWrites && plan.approval &&
    plan.approval.version === plan.version && plan.approval.contentHash === plan.contentHash &&
    plan.approval.expiresAt > Date.now() && plan.approval.authorizationKey === authorizationKey(grant));
}

function authorizationKey(grant: ExternalClient) {
  return JSON.stringify([grant.id, grant.folderIds, grant.allowWrites, Boolean(grant.allowBatchWrites)]);
}

function summary(plan: ExternalPlanRecord): ExternalResult {
  return { ok: true, data: {
    planId: plan.id, version: plan.version, contentHash: plan.contentHash, state: plan.state,
    expiresAt: plan.expiresAt, ...(plan.taskId ? { taskId: plan.taskId } : {}),
    items: plan.items.map(item => ({
      id: item.id, tool: item.action.tool, state: item.state, code: item.code,
      operationId: item.operationId, bookmarkId: item.bookmarkId,
      undoState: item.undoState, undoCode: item.undoCode
    }))
  } };
}
function inScope(id: string, nodes: BookmarkNode[], grant: ExternalClient): boolean {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const seen = new Set<string>();
  let node = byId.get(id);
  while (node && !seen.has(node.id)) {
    if (!node.url && grant.folderIds.includes(node.id)) return true;
    seen.add(node.id);
    node = byId.get(node.parentId);
  }
  return false;
}

async function hashPlan(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
