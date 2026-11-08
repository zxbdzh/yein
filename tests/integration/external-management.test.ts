import { webcrypto } from 'node:crypto';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalNativeBridge } from '../../src/external/native-bridge';
import { ExternalManagementService } from '../../src/external/management-service';
import { ExternalWriteService } from '../../src/external/write-service';
import { ExternalPlanService } from '../../src/external/plan-service';
import { DexieExternalPlanRepository } from '../../src/external/plan-repository';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { TaskRunner } from '../../src/tasks/task-runner';
import type { BookmarkNode } from '../../src/bookmarks/types';
import { DexieExternalRequestRepository } from '../../src/external/request-repository';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieMetadataRepository } from '../../src/storage/metadata-repository';
import { DexieOperationRepository } from '../../src/operations/operation-repository';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
});

describe('external access management', () => {
  beforeEach(() => vi.stubGlobal('crypto', webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it('reports a disconnected host without starting another connection during status checks', async () => {
    const values: Record<string, unknown> = {};
    const application = new ExternalApplicationService({
      storage: {
        get: async key => ({ [key]: values[key] }),
        set: async items => { Object.assign(values, items); }
      },
      loadLibrary: async () => ({ nodes: [], metadata: [] })
    });
    let connections = 0;
    let disconnected!: () => void;
    const bridge = new ExternalNativeBridge({
      application,
      connect: () => {
        connections++;
        return {
          postMessage: () => undefined, disconnect: () => undefined,
          onMessage: { addListener: () => undefined },
          onDisconnect: { addListener: listener => { disconnected = listener; } }
        };
      },
      retry: async () => undefined,
      clearRetry: async () => undefined
    });
    const sender = { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' };
    const manager = new ExternalManagementService({
      application, bridge, extensionId: sender.id, optionsUrl: sender.url
    });
    await manager.handle({ action: 'configure', enabled: true, profileName: '浏览器' }, sender);
    disconnected();

    expect(await manager.handle({ action: 'status' }, sender))
      .toMatchObject({ ok: true, connection: { state: 'unavailable' } });
    expect(connections).toBe(1);
  });

  it('accepts configuration only from this extension options page', async () => {
    const values: Record<string, unknown> = {};
    const application = new ExternalApplicationService({
      storage: {
        get: async key => ({ [key]: values[key] }),
        set: async items => { Object.assign(values, items); }
      },
      loadLibrary: async () => ({
        nodes: [{ id: 'work', parentId: '', index: 0, title: '工作' }],
        metadata: []
      })
    });
    const bridge = new ExternalNativeBridge({
      application,
      connect: () => { throw new Error('Native host not installed'); },
      retry: async () => undefined,
      clearRetry: async () => undefined
    });
    const manager = new ExternalManagementService({
      application, bridge, extensionId: 'extension-id',
      optionsUrl: 'chrome-extension://extension-id/options.html'
    });
    const message = { action: 'configure', enabled: true, profileName: '我的浏览器' };

    for (const sender of [
      { id: 'extension-id', url: 'https://example.com/options.html' },
      { id: 'other-extension', url: 'chrome-extension://extension-id/options.html' },
      { id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' },
      { id: 'extension-id' }
    ]) {
      expect(await manager.handle(message, sender)).toEqual({ ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' });
    }
    expect((await application.status()).enabled).toBe(false);

    const trusted = { id: 'extension-id', url: 'chrome-extension://extension-id/options.html#settings' };
    expect(await manager.handle(message, trusted)).toMatchObject({
      ok: true,
      status: { enabled: true, profileName: '我的浏览器' },
      connection: { state: 'unavailable' },
      folders: [{ id: 'work', path: '工作' }]
    });
    const paired = await manager.handle({
      action: 'pair', name: '桌面 AI', folderIds: ['work'], includeNotes: false
    }, trusted);
    expect(paired).toMatchObject({
      ok: true, credentials: { token: expect.any(String), instanceId: expect.any(String) }
    });
    const status = await manager.handle({ action: 'status' }, trusted);
    expect(status).toMatchObject({ ok: true, status: { clients: [{ name: '桌面 AI' }] } });
    expect(JSON.stringify(status)).not.toContain('tokenHash');
    expect(status).not.toHaveProperty('credentials');
  });

  it('pairs read-only by default and grants writes only when explicitly selected', async () => {
    const { application, manager, sender } = createManagement();
    await manager.handle({ action: 'configure', enabled: true, profileName: '浏览器' }, sender);

    expect(await manager.handle({
      action: 'pair', name: '只读助手', folderIds: ['work'], includeNotes: false
    }, sender)).toMatchObject({
      ok: true, status: { clients: [{ name: '只读助手', allowWrites: false }] }
    });
    expect(await manager.handle({
      action: 'pair', name: '写入助手', folderIds: ['work'], includeNotes: false, allowWrites: true
    }, sender)).toMatchObject({
      ok: true, status: { clients: [
        { name: '只读助手', allowWrites: false },
        { name: '写入助手', allowWrites: true }
      ] }
    });
    expect((await application.status()).clients).toHaveLength(2);
  });

  it('accepts get as a trusted read action and returns the write audit list', async () => {
    const { manager, sender } = createManagement();

    expect(await manager.handle({ action: 'get' }, sender)).toMatchObject({
      ok: true, status: { enabled: false, clients: [] }, audit: [], plans: []
    });
    expect(await manager.handle({ action: 'get' }, { id: sender.id, url: 'https://example.com/options.html' }))
      .toEqual({ ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' });
  });

  it('pairs batch access only by explicit opt-in together with single writes', async () => {
    const { application, manager, sender } = createManagement();
    await application.configure({ enabled: true, profileName: '浏览器' });
    const pairing = { action: 'pair', name: '批量助手', folderIds: ['work'], includeNotes: false };

    expect(await manager.handle({ ...pairing, allowWrites: true, allowBatchWrites: true }, sender))
      .toMatchObject({ ok: true, status: { clients: [{ allowWrites: true, allowBatchWrites: true }] } });
    expect(await manager.handle({ ...pairing, name: '默认助手', allowWrites: true }, sender))
      .toMatchObject({ ok: true, status: { clients: [
        { allowBatchWrites: true }, { allowWrites: true, allowBatchWrites: false }
      ] } });
    for (const invalid of [
      { ...pairing, allowBatchWrites: true },
      { ...pairing, allowWrites: false, allowBatchWrites: true },
      { ...pairing, allowWrites: true, allowBatchWrites: 'true' },
      { ...pairing, allowWrites: true, allowBatchWrites: true, unexpected: true }
    ]) {
      expect(await manager.handle(invalid, sender)).toEqual({ ok: false, error: '授权管理参数无效' });
    }
    expect((await application.status()).clients).toHaveLength(2);
  });

  it('toggles batch grants for existing writers and clears them when single writes are disabled', async () => {
    const { application, manager, sender } = createManagement();
    await application.configure({ enabled: true, profileName: '浏览器' });
    const client = await application.pair({ name: '助手', folderIds: ['work'], includeNotes: false });
    expect(await manager.handle({
      action: 'set-batch-access', clientId: client.clientId, allowBatchWrites: true
    }, sender)).toMatchObject({ ok: false });
    expect((await application.status()).clients[0]?.allowBatchWrites).toBe(false);
    await manager.handle({ action: 'set-write-access', clientId: client.clientId, allowWrites: true }, sender);
    expect(await manager.handle({
      action: 'set-batch-access', clientId: client.clientId, allowBatchWrites: true
    }, sender)).toMatchObject({ ok: true, status: { clients: [{ allowWrites: true, allowBatchWrites: true }] } });
    expect(await manager.handle({
      action: 'set-write-access', clientId: client.clientId, allowWrites: false
    }, sender)).toMatchObject({ ok: true, status: { clients: [{ allowWrites: false, allowBatchWrites: false }] } });
  });

  it('strictly validates every batch action and rejects all non-settings senders before mutation', async () => {
    const { manager, application, sender } = createManagement();
    const identity = { planId: crypto.randomUUID(), version: 1, contentHash: 'a'.repeat(64) };
    const actions = [
      { action: 'set-batch-access', clientId: crypto.randomUUID(), allowBatchWrites: true },
      ...['approve-plan', 'reject-plan', 'execute-plan'].map(action => ({ action, ...identity })),
      ...['cancel-plan', 'undo-plan'].map(action => ({ action, planId: identity.planId }))
    ];
    for (const action of actions) {
      for (const invalidSender of [
        {}, { id: sender.id }, { ...sender, url: sender.url.replace('options.html', 'popup.html') },
        { ...sender, id: 'foreign' }, { ...sender, url: 'https://example.com/options.html' },
        { ...sender, url: `${sender.url}/other` }
      ]) {
        expect(await manager.handle(action, invalidSender))
          .toEqual({ ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' });
      }
      expect(await manager.handle({ ...action, extra: true }, sender))
        .toEqual({ ok: false, error: '授权管理参数无效' });
      expect(await manager.handle(action, sender))
        .not.toEqual({ ok: false, error: '授权管理参数无效' });
    }
    for (const action of ['approve-plan', 'reject-plan', 'execute-plan']) {
      for (const invalid of [
        { planId: 'bad' }, { version: 0 }, { version: 1.2 }, { version: '1' },
        { contentHash: '' }, { contentHash: 'g'.repeat(64) }, { contentHash: 'a'.repeat(65) }
      ]) {
        expect(await manager.handle({ action, ...identity, ...invalid }, sender))
          .toEqual({ ok: false, error: '授权管理参数无效' });
      }
      expect(await manager.handle({ action, planId: identity.planId }, sender))
        .toEqual({ ok: false, error: '授权管理参数无效' });
    }
    expect(await manager.handle({
      action: 'set-batch-access', clientId: crypto.randomUUID(), allowBatchWrites: 'true'
    }, sender)).toEqual({ ok: false, error: '授权管理参数无效' });
    for (const action of ['cancel-plan', 'undo-plan']) {
      expect(await manager.handle({ action, planId: 'bad' }, sender))
        .toEqual({ ok: false, error: '授权管理参数无效' });
    }
    expect((await application.status()).clients).toEqual([]);
  });

  it('approves exactly the displayed version and returns service conflicts as safe failures', async () => {
    const { manager, sender, application, identity, bookmarks } = await createPlanManagement();
    expect(await manager.handle({ action: 'status' }, sender)).toMatchObject({
      ok: true, plans: [{ id: identity.planId, state: 'pending', items: [{
        action: { reason: '按主题归档', input: { title: '新标题', expected: { title: '原标题' } } }
      }] }]
    });
    for (const changed of [{ version: 2 }, { contentHash: 'b'.repeat(64) }]) {
      expect(await manager.handle({ action: 'approve-plan', ...identity, ...changed }, sender))
        .toEqual({ ok: false, error: '方案已变化或失效，请刷新后重新审核' });
    }
    expect((await application.recentPlans())[0]?.state).toBe('pending');
    const approved = await manager.handle({ action: 'approve-plan', ...identity }, sender);
    expect(approved).toMatchObject({ ok: true, plans: [{ state: 'approved', approval: identityToApproval(identity) }] });
    for (const secret of ['authorizationKey', 'working', 'requestId']) {
      expect(JSON.stringify(approved.ok ? approved.plans : [])).not.toContain(secret);
    }
    expect(bookmarks[1]?.title).toBe('原标题');
  });

  it('rejects reviewed plans without executing their writes', async () => {
    const { manager, sender, identity, bookmarks } = await createPlanManagement();
    expect(await manager.handle({ action: 'reject-plan', ...identity }, sender))
      .toMatchObject({ ok: true, plans: [{ state: 'cancelled' }] });
    expect(bookmarks[1]?.title).toBe('原标题');
  });

  it('queues only approved plans, runs their writes and queues per-item undo through trusted management', async () => {
    const { manager, sender, identity, runner, bookmarks } = await createPlanManagement();
    expect(await manager.handle({ action: 'execute-plan', ...identity }, sender))
      .toEqual({ ok: false, error: '此操作需要有效的写入授权和方案批准' });
    expect(bookmarks[1]?.title).toBe('原标题');
    expect(await manager.handle({ action: 'approve-plan', ...identity }, sender)).toMatchObject({ ok: true });
    expect(await manager.handle({ action: 'execute-plan', ...identity }, sender))
      .toMatchObject({ ok: true, plans: [{ state: 'queued' }] });
    await runner.runUntilIdle();
    expect(bookmarks[1]?.title).toBe('新标题');
    expect(await manager.handle({ action: 'undo-plan', planId: identity.planId }, sender))
      .toMatchObject({ ok: true, plans: [{ state: 'undo_queued' }] });
    await runner.runUntilIdle();
    expect(bookmarks[1]?.title).toBe('原标题');
    expect(await manager.handle({ action: 'get' }, sender))
      .toMatchObject({ ok: true, plans: [{ state: 'undone', items: [{ undoState: 'succeeded' }] }] });
  });

  it('cancels queued plans before bookmarks change and maps service not-found errors without leaking details', async () => {
    const { manager, sender, identity, runner, bookmarks } = await createPlanManagement();
    await manager.handle({ action: 'approve-plan', ...identity }, sender);
    await manager.handle({ action: 'execute-plan', ...identity }, sender);
    expect(await manager.handle({ action: 'cancel-plan', planId: identity.planId }, sender))
      .toMatchObject({ ok: true, plans: [{ state: 'cancelled' }] });
    await runner.runUntilIdle();
    expect(bookmarks[1]?.title).toBe('原标题');
    for (const action of ['approve-plan', 'reject-plan', 'execute-plan', 'cancel-plan', 'undo-plan']) {
      const input = ['cancel-plan', 'undo-plan'].includes(action)
        ? { action, planId: crypto.randomUUID() }
        : { action, ...identity, planId: crypto.randomUUID() };
      expect(await manager.handle(input, sender)).toEqual({
        ok: false,
        error: action === 'execute-plan' ? '此操作需要有效的写入授权和方案批准' : '方案不存在，请刷新列表'
      });
    }
  });

  it('lets only the trusted settings page toggle writes without revoking reads', async () => {
    const { application, manager, sender } = createManagement();
    await application.configure({ enabled: true, profileName: '浏览器' });
    const credentials = await application.pair({
      name: '桌面助手', folderIds: ['work'], includeNotes: true, allowWrites: true
    });
    const input = { action: 'set-write-access', clientId: credentials.clientId, allowWrites: false };

    for (const untrusted of [
      { id: sender.id, url: 'https://example.com/options.html' },
      { id: 'other-extension', url: sender.url },
      { id: sender.id, url: 'chrome-extension://extension-id/popup.html' },
      { id: sender.id }
    ]) {
      expect(await manager.handle(input, untrusted)).toEqual({
        ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权'
      });
    }
    for (const invalid of [
      { ...input, clientId: 'not-a-uuid' },
      { ...input, allowWrites: 'false' },
      { ...input, unexpected: true }
    ]) {
      expect(await manager.handle(invalid, sender)).toEqual({ ok: false, error: '授权管理参数无效' });
    }
    expect((await application.status()).clients[0]?.allowWrites).toBe(true);

    expect(await manager.handle(input, { ...sender, url: `${sender.url}?tab=external#clients` }))
      .toMatchObject({
        ok: true, status: { clients: [{
          id: credentials.clientId, name: '桌面助手', folderIds: ['work'],
          includeNotes: true, allowWrites: false
        }] }
      });
    expect(await application.execute(credentials, { tool: 'siftmark_list_folder', input: {} }))
      .toMatchObject({ ok: true, data: { items: [{ id: 'work', title: '工作' }] } });
    expect(await manager.handle({ ...input, allowWrites: true }, sender))
      .toMatchObject({ ok: true, status: { clients: [{ id: credentials.clientId, allowWrites: true }] } });
  });
  it('returns recent write audits to trusted settings without secrets or bookmark content', async () => {
    const database = openSiftmarkDatabase(`external-management-${crypto.randomUUID()}`);
    databases.push(database);
    const journal = new DexieExternalRequestRepository(database);
    const writes = new ExternalWriteService({
      journal,
      metadata: new DexieMetadataRepository(database),
      operations: new DexieOperationRepository(database),
      bookmarks: {
        get: async () => null, getTree: async () => [],
        create: async input => ({ ...input, id: 'created' }),
        update: async (id, patch) => ({ id, parentId: 'work', index: 0, ...patch }),
        move: async (id, parentId, index = 0) => ({ id, parentId, index, title: '' }),
        remove: async () => undefined
      }
    });
    const { application, manager, sender } = createManagement(writes);
    expect(await manager.handle({ action: 'status' }, sender)).toMatchObject({ ok: true, audit: [] });
    await application.configure({ enabled: true, profileName: '浏览器' });
    const credentials = await application.pair({
      name: '桌面助手', folderIds: ['work'], includeNotes: true, allowWrites: true
    });
    const audit = {
      id: `${credentials.clientId}:request`, clientId: credentials.clientId, clientName: '桌面助手',
      requestId: crypto.randomUUID(), tool: 'siftmark_save_bookmark', state: 'succeeded' as const,
      createdAt: Date.UTC(2026, 10, 8, 3), bookmarkId: 'bookmark-1', operationId: 'operation-1'
    };
    await journal.finish({
      ...audit, updatedAt: audit.createdAt, fingerprint: 'private-request-fingerprint',
      result: { ok: true, data: { url: 'https://private.example/secret', note: '私人笔记内容', key: 'private-key' } }
    });
    const response = await manager.handle({ action: 'status' }, sender);
    expect(response).toMatchObject({ ok: true, audit: [audit] });
    if (!response.ok) throw new Error(response.error);
    expect(response.audit).toEqual([audit]);
    for (const secret of [
      credentials.token, 'tokenHash', 'fingerprint', 'private-request-fingerprint',
      'https://private.example/secret', '私人笔记内容', 'private-key'
    ]) {
      expect(JSON.stringify(response)).not.toContain(secret);
    }
  });
});

function createManagement(writes?: ExternalWriteService, plans?: ExternalPlanService, nodes?: BookmarkNode[]) {
  const values: Record<string, unknown> = {};
  const application = new ExternalApplicationService({
    storage: {
      get: async key => ({ [key]: values[key] }),
      set: async items => { Object.assign(values, items); }
    },
    writes,
    plans,
    loadLibrary: async () => ({
      nodes: nodes ?? [{ id: 'work', parentId: '', index: 0, title: '工作' }],
      metadata: []
    })
  });
  const bridge = new ExternalNativeBridge({
    application,
    connect: () => { throw new Error('Native host not installed'); },
    retry: async () => undefined,
    clearRetry: async () => undefined
  });
  const sender = { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' };
  const manager = new ExternalManagementService({
    application, bridge, extensionId: sender.id, optionsUrl: sender.url
  });
  return { application, manager, sender };
}

function identityToApproval(identity: { version: number; contentHash: string }) {
  return { version: identity.version, contentHash: identity.contentHash };
}

async function createPlanManagement() {
  const database = openSiftmarkDatabase(`external-management-plans-${crypto.randomUUID()}`);
  databases.push(database);
  const bookmarks: BookmarkNode[] = [
    { id: 'work', parentId: '', index: 0, title: '工作' },
    { id: 'article', parentId: 'work', index: 0, title: '原标题', url: 'https://example.com/article' }
  ];
  const browserBookmarks = {
    get: async (id: string) => structuredClone(bookmarks.find(node => node.id === id) ?? null),
    getTree: async () => structuredClone(bookmarks),
    create: async (input: Omit<BookmarkNode, 'id'>) => {
      const node = { ...input, id: crypto.randomUUID() };
      bookmarks.push(node);
      return structuredClone(node);
    },
    update: async (id: string, patch: Pick<BookmarkNode, 'title' | 'url'>) => {
      const node = bookmarks.find(row => row.id === id)!;
      Object.assign(node, patch);
      return structuredClone(node);
    },
    move: async (id: string, parentId: string, index = 0) => {
      const node = bookmarks.find(row => row.id === id)!;
      Object.assign(node, { parentId, index });
      return structuredClone(node);
    },
    remove: async () => { throw new Error('This scenario never removes bookmarks'); }
  };
  const metadata = new DexieMetadataRepository(database);
  const operations = new DexieOperationRepository(database);
  const writes = new ExternalWriteService({
    bookmarks: browserBookmarks, metadata, operations, journal: new DexieExternalRequestRepository(database)
  });
  const plans = new ExternalPlanService({
    bookmarks: browserBookmarks, metadata, operations, writes, repository: new DexieExternalPlanRepository(database)
  });
  const { application, manager, sender } = createManagement(writes, plans, bookmarks);
  const runner = new TaskRunner(new DexieTaskRepository(database));
  runner.register('external-plan', context => application.runExternalPlan(context));
  await application.configure({ enabled: true, profileName: '浏览器' });
  const credentials = await application.pair({
    name: '批量助手', folderIds: ['work'], includeNotes: false, allowWrites: true, allowBatchWrites: true
  });
  const result = await application.execute(credentials, {
    tool: 'siftmark_propose_plan',
    input: {
      requestId: crypto.randomUUID(), title: '整理文章',
      items: [{
        id: 'rename', tool: 'siftmark_rename_bookmark', reason: '按主题归档',
        input: {
          id: 'article', title: '新标题',
          expected: { parentId: 'work', index: 0, title: '原标题', url: 'https://example.com/article' }
        }
      }]
    }
  });
  if (!result.ok) throw new Error(result.error.message);
  const plan = (await application.recentPlans())[0]!;
  return {
    application, manager, sender, runner, bookmarks,
    identity: { planId: plan.id, version: plan.version, contentHash: plan.contentHash }
  };
}
