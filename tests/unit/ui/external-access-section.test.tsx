import { webcrypto } from 'node:crypto';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalAccessSection } from '../../../src/ui/options/ExternalAccessSection';
import { ExternalApplicationService } from '../../../src/external/application-service';
import { ExternalNativeBridge } from '../../../src/external/native-bridge';
import { ExternalManagementService } from '../../../src/external/management-service';
import { ExternalWriteService } from '../../../src/external/write-service';
import { DexieExternalRequestRepository } from '../../../src/external/request-repository';
import { openSiftmarkDatabase } from '../../../src/storage/database';
import { DexieMetadataRepository } from '../../../src/storage/metadata-repository';
import { DexieOperationRepository } from '../../../src/operations/operation-repository';
import { ExternalPlanService } from '../../../src/external/plan-service';
import { DexieExternalPlanRepository } from '../../../src/external/plan-repository';
import { DexieTaskRepository } from '../../../src/tasks/task-repository';
import { TaskRunner } from '../../../src/tasks/task-runner';
import type { BookmarkNode } from '../../../src/bookmarks/types';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];

describe('ExternalAccessSection', () => {
  beforeEach(() => vi.stubGlobal('crypto', webcrypto));
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    for (const database of databases.splice(0)) {
      database.close();
      await Dexie.delete(database.name);
    }
  });

  it('pairs a client with a chosen folder and allows the user to revoke it', async () => {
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
    let hostReady: ((message: unknown) => void) | undefined;
    let instanceId = '';
    const bridge = new ExternalNativeBridge({
      application,
      connect: () => ({
        postMessage: (message: unknown) => {
          instanceId = (message as { instanceId: string }).instanceId;
        },
        disconnect: () => undefined,
        onMessage: { addListener: (listener: (message: unknown) => void) => { hostReady = listener; } },
        onDisconnect: { addListener: () => undefined }
      }),
      retry: async () => undefined, clearRetry: async () => undefined
    });
    const manager = new ExternalManagementService({
      application, bridge, extensionId: 'extension-id',
      optionsUrl: 'chrome-extension://extension-id/options.html'
    });
    vi.stubGlobal('browser', {
      runtime: {
        id: 'extension-id',
        getURL: (path: string) => `chrome-extension://extension-id/${path.replace(/^\//, '')}`,
        sendMessage: async (message: { input: unknown }) => manager.handle(
          message.input, { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' }
        )
      }
    });
    render(<ExternalAccessSection />);
    const enabled = await screen.findByRole('checkbox', { name: '开启外部 AI 连接' });
    expect(screen.getByRole('link', { name: '下载 Windows MCP 组件' }))
      .toHaveAttribute('href', 'chrome-extension://extension-id/siftmark-windows-mcp.zip');
    await waitFor(() => expect(enabled).not.toBeDisabled());
    fireEvent.click(enabled);
    await waitFor(() => expect(enabled).toBeChecked());
    await waitFor(() => expect(hostReady).toBeTypeOf('function'));
    hostReady!({ kind: 'ready', version: 1, instanceId });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('本机组件已连接'), {
      timeout: 4000
    });
    fireEvent.change(screen.getByRole('textbox', { name: '客户端名称' }), { target: { value: '桌面助手' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP 服务文件' }), {
      target: { value: 'C:\\Siftmark\\server.cjs' }
    });
    expect(screen.getByRole('checkbox', { name: '允许读取私人笔记' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '允许单条收藏写入' })).not.toBeChecked();
    expect(screen.getByText(/授权范围内.*保存.*建目录.*移动.*改名.*标签.*撤销/))
      .toBeVisible();
    expect(screen.getByRole('button', { name: '创建配对配置' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '工作' }));
    fireEvent.click(screen.getByRole('button', { name: '创建配对配置' }));

    const configField = await screen.findByRole('textbox', { name: 'MCP 客户端配置' });
    const config = JSON.parse((configField as HTMLTextAreaElement).value);
    const credentials = {
      instanceId: config.mcpServers.siftmark.env.SIFTMARK_INSTANCE_ID,
      clientId: config.mcpServers.siftmark.env.SIFTMARK_CLIENT_ID,
      token: config.mcpServers.siftmark.env.SIFTMARK_TOKEN
    };
    expect(config.mcpServers.siftmark.args).toEqual(['C:\\Siftmark\\server.cjs']);
    expect(await application.execute(credentials, { tool: 'siftmark_status', input: {} }))
      .toMatchObject({ ok: true });
    expect((await application.status()).clients[0]?.allowWrites).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '撤销 桌面助手 的授权' }));

    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'MCP 客户端配置' })).not.toBeInTheDocument());
    expect(await application.execute(credentials, { tool: 'siftmark_status', input: {} }))
      .toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('creates a writable pairing only after opting in and shows its secret only once', async () => {
    const { application } = createSettings();
    await application.configure({ enabled: true, profileName: '浏览器' });
    render(<ExternalAccessSection />);
    const grant = await screen.findByRole('checkbox', { name: '允许单条收藏写入' });
    await waitFor(() => expect(grant).toBeEnabled());
    expect(grant).not.toBeChecked();
    fireEvent.change(screen.getByRole('textbox', { name: '客户端名称' }), { target: { value: '写入助手' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP 服务文件' }), {
      target: { value: 'C:\\Siftmark\\server.cjs' }
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '工作' }));
    fireEvent.click(grant);
    fireEvent.click(screen.getByRole('button', { name: '创建配对配置' }));

    const config = await screen.findByRole('textbox', { name: 'MCP 客户端配置' });
    expect((config as HTMLTextAreaElement).value).toContain('SIFTMARK_TOKEN');
    expect((await application.status()).clients).toMatchObject([{ name: '写入助手', allowWrites: true }]);
    cleanup();
    render(<ExternalAccessSection />);
    await screen.findByRole('button', { name: '撤销 写入助手 的授权' });
    expect(screen.queryByRole('textbox', { name: 'MCP 客户端配置' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '允许单条收藏写入' })).not.toBeChecked();
  });

  it('shows each client grant and persists write toggles while preserving read access', async () => {
    const { application } = createSettings();
    await application.configure({ enabled: true, profileName: '浏览器' });
    const credentials = await application.pair({
      name: '写入助手', folderIds: ['work'], includeNotes: false, allowWrites: true
    });
    await application.pair({ name: '只读助手', folderIds: ['work'], includeNotes: false });
    render(<ExternalAccessSection />);

    const disable = await screen.findByRole('button', { name: '关闭 写入助手 的写入权限' });
    expect(within(disable.closest('li')!).getByText(/可写/)).toBeVisible();
    const readOnly = screen.getByRole('button', { name: '允许 只读助手 写入' });
    expect(within(readOnly.closest('li')!).getByText(/只读/)).toBeVisible();
    fireEvent.click(disable);

    const enable = await screen.findByRole('button', { name: '允许 写入助手 写入' });
    expect(within(enable.closest('li')!).getByText(/只读/)).toBeVisible();
    expect((await application.status()).clients).toMatchObject([
      { id: credentials.clientId, allowWrites: false }, { name: '只读助手', allowWrites: false }
    ]);
    expect(await application.execute(credentials, { tool: 'siftmark_list_folder', input: {} }))
      .toMatchObject({ ok: true, data: { items: [{ id: 'work', title: '工作' }] } });
    cleanup();
    render(<ExternalAccessSection />);
    fireEvent.click(await screen.findByRole('button', { name: '允许 写入助手 写入' }));
    await screen.findByRole('button', { name: '关闭 写入助手 的写入权限' });
    expect((await application.status()).clients[0]?.allowWrites).toBe(true);
  });

  it('requires single writes before opting into batch pairing and clears batch when unchecked', async () => {
    const { application } = createSettings();
    await application.configure({ enabled: true, profileName: '浏览器' });
    render(<ExternalAccessSection />);
    const single = await screen.findByRole('checkbox', { name: '允许单条收藏写入' });
    await waitFor(() => expect(single).toBeEnabled());
    const batch = screen.getByRole('checkbox', { name: '允许批量执行（需设置页审核）' });
    expect(batch).not.toBeChecked();
    expect(batch).toBeDisabled();
    fireEvent.click(single);
    fireEvent.click(batch);
    expect(batch).toBeChecked();
    fireEvent.click(single);
    expect(batch).not.toBeChecked();
    expect(batch).toBeDisabled();
    fireEvent.click(single);
    expect(batch).not.toBeChecked();
    fireEvent.click(batch);
    fireEvent.change(screen.getByRole('textbox', { name: '客户端名称' }), { target: { value: '批量助手' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP 服务文件' }), {
      target: { value: 'C:\\mcp\\server.cjs' }
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '工作' }));
    fireEvent.click(screen.getByRole('button', { name: '创建配对配置' }));

    await screen.findByRole('textbox', { name: 'MCP 客户端配置' });
    expect((await application.status()).clients).toMatchObject([{
      name: '批量助手', allowWrites: true, allowBatchWrites: true
    }]);
    cleanup();
    render(<ExternalAccessSection />);
    await screen.findByRole('button', { name: '撤销 批量助手 的授权' });
    expect(screen.getByRole('checkbox', { name: '允许批量执行（需设置页审核）' })).not.toBeChecked();
  });

  it('toggles existing batch access only for writers and persists the result through real management messages', async () => {
    const { application } = createSettings();
    await application.configure({ enabled: true, profileName: '浏览器' });
    await application.pair({ name: '整理助手', folderIds: ['work'], includeNotes: false, allowWrites: true });
    await application.pair({ name: '只读助手', folderIds: ['work'], includeNotes: false });
    render(<ExternalAccessSection />);
    const enable = await screen.findByRole('button', { name: '允许 整理助手 批量执行' });
    expect(screen.getByRole('button', { name: '允许 只读助手 批量执行' })).toBeDisabled();
    fireEvent.click(enable);
    const disable = await screen.findByRole('button', { name: '关闭 整理助手 的批量权限' });
    expect(within(disable.closest('li')!).getByText(/可写/)).toBeVisible();
    expect((await application.status()).clients[0]?.allowBatchWrites).toBe(true);
    cleanup();
    render(<ExternalAccessSection />);
    fireEvent.click(await screen.findByRole('button', { name: '关闭 整理助手 的批量权限' }));
    await screen.findByRole('button', { name: '允许 整理助手 批量执行' });
    expect((await application.status()).clients[0]?.allowBatchWrites).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '允许 整理助手 批量执行' }));
    await screen.findByRole('button', { name: '关闭 整理助手 的批量权限' });
    fireEvent.click(screen.getByRole('button', { name: '关闭 整理助手 的写入权限' }));
    const single = await screen.findByRole('button', { name: '允许 整理助手 写入' });
    expect(screen.getByRole('button', { name: '允许 整理助手 批量执行' })).toBeDisabled();
    expect(within(single.closest('li')!).getByText(/只读/)).toBeVisible();
    expect((await application.status()).clients[0]).toMatchObject({ allowWrites: false, allowBatchWrites: false });
  });

  it('reviews a proposed plan through real application messages before any bookmark changes', async () => {
    const database = openSiftmarkDatabase(`external-ui-plans-${crypto.randomUUID()}`);
    databases.push(database);
    const nodes: BookmarkNode[] = [
      { id: 'work', parentId: '', index: 0, title: '工作' },
      { id: 'article', parentId: 'work', index: 0, title: '原标题', url: 'https://example.com/article' }
    ];
    const bookmarks = {
      get: async (id: string) => structuredClone(nodes.find(node => node.id === id) ?? null),
      getTree: async () => structuredClone(nodes),
      create: async () => { throw new Error('This scenario only renames bookmarks'); },
      move: async () => { throw new Error('This scenario only renames bookmarks'); },
      update: async (id: string, patch: Pick<BookmarkNode, 'title' | 'url'>) => {
        const node = nodes.find(row => row.id === id)!;
        Object.assign(node, patch);
        return structuredClone(node);
      },
      remove: async () => { throw new Error('This scenario only renames bookmarks'); }
    };
    const metadata = new DexieMetadataRepository(database);
    const operations = new DexieOperationRepository(database);
    const writes = new ExternalWriteService({
      bookmarks, metadata, operations, journal: new DexieExternalRequestRepository(database)
    });
    const plans = new ExternalPlanService({
      bookmarks, metadata, operations, writes, repository: new DexieExternalPlanRepository(database)
    });
    const { application } = createSettings(writes, plans, nodes);
    await application.configure({ enabled: true, profileName: '浏览器' });
    const credentials = await application.pair({
      name: '整理助手', folderIds: ['work'], includeNotes: false, allowWrites: true, allowBatchWrites: true
    });
    expect(await application.execute(credentials, {
      tool: 'siftmark_propose_plan',
      input: {
        requestId: crypto.randomUUID(), title: '可信审核计划', items: [{
          id: 'rename', reason: '便于识别文章', tool: 'siftmark_rename_bookmark',
          input: {
            id: 'article', title: '新标题',
            expected: { parentId: 'work', index: 0, title: '原标题', url: 'https://example.com/article' }
          }
        }]
      }
    })).toMatchObject({ ok: true });
    render(<ExternalAccessSection />);
    await screen.findByRole('heading', { name: '可信审核计划' });
    expect(nodes[1]?.title).toBe('原标题');
    fireEvent.click(screen.getByText('查看全部 1 项改动'));
    expect(screen.getByLabelText('修改前快照')).toHaveTextContent('原标题');
    expect(screen.getByLabelText('目标修改')).toHaveTextContent('新标题');
    expect(document.body).not.toHaveTextContent(credentials.token);
    expect(document.body).not.toHaveTextContent('requestId');
    fireEvent.click(screen.getByRole('button', { name: '批准并执行 可信审核计划' }));
    await waitFor(() => expect(screen.getByText('等待执行')).toBeVisible());
    expect(nodes[1]?.title).toBe('原标题');
    const runner = new TaskRunner(new DexieTaskRepository(database));
    runner.register('external-plan', context => application.runExternalPlan(context));
    await runner.runUntilIdle();
    expect(nodes[1]?.title).toBe('新标题');
    fireEvent.click(screen.getByRole('button', { name: '检查连接' }));
    fireEvent.click(await screen.findByRole('button', { name: '撤销批次 可信审核计划' }));
    await screen.findByText('等待撤销');
    await runner.runUntilIdle();
    expect(nodes[1]?.title).toBe('原标题');
    fireEvent.click(screen.getByRole('button', { name: '检查连接' }));
    await screen.findByText('已撤销');
    expect(screen.getByText('撤销状态：成功')).toBeVisible();
  });

  it('shows an empty write history before any external requests', async () => {
    createSettings();
    render(<ExternalAccessSection />);

    const history = await screen.findByRole('region', { name: '最近外部写入请求' });
    expect(within(history).getByText('暂无外部写入记录')).toBeVisible();
  });

  it('shows recent requests with Chinese tool names, states, times and operation IDs only', async () => {
    const database = openSiftmarkDatabase(`external-settings-${crypto.randomUUID()}`);
    databases.push(database);
    const journal = new DexieExternalRequestRepository(database);
    const { application } = createSettings(new ExternalWriteService({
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
    }));
    await application.configure({ enabled: true, profileName: '浏览器' });
    const requests = [
      { tool: 'siftmark_save_bookmark', label: '保存收藏', state: 'succeeded', status: '成功' },
      { tool: 'siftmark_create_folder', label: '新建目录', state: 'pending', status: '处理中' },
      { tool: 'siftmark_move_bookmark', label: '移动收藏', state: 'failed', status: '失败' },
      { tool: 'siftmark_rename_bookmark', label: '重命名收藏', state: 'outcome_unknown', status: '结果未知' },
      { tool: 'siftmark_set_tags', label: '修改标签', state: 'succeeded', status: '成功' },
      { tool: 'siftmark_undo_operation', label: '撤销操作', state: 'succeeded', status: '成功' }
    ] as const;
    for (const [index, request] of requests.entries()) {
      await journal.finish({
        id: `audit-${index}`, clientId: `client-${index}`, clientName: `客户端 ${index}`,
        requestId: `request-${index}`, tool: request.tool, state: request.state,
        createdAt: Date.UTC(2026, 10, 8, 3, index), updatedAt: Date.UTC(2026, 10, 8, 3, index),
        ...(request.state === 'succeeded' ? { operationId: `operation-${index}` } : {}),
        fingerprint: 'private-hash',
        result: { ok: true, data: { url: 'https://private.example/secret', note: '秘密笔记', token: 'secret-token' } }
      });
    }
    render(<ExternalAccessSection />);

    const history = await screen.findByRole('region', { name: '最近外部写入请求' });
    const rows = within(history).getAllByRole('listitem');
    expect(rows).toHaveLength(requests.length);
    expect(within(history).queryByText('暂无外部写入记录')).not.toBeInTheDocument();
    for (const [index, request] of requests.entries()) {
      const row = rows.find(item => item.textContent?.includes(`客户端 ${index}`))!;
      expect(row).toHaveTextContent(request.label);
      expect(row).toHaveTextContent(request.status);
      expect(within(row).getByText(/\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}:\d{2}/))
        .toHaveAttribute('dateTime', `2026-11-08T03:0${index}:00.000Z`);
      if (request.state === 'succeeded') {
        fireEvent.click(within(row).getByText('操作 ID'));
        expect(within(row).getByText(`operation-${index}`)).toBeVisible();
      }
    }
    for (const secret of ['private-hash', 'https://private.example/secret', '秘密笔记', 'secret-token']) {
      expect(history).not.toHaveTextContent(secret);
    }
  });
});

function createSettings(writes?: ExternalWriteService, plans?: ExternalPlanService, nodes?: BookmarkNode[]) {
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
    retry: async () => undefined, clearRetry: async () => undefined
  });
  const manager = new ExternalManagementService({
    application, bridge, extensionId: 'extension-id',
    optionsUrl: 'chrome-extension://extension-id/options.html'
  });
  vi.stubGlobal('browser', {
    runtime: {
      id: 'extension-id',
      getURL: (path: string) => `chrome-extension://extension-id/${path.replace(/^\//, '')}`,
      sendMessage: async (message: { input: unknown }) => manager.handle(
        message.input, { id: 'extension-id', url: 'chrome-extension://extension-id/options.html' }
      )
    }
  });
  return { application };
}
