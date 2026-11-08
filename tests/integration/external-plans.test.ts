// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import type { BookmarkNode } from '../../src/bookmarks/types';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieMetadataRepository } from '../../src/storage/metadata-repository';
import { DexieOperationRepository } from '../../src/operations/operation-repository';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { TaskRunner } from '../../src/tasks/task-runner';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalWriteService } from '../../src/external/write-service';
import { DexieExternalRequestRepository } from '../../src/external/request-repository';
import { ExternalPlanService } from '../../src/external/plan-service';
import { DexieExternalPlanRepository } from '../../src/external/plan-repository';
import type { ExternalResult } from '../../src/external/contracts';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
});

class BrowserBookmarks implements BookmarkRepository {
  nodes: BookmarkNode[] = [
    { id: '0', parentId: '', index: 0, title: '' },
    { id: 'work', parentId: '0', index: 0, title: '工作' },
    { id: 'archive', parentId: 'work', index: 0, title: '归档' },
    { id: 'first', parentId: 'work', index: 1, title: '第一篇', url: 'https://example.com/first' },
    { id: 'second', parentId: 'work', index: 2, title: '第二篇', url: 'https://example.com/second' },
    { id: 'private', parentId: '0', index: 1, title: '私人' }
  ];
  created = 0;
  beforeGet?: () => Promise<void>;
  async get(id: string) {
    await this.beforeGet?.();
    return structuredClone(this.nodes.find(node => node.id === id) ?? null);
  }
  async getTree() { return structuredClone(this.nodes); }
  async create(input: Omit<BookmarkNode, 'id'>) {
    const node = { ...input, id: `new-${++this.created}` };
    this.nodes.filter(row => row.parentId === node.parentId && row.index >= node.index).forEach(row => row.index++);
    this.nodes.push(node);
    return structuredClone(node);
  }
  async update(id: string, patch: Pick<BookmarkNode, 'title' | 'url'>) {
    const node = this.nodes.find(row => row.id === id)!;
    Object.assign(node, patch);
    return structuredClone(node);
  }
  async move(id: string, parentId: string, index?: number) {
    const node = this.nodes.find(row => row.id === id)!;
    this.nodes.filter(row => row.parentId === node.parentId && row.index > node.index).forEach(row => row.index--);
    const nextIndex = index ?? this.nodes.filter(row => row.parentId === parentId && row.id !== id).length;
    this.nodes.filter(row => row.parentId === parentId && row.id !== id && row.index >= nextIndex).forEach(row => row.index++);
    Object.assign(node, { parentId, index: nextIndex });
    return structuredClone(node);
  }
  async remove(id: string) {
    const node = this.nodes.find(row => row.id === id);
    if (this.nodes.some(row => row.parentId === id)) throw new Error('Non-empty folder');
    this.nodes = this.nodes.filter(row => row.id !== id);
    this.nodes.filter(row => row.parentId === node?.parentId && row.index > (node?.index ?? -1)).forEach(row => row.index--);
  }
}

async function setup() {
  const database = openSiftmarkDatabase(`external-plans-${crypto.randomUUID()}`);
  databases.push(database);
  const bookmarks = new BrowserBookmarks();
  const metadata = new DexieMetadataRepository(database);
  const operations = new DexieOperationRepository(database);
  const tasks = new DexieTaskRepository(database);
  const runner = new TaskRunner(tasks);
  const values: Record<string, unknown> = {};
  const storage = {
    get: async (key: string) => ({ [key]: values[key] }),
    set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
  };
  const writes = new ExternalWriteService({
    bookmarks, metadata, operations, journal: new DexieExternalRequestRepository(database)
  });
  const plans = new ExternalPlanService({
    bookmarks, metadata, operations, writes, repository: new DexieExternalPlanRepository(database)
  });
  const application = new ExternalApplicationService({
    storage, writes, plans,
    loadLibrary: async () => ({ nodes: await bookmarks.getTree(), metadata: await metadata.list() })
  });
  runner.register('external-plan', context => application.runExternalPlan(context));
  await application.configure({ enabled: true, profileName: '工作浏览器' });
  const credentials = await application.pair({
    name: '整理 AI', folderIds: ['work'], includeNotes: false, allowWrites: true, allowBatchWrites: true
  });
  const item = {
    id: 'move_first', tool: 'siftmark_move_bookmark',
    input: {
      id: 'first', parentId: 'archive',
      expected: { parentId: 'work', index: 1, title: '第一篇', url: 'https://example.com/first' }
    }
  };
  const propose = (items: unknown[] = [item]) => application.execute(credentials, {
    tool: 'siftmark_propose_plan',
    input: { requestId: crypto.randomUUID(), title: '整理开发资料', items }
  });
  return { application, credentials, bookmarks, database, metadata, operations, tasks, runner, item, propose };
}

function data(result: ExternalResult) {
  if (!result.ok) throw new Error(`Unexpected error: ${result.error.code}`);
  return result.data;
}

describe('external classification plans', () => {
  it('persists a preview without changing bookmarks and rejects execution before trusted approval', async () => {
    const { application, credentials, bookmarks, propose } = await setup();

    const plan = data(await propose());

    expect(plan).toMatchObject({ planId: expect.any(String), version: 1, state: 'pending', contentHash: expect.any(String) });
    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await application.execute(credentials, {
      tool: 'siftmark_execute_plan',
      input: { requestId: crypto.randomUUID(), planId: plan.planId, version: 1, contentHash: plan.contentHash }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await application.recentPlans()).toMatchObject([{
      id: plan.planId, clientName: '整理 AI', title: '整理开发资料', state: 'pending',
      items: [{ id: 'move_first', label: '第一篇', state: 'not_started' }]
    }]);
  });

  it('rejects out-of-scope targets and references to missing or later folders', async () => {
    const { propose, item, application } = await setup();

    expect(await propose([{ ...item, input: { ...item.input, parentId: 'private' } }]))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await propose([{ ...item, input: { ...item.input, parentId: '$later' } }]))
      .toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(await application.recentPlans()).toHaveLength(0);
  });

  it('executes an exact approved version as a durable task and exposes per-item results', async () => {
    const { application, credentials, propose, runner, bookmarks, operations } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    expect(await application.approveExternalPlan(identity)).toMatchObject({ ok: true });
    expect(await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    })).toMatchObject({ ok: true, data: { state: 'queued', taskId: expect.any(String) } });
    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });

    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'archive' });
    expect(await application.execute(credentials, {
      tool: 'siftmark_get_plan', input: { planId: plan.planId }
    })).toMatchObject({
      ok: true, data: { state: 'completed', items: [{ id: 'move_first', state: 'succeeded', operationId: expect.any(String) }] }
    });
    expect(await operations.listByBatch(String(plan.planId))).toHaveLength(1);
  });

  it('creates a destination and moves siblings without mistaking its own index changes for conflicts', async () => {
    const { application, credentials, propose, runner, bookmarks, item } = await setup();
    const plan = data(await propose([
      { id: 'new_folder', tool: 'siftmark_create_folder', input: { parentId: 'work', title: '开发分类' } },
      { ...item, input: { ...item.input, parentId: '$new_folder' } },
      { id: 'move_second', tool: 'siftmark_move_bookmark', input: {
        id: 'second', parentId: '$new_folder',
        expected: { parentId: 'work', index: 2, title: '第二篇', url: 'https://example.com/second' }
      } }
    ]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'new-1', index: 0 });
    expect(await bookmarks.get('second')).toMatchObject({ parentId: 'new-1', index: 1 });
    expect(await application.recentPlans()).toMatchObject([{
      state: 'completed', items: [{ state: 'succeeded' }, { state: 'succeeded' }, { state: 'succeeded' }]
    }]);
  });

  it('invalidates approval after a revision and rejects a stale approval button', async () => {
    const { application, credentials, propose, item } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);

    const revised = data(await application.execute(credentials, {
      tool: 'siftmark_update_plan', input: {
        requestId: crypto.randomUUID(), planId: plan.planId, expectedVersion: 1,
        title: '修订分类', items: [item]
      }
    }));

    expect(revised).toMatchObject({ version: 2, state: 'pending' });
    expect(await application.approveExternalPlan(identity))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: {
        requestId: crypto.randomUUID(), planId: plan.planId, version: 2, contentHash: revised.contentHash
      }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('deduplicates plan proposals and refuses reuse of the same request for different content', async () => {
    const { application, credentials, item } = await setup();
    const request = { tool: 'siftmark_propose_plan', input: {
      requestId: crypto.randomUUID(), title: '唯一方案', items: [item]
    } };
    const first = await application.execute(credentials, request);

    expect(await application.execute(credentials, request)).toEqual(first);
    expect(await application.recentPlans()).toHaveLength(1);
    expect(await application.execute(credentials, {
      ...request, input: { ...request.input, title: '另一方案' }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('cancels pending work during a command check without executing the remaining steps', async () => {
    const { application, credentials, propose, item, runner, bookmarks } = await setup();
    const plan = data(await propose([item, {
      id: 'rename_second', tool: 'siftmark_rename_bookmark', input: {
        id: 'second', title: '不应改名',
        expected: { parentId: 'work', index: 2, title: '第二篇', url: 'https://example.com/second' }
      }
    }]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    bookmarks.beforeGet = () => {
      started();
      return new Promise<void>(resolve => { release = resolve; });
    };
    const running = runner.runUntilIdle();
    await waiting;
    expect(await application.cancelExternalPlan(String(plan.planId))).toMatchObject({ ok: true });
    bookmarks.beforeGet = undefined;
    release();
    await running;

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await bookmarks.get('second')).toMatchObject({ title: '第二篇' });
    expect(await application.recentPlans()).toMatchObject([{
      state: 'cancelled', items: [{ state: 'failed' }, { state: 'cancelled' }]
    }]);
  });

  it('undoes successful steps in reverse order including folders created by the plan', async () => {
    const { application, credentials, propose, item, runner, bookmarks } = await setup();
    const plan = data(await propose([
      { id: 'folder', tool: 'siftmark_create_folder', input: { parentId: 'work', title: '临时分类' } },
      { ...item, input: { ...item.input, parentId: '$folder' } }
    ]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    await runner.runUntilIdle();
    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'new-1' });

    expect(await application.undoExternalPlan(String(plan.planId)))
      .toMatchObject({ ok: true, data: { state: 'undo_queued' } });
    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work', index: 1 });
    expect(await bookmarks.get('new-1')).toBeNull();
    expect(await application.recentPlans()).toMatchObject([{
      state: 'undone', items: [{ undoState: 'succeeded' }, { undoState: 'succeeded' }]
    }]);
  });

  it('invalidates queued approval when batch permission is disabled even if it is later re-enabled', async () => {
    const { application, credentials, propose, runner, bookmarks } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });

    await application.setClientBatchWrites(credentials.clientId, false);
    await application.setClientBatchWrites(credentials.clientId, true);
    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await application.recentPlans()).toMatchObject([{ state: 'cancelled' }]);
  });

  it('rejects stale or expired approvals and allows the user to reject a matching draft', async () => {
    const { application, propose, database } = await setup();
    const first = data(await propose());
    const identity = { planId: String(first.planId), version: 1, contentHash: String(first.contentHash) };
    expect(await application.rejectExternalPlan({ ...identity, version: 2 }))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await application.rejectExternalPlan(identity)).toMatchObject({ ok: true, data: { state: 'cancelled' } });
    const second = data(await propose());
    await database.externalPlans.update(String(second.planId), { expiresAt: Date.now() - 1 });
    expect(await application.approveExternalPlan({
      planId: String(second.planId), version: 1, contentHash: String(second.contentHash)
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('marks an interrupted running step unknown after restart without replaying it', async () => {
    const { application, credentials, propose, runner, bookmarks, database, item } = await setup();
    const plan = data(await propose([item, {
      id: 'rename_second', tool: 'siftmark_rename_bookmark', input: {
        id: 'second', title: '不应改名',
        expected: { parentId: 'work', index: 2, title: '第二篇', url: 'https://example.com/second' }
      }
    }]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    const started = data(await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    }));
    const record = (await database.externalPlans.get(identity.planId))!;
    record.state = 'running';
    record.items[0]!.state = 'running';
    await database.externalPlans.put(record);
    await database.tasks.update(String(started.taskId), { state: 'running' });

    await application.recoverExternalPlans();
    await runner.runUntilIdle();

    expect(await application.recentPlans()).toMatchObject([{
      state: 'interrupted', items: [{ state: 'outcome_unknown' }, { state: 'cancelled' }]
    }]);
    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await bookmarks.get('second')).toMatchObject({ title: '第二篇' });
  });

  it('does not execute queued work after its approval expires', async () => {
    const { application, credentials, propose, database, runner, bookmarks } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    const row = (await database.externalPlans.get(identity.planId))!;
    row.approval!.expiresAt = Date.now() - 1;
    await database.externalPlans.put(row);

    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await application.recentPlans()).toMatchObject([{ state: 'cancelled', items: [{ state: 'cancelled' }] }]);
  });

  it('continues independent steps after conflicts and reports partial undo without overwriting edits', async () => {
    const { application, credentials, propose, item, runner, bookmarks } = await setup();
    const plan = data(await propose([item, {
      id: 'rename_second', tool: 'siftmark_rename_bookmark', input: {
        id: 'second', title: 'AI 标题',
        expected: { parentId: 'work', index: 2, title: '第二篇', url: 'https://example.com/second' }
      }
    }]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await bookmarks.update('first', { title: '执行前手工修改' });
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    await runner.runUntilIdle();
    expect(await application.recentPlans()).toMatchObject([{
      state: 'partial', items: [{ state: 'conflict' }, { state: 'succeeded' }]
    }]);
    await bookmarks.update('second', { title: '执行后手工修改' });

    await application.undoExternalPlan(identity.planId);
    await runner.runUntilIdle();

    expect(await application.recentPlans()).toMatchObject([{ state: 'undo_partial', items: [{}, { undoState: 'conflict' }] }]);
    expect(await bookmarks.get('second')).toMatchObject({ title: '执行后手工修改' });
  });

  it('does not leave a queued plan runnable when its task record has been removed', async () => {
    const { application, credentials, propose, database, runner, bookmarks } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    const queued = data(await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    }));
    await database.tasks.delete(String(queued.taskId));

    await application.recoverExternalPlans();
    await runner.runUntilIdle();

    expect(await application.recentPlans()).toMatchObject([{ state: 'interrupted', items: [{ state: 'cancelled' }] }]);
    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
  });

  it('can cancel a queued undo and explicitly start the remaining undo again', async () => {
    const { application, credentials, propose, runner, bookmarks } = await setup();
    const plan = data(await propose());
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    });
    await runner.runUntilIdle();
    await application.undoExternalPlan(identity.planId);
    await application.cancelExternalPlan(identity.planId);
    expect(await application.recentPlans()).toMatchObject([{ state: 'undo_partial', items: [{ undoState: 'cancelled' }] }]);

    expect(await application.undoExternalPlan(identity.planId))
      .toMatchObject({ ok: true, data: { state: 'undo_queued' } });
    await runner.runUntilIdle();

    expect(await bookmarks.get('first')).toMatchObject({ parentId: 'work' });
    expect(await application.recentPlans()).toMatchObject([{ state: 'undone' }]);
  });

  it('atomically claims a task so duplicate dispatch cannot advance expected indices twice', async () => {
    const { application, credentials, propose, tasks, bookmarks, operations } = await setup();
    const plan = data(await propose([
      { id: 'folder', tool: 'siftmark_create_folder', input: { parentId: 'work', title: '首位分类', index: 0 } },
      { id: 'rename', tool: 'siftmark_rename_bookmark', input: {
        id: 'first', title: '只改一次',
        expected: { parentId: 'work', index: 1, title: '第一篇', url: 'https://example.com/first' }
      } }
    ]));
    const identity = { planId: String(plan.planId), version: 1, contentHash: String(plan.contentHash) };
    await application.approveExternalPlan(identity);
    const queued = data(await application.execute(credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    }));
    const task = (await tasks.get(String(queued.taskId)))!;
    const context = { task, signal: new AbortController().signal, reportProgress: async () => undefined };

    const results = await Promise.all([application.runExternalPlan(context), application.runExternalPlan(context)]);

    expect(results.filter(result => result.state === 'succeeded')).toHaveLength(1);
    expect(await bookmarks.get('first')).toMatchObject({ title: '只改一次', index: 2 });
    expect(await operations.listByBatch(identity.planId)).toHaveLength(2);
    expect(await application.recentPlans()).toMatchObject([{ state: 'completed' }]);
  });

  it('keeps batch permissions off for old clients and cannot enable them without single-write access', async () => {
    const { application, propose } = await setup();
    const readonly = await application.pair({ name: '旧客户端', folderIds: ['work'], includeNotes: false });
    expect((await application.status()).clients.find(client => client.id === readonly.clientId))
      .toMatchObject({ allowWrites: false, allowBatchWrites: false });
    await expect(application.setClientBatchWrites(readonly.clientId, true)).rejects.toThrow();
    await expect(application.pair({
      name: '无效客户端', folderIds: ['work'], includeNotes: false, allowBatchWrites: true
    })).rejects.toThrow();
    const plan = data(await propose());
    expect(await application.execute(readonly, {
      tool: 'siftmark_get_plan', input: { planId: plan.planId }
    })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await application.execute(readonly, {
      tool: 'siftmark_execute_plan', input: {
        requestId: crypto.randomUUID(), planId: plan.planId, version: 1, contentHash: plan.contentHash
      }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
