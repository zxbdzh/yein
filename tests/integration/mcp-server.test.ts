// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer, type Socket } from 'node:net';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createMcpServer } from '../../scripts/mcp/server';
import { invokeNative } from '../../scripts/mcp/pipe-client';
import type { ExternalCredentials, ExternalResult } from '../../src/external/contracts';

const credentials: ExternalCredentials = {
  instanceId: '2f369e25-7e0c-45ef-88ae-efdc9db734a7',
  clientId: 'b8dd8244-e29a-412c-81f7-e9699f036a17',
  token: 'test-only-secret-token-that-must-stay-private'
};
const requestId = '00000000-0000-4000-8000-000000000003';
const expected = { parentId: 'folder-1', index: 2, title: '原始收藏', url: 'https://example.com' };
const writeInputs = [
  {
    name: 'siftmark_save_bookmark',
    input: { requestId, parentId: 'folder-1', title: '收藏', url: 'https://example.com', index: 0 }
  },
  {
    name: 'siftmark_create_folder',
    input: { requestId, parentId: 'folder-1', title: '目录' }
  },
  {
    name: 'siftmark_move_bookmark',
    input: { requestId, id: 'bookmark-1', parentId: 'folder-2', index: 0, expected }
  },
  {
    name: 'siftmark_rename_bookmark',
    input: { requestId, id: 'bookmark-1', title: '新标题', expected }
  },
  {
    name: 'siftmark_set_tags',
    input: { requestId, id: 'bookmark-1', tags: ['新标签'], expectedTags: ['原标签'], expected }
  },
  {
    name: 'siftmark_undo_operation',
    input: { requestId, operationId: '00000000-0000-4000-8000-000000000004' }
  }
];
const planId = '00000000-0000-4000-8000-000000000005';
const contentHash = 'a'.repeat(64);
const planItems = [
  { id: 'folder', tool: 'siftmark_create_folder', input: { parentId: 'folder-1', title: '分类' } },
  {
    id: 'save', tool: 'siftmark_save_bookmark', reason: '归入新目录',
    input: { parentId: '$folder', title: '收藏', url: 'https://example.com', index: 0 }
  },
  { id: 'move', tool: 'siftmark_move_bookmark', input: { id: 'bookmark-1', parentId: '$folder', expected } },
  { id: 'rename', tool: 'siftmark_rename_bookmark', input: { id: 'bookmark-1', title: '新标题', expected } },
  {
    id: 'tags', tool: 'siftmark_set_tags',
    input: { id: 'bookmark-1', tags: ['分类'], expectedTags: [], expected }
  }
];
const planInputs = [
  { name: 'siftmark_propose_plan', input: { requestId, title: '批量分类', items: planItems } },
  { name: 'siftmark_update_plan', input: { requestId, planId, expectedVersion: 1, title: '调整分类', items: planItems } },
  { name: 'siftmark_get_plan', input: { planId } },
  { name: 'siftmark_execute_plan', input: { requestId, planId, version: 1, contentHash } },
  { name: 'siftmark_cancel_plan', input: { requestId, planId } },
  { name: 'siftmark_undo_plan', input: { requestId, planId } }
];
const planMutations = planInputs.filter(({ name }) => name !== 'siftmark_get_plan');
const cleanups: Array<() => Promise<void>> = [];
// 仅在子进程内存中打包入口，不写入主代理负责的 output 目录。
const stdioBootstrap = `
  const { buildSync } = require('esbuild');
  const { Module } = require('node:module');
  const entry = require('node:path').resolve('scripts/mcp/main.ts');
  const source = buildSync({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
  }).outputFiles[0].text;
  const adapter = new Module(entry);
  adapter.filename = entry;
  adapter.paths = module.paths;
  adapter._compile(source, entry);
`;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect(invoke: Parameters<typeof createMcpServer>[0]['invoke'] = async () => ({
  ok: true,
  data: {}
})) {
  const server = createMcpServer({ credentials, invoke });
  const client = new Client({ name: 'siftmark-test', version: '1.0.0' });
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function listen(handler: (socket: Socket) => void) {
  const endpoint = `\\\\.\\pipe\\siftmark-sdk-test-${randomUUID()}`;
  const server = createServer(handler);
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      server.off('error', reject);
      resolve();
    });
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });
  return endpoint;
}

describe('MCP 工具适配', () => {
  it('通过真实 SDK 发现十九项工具及读写安全注释，发现信息不携带凭据', async () => {
    const client = await connect();
    const discovery = await client.listTools();
    expect(discovery.tools.map(tool => tool.name).sort()).toEqual([
      'siftmark_cancel_plan', 'siftmark_create_folder', 'siftmark_execute_plan',
      'siftmark_get_bookmark', 'siftmark_get_knowledge_chunk', 'siftmark_get_plan', 'siftmark_get_request',
      'siftmark_list_folder', 'siftmark_move_bookmark', 'siftmark_propose_plan', 'siftmark_rename_bookmark',
      'siftmark_save_bookmark', 'siftmark_search', 'siftmark_search_knowledge', 'siftmark_set_tags', 'siftmark_status',
      'siftmark_undo_operation', 'siftmark_undo_plan', 'siftmark_update_plan'
    ]);
    const expectedAnnotations: Record<string, [boolean, boolean]> = {
      siftmark_get_request: [true, false],
      siftmark_search_knowledge: [true, false],
      siftmark_get_knowledge_chunk: [true, false],
      siftmark_status: [true, false],
      siftmark_search: [true, false],
      siftmark_get_bookmark: [true, false],
      siftmark_list_folder: [true, false],
      siftmark_save_bookmark: [false, false],
      siftmark_create_folder: [false, false],
      siftmark_move_bookmark: [false, true],
      siftmark_rename_bookmark: [false, true],
      siftmark_set_tags: [false, true],
      siftmark_undo_operation: [false, true],
      siftmark_propose_plan: [false, false],
      siftmark_update_plan: [false, false],
      siftmark_get_plan: [true, false],
      siftmark_execute_plan: [false, true],
      siftmark_cancel_plan: [false, false],
      siftmark_undo_plan: [false, true]
    };
    for (const tool of discovery.tools) {
      expect(tool.description?.length).toBeGreaterThan(10);
      expect(tool.description).toMatch(/[\u4e00-\u9fff]/);
      const [readOnlyHint, destructiveHint] = expectedAnnotations[tool.name]!;
      expect(tool.annotations).toEqual({
        readOnlyHint, destructiveHint, idempotentHint: true, openWorldHint: false
      });
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
    for (const secret of Object.values(credentials)) {
      expect(JSON.stringify(discovery)).not.toContain(secret);
    }
  });

  it('知识工具声明授权原文与引用边界，私有同步请求不参与发现', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const name of ['siftmark_search_knowledge', 'siftmark_get_knowledge_chunk']) {
      const tool = tools.find(candidate => candidate.name === name)!;
      for (const boundary of ['用户已保存', '授权', '摘要', '原文', '引用', '不命中', '不虚构']) {
        expect(tool.description).toContain(boundary);
      }
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
    expect(tools.some(tool => tool.name.startsWith('_knowledge_'))).toBe(false);
    const knowledge = tools.find(tool => tool.name === 'siftmark_search_knowledge')!;
    expect(knowledge.inputSchema.required).toEqual(['text']);
    expect(knowledge.inputSchema.properties?.limit).toMatchObject({ maximum: 20, default: 10 });
    expect(tools.find(tool => tool.name === 'siftmark_get_knowledge_chunk')?.inputSchema.required).toEqual(['chunkId']);
  });

  it('发现信息明确写权限、幂等、并发和取消限制，并发布严格参数 schema', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const { name } of writeInputs) {
      const tool = tools.find(candidate => candidate.name === name)!;
      expect(tool.description).toContain('客户端必须有写权限');
      expect(tool.description).toContain('UUID requestId');
      expect(tool.description).toContain('同一 requestId 和相同参数');
      expect(tool.description).toContain('参数不同返回 conflict');
      expect(tool.description).toContain('取消不代表未执行');
      expect(tool.description).toContain('siftmark_get_request');
      expect(tool.description).toContain('不要自动重试写入');
      expect(tool.description).toContain('不提供任意删除');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.required).toContain('requestId');
      expect(tool.inputSchema.properties?.requestId).toMatchObject({ type: 'string', format: 'uuid' });
    }
    for (const name of ['siftmark_save_bookmark', 'siftmark_create_folder']) {
      expect(tools.find(tool => tool.name === name)?.description).toContain('目标目录必须已授权');
    }
    for (const name of ['siftmark_move_bookmark', 'siftmark_rename_bookmark', 'siftmark_set_tags']) {
      const tool = tools.find(candidate => candidate.name === name)!;
      expect(tool.description).toContain('修改前先调用 siftmark_get_bookmark');
      expect(tool.description).toContain('expected 快照');
      expect(tool.inputSchema.required).toContain('expected');
      expect(tool.inputSchema.properties?.expected).toMatchObject({
        type: 'object', additionalProperties: false, required: ['parentId', 'index', 'title', 'url']
      });
    }
    expect(tools.find(tool => tool.name === 'siftmark_set_tags')?.inputSchema.required).toContain('expectedTags');
    expect(tools.find(tool => tool.name === 'siftmark_undo_operation')?.description)
      .toContain('仅本客户端自己的 operationId');
    expect(tools.find(tool => tool.name === 'siftmark_get_request')?.inputSchema.required).toEqual(['requestId']);
  });

  it('方案工具发现说明独立批量授权、设置页批准及异步执行与撤销边界', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const description = (name: string) => tools.find(tool => tool.name === name)!.description!;
    for (const name of [
      'siftmark_propose_plan', 'siftmark_update_plan', 'siftmark_execute_plan',
      'siftmark_cancel_plan', 'siftmark_undo_plan'
    ]) {
      const tool = tools.find(candidate => candidate.name === name)!;
      expect(tool.description).toContain('allowBatchWrites');
      expect(tool.description).toContain('allowWrites');
      expect(tool.description).toContain('分别启用');
      expect(tool.description).toContain('旧客户端默认关闭');
      expect(tool.description).toContain('MCP 不能自行批准或授予权限');
      expect(tool.description).toContain('UUID requestId');
      expect(tool.description).toContain('同一 requestId 和相同参数');
      expect(tool.description).toContain('参数不同返回 conflict');
      expect(tool.description).toContain('outcome_unknown');
      expect(tool.description).toContain('不要自动重试');
      expect(tool.inputSchema.required).toContain('requestId');
      expect(tool.inputSchema.properties?.requestId).toMatchObject({ type: 'string', format: 'uuid' });
    }
    for (const name of ['siftmark_propose_plan', 'siftmark_update_plan']) {
      expect(description(name)).toContain('仅持久化方案，不变更收藏');
      expect(description(name)).toContain('最多 20 项');
      expect(description(name)).toContain('parentId');
      expect(description(name)).toContain('$步骤id');
      expect(description(name)).toContain('仅引用前面创建的目录');
      expect(description(name)).toContain('不能传 approved=true');
      expect(description(name)).toContain('设置页');
      expect(description(name)).toContain('version');
      expect(description(name)).toContain('contentHash');
      expect(tools.find(tool => tool.name === name)?.inputSchema.properties?.items)
        .toMatchObject({ type: 'array', minItems: 1, maxItems: 20 });
    }
    expect(description('siftmark_execute_plan')).toContain('相同 version 和 contentHash');
    expect(description('siftmark_execute_plan')).toContain('设置页');
    expect(description('siftmark_execute_plan')).toContain('异步 taskId');
    expect(description('siftmark_execute_plan')).toContain('逐项状态');
    expect(description('siftmark_execute_plan')).toContain('siftmark_get_plan');
    expect(description('siftmark_get_plan')).toContain('只读');
    expect(description('siftmark_get_plan')).toContain('逐项状态');
    expect(description('siftmark_cancel_plan')).toContain('停止尚未执行的项目');
    expect(description('siftmark_cancel_plan')).toContain('不自动回滚');
    expect(description('siftmark_undo_plan')).toContain('反向撤销已完成项目');
    expect(description('siftmark_undo_plan')).toContain('范围和冲突检查');
  });

  it.each([
    ['siftmark_status', {}, {}],
    ['siftmark_search', { text: '资料', folderId: 'folder-1' }, { text: '资料', folderId: 'folder-1', limit: 50 }],
    ['siftmark_get_bookmark', { id: 'bookmark-1' }, { id: 'bookmark-1' }],
    ['siftmark_list_folder', { id: 'folder-1', limit: 2 }, { id: 'folder-1', limit: 2 }],
    ['siftmark_search_knowledge', { text: '原文' }, { text: '原文', limit: 10 }],
    ['siftmark_get_knowledge_chunk', { chunkId: 'chunk-1' }, { chunkId: 'chunk-1' }]
  ])('调用 %s 时传递凭据、规范化输入和 signal，并返回双格式结果', async (name, input, normalized) => {
    const calls: unknown[][] = [];
    const result: ExternalResult = { ok: true, data: { marker: name, items: [] } };
    const client = await connect(async (...args) => {
      calls.push(args);
      return result;
    });
    const response = await client.callTool({ name, arguments: input });
    expect(calls).toEqual([[credentials, { tool: name, input: normalized }, expect.any(AbortSignal)]]);
    expect(response).toEqual({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false
    });
  });

  it.each([
    { name: 'siftmark_get_request', input: { requestId } },
    ...writeInputs
  ])('真实 SDK 将 $name 严格解析后交付 invoke 并返回结构化结果', async ({ name, input }) => {
    const seen: unknown[] = [];
    const client = await connect(async (_credentials, request) => {
      seen.push(request);
      return { ok: true, data: { request } };
    });
    const response = await client.callTool({ name, arguments: input });
    const result = { ok: true, data: { request: { tool: name, input } } };
    expect(seen).toEqual([{ tool: name, input }]);
    expect(response).toMatchObject({ isError: false, structuredContent: result });
    expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(result) }]);
  });

  it.each(planInputs)('$name 经真实 SDK 和命名管道透传契约输入及异步逐项结果', async ({ name, input }) => {
    const frames: unknown[] = [];
    const result: ExternalResult = {
      ok: true,
      data: {
        planId, version: 1, contentHash,
        taskId: '00000000-0000-4000-8000-000000000006',
        items: [{ id: 'folder', status: 'completed' }, { id: 'save', status: 'pending' }]
      }
    };
    const endpoint = await listen(socket => {
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        frames.push(JSON.parse(frame));
        socket.end(`${JSON.stringify(result)}\n`);
      });
    });
    const client = await connect((connectionCredentials, request, signal) => invokeNative(
      connectionCredentials, request, { endpoint, signal }
    ));
    const response = await client.callTool({ name, arguments: input });
    expect(response).toEqual({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false
    });
    expect(frames).toEqual([{ id: expect.any(String), version: 1, credentials, request: { tool: name, input } }]);
    expect(JSON.stringify(response)).not.toContain(credentials.token);
  });

  it.each(planInputs.filter(({ name }) =>
    name === 'siftmark_propose_plan' || name === 'siftmark_update_plan'
  ))('$name 接受最多二十项并保留前序目录引用及输入规范化', async ({ name, input }) => {
    const calls: unknown[] = [];
    const client = await connect(async (_auth, request) => {
      calls.push(request);
      return { ok: true, data: { planId } };
    });
    const items = Array.from({ length: 20 }, (_, index) => ({
      id: `step-${index}`,
      tool: 'siftmark_create_folder',
      input: { parentId: index === 0 ? 'folder-1' : `$step-${index - 1}`, title: '  分类  ' }
    }));
    const response = await client.callTool({ name, arguments: { ...input, title: '  分类方案  ', items } });
    expect(response.isError).toBe(false);
    expect(calls).toEqual([{
      tool: name,
      input: {
        ...input, title: '分类方案',
        items: items.map(item => ({ ...item, input: { ...item.input, title: '分类' } }))
      }
    }]);
  });

  it.each(planInputs)('$name 输入 strict，拒绝工具批准或授予权限且不调用系统', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => {
      calls++;
      return { ok: true, data: {} };
    });
    for (const override of [
      { approved: true }, { allowWrites: true }, { allowBatchWrites: true },
      { clientId: credentials.clientId }, { unknown: true }
    ]) {
      expect((await client.callTool({ name, arguments: { ...input, ...override } })).isError).toBe(true);
    }
    expect(calls).toBe(0);
  });

  it.each(planMutations)('$name 必须提供 UUID requestId，缺失或非法时不调用系统', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => {
      calls++;
      return { ok: true, data: {} };
    });
    const withoutRequestId = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'requestId'));
    for (const argumentsValue of [withoutRequestId, { ...input, requestId: 'not-a-uuid' }]) {
      expect((await client.callTool({ name, arguments: argumentsValue })).isError).toBe(true);
    }
    expect(calls).toBe(0);
  });

  it.each(planInputs.filter(({ name }) =>
    name === 'siftmark_propose_plan' || name === 'siftmark_update_plan'
  ))('$name 拒绝空方案、超限、重复步骤和非 strict 嵌套输入', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => {
      calls++;
      return { ok: true, data: {} };
    });
    const invalidItems = [
      [],
      Array.from({ length: 21 }, (_, index) => ({ ...planItems[0], id: `step-${index}` })),
      [planItems[0], planItems[0]],
      [{ ...planItems[0], id: '$folder' }],
      [{ ...planItems[0], approved: true }],
      [{ ...planItems[0], input: { ...planItems[0]!.input, requestId } }],
      [{ ...planItems[0], input: { ...planItems[0]!.input, approved: true } }],
      [{ id: 'undo', tool: 'siftmark_undo_operation', input: { operationId: planId } }],
      [{ id: 'save', tool: 'siftmark_save_bookmark', input: { parentId: '$folder', title: '收藏', url: 'file:///private' } }],
      [{ id: 'move', tool: 'siftmark_move_bookmark', input: { id: 'bookmark-1', parentId: '$folder' } }],
      [{ id: 'tags', tool: 'siftmark_set_tags', input: { id: 'bookmark-1', tags: ['分类'], expected } }]
    ];
    for (const items of invalidItems) {
      expect((await client.callTool({ name, arguments: { ...input, items } })).isError).toBe(true);
    }
    expect(calls).toBe(0);
  });

  it.each([
    { name: 'siftmark_update_plan', input: { ...planInputs[1]!.input, expectedVersion: 0 } },
    { name: 'siftmark_get_plan', input: { planId: 'not-a-uuid' } },
    { name: 'siftmark_get_plan', input: { planId, requestId } },
    { name: 'siftmark_execute_plan', input: { requestId, planId, version: 0, contentHash } },
    { name: 'siftmark_execute_plan', input: { requestId, planId, version: 1.5, contentHash } },
    { name: 'siftmark_execute_plan', input: { requestId, planId, version: 1, contentHash: 'a'.repeat(63) } },
    { name: 'siftmark_execute_plan', input: { requestId, planId, version: 1, contentHash: 'A'.repeat(64) } },
    { name: 'siftmark_execute_plan', input: { requestId, planId, version: 1 } },
    { name: 'siftmark_cancel_plan', input: { requestId, planId, expectedVersion: 1 } },
    { name: 'siftmark_undo_plan', input: { requestId, planId, expectedVersion: 1 } },
    ...planInputs.filter(({ name }) => name !== 'siftmark_propose_plan')
      .map(({ name, input }) => ({ name, input: { ...input, planId: 'not-a-uuid' } }))
  ])('$name 严格按当前方案标识、版本和内容哈希契约校验', async ({ name, input }) => {
    let invoked = false;
    const client = await connect(async () => {
      invoked = true;
      return { ok: true, data: {} };
    });
    expect((await client.callTool({ name, arguments: input })).isError).toBe(true);
    expect(invoked).toBe(false);
  });

  it.each(writeInputs)('$name 缺少或使用非 UUID requestId 时由真实 SDK 拒绝', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => { calls++; return { ok: true, data: {} }; });
    const withoutRequestId = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'requestId'));
    for (const arguments_ of [withoutRequestId, { ...input, requestId: 'not-a-uuid' }]) {
      expect(await client.callTool({ name, arguments: arguments_ })).toMatchObject({ isError: true });
    }
    expect(calls).toBe(0);
  });

  it.each(writeInputs)('$name 拒绝未知写入字段', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => { calls++; return { ok: true, data: {} }; });
    expect(await client.callTool({ name, arguments: { ...input, deleteAll: true } }))
      .toMatchObject({ isError: true });
    expect(calls).toBe(0);
  });

  it.each(writeInputs.filter(({ input }) => 'expected' in input))(
    '$name 拒绝缺失、不完整及含未知字段的 expected 快照',
    async ({ name, input }) => {
      let calls = 0;
      const client = await connect(async () => { calls++; return { ok: true, data: {} }; });
      const withoutExpected = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'expected'));
      for (const arguments_ of [
        withoutExpected,
        { ...input, expected: { parentId: expected.parentId } },
        { ...input, expected: { ...expected, revision: 'extra' } }
      ]) {
        expect(await client.callTool({ name, arguments: arguments_ })).toMatchObject({ isError: true });
      }
      expect(calls).toBe(0);
    }
  );

  it('只读业务错误保留外部错误码，边界异常统一脱敏为 unavailable', async () => {
    let shouldThrow = false;
    const businessError: ExternalResult = {
      ok: false, error: { code: 'unauthorized', message: '客户端授权已撤销' }
    };
    const client = await connect(async () => {
      if (shouldThrow) throw new Error(`${credentials.token} \\\\.\\pipe\\private-instance`);
      return businessError;
    });
    const businessResponse = await client.callTool({ name: 'siftmark_status', arguments: {} });
    expect(businessResponse).toEqual({
      content: [{ type: 'text', text: JSON.stringify(businessError) }],
      structuredContent: businessError,
      isError: true
    });
    shouldThrow = true;
    const response = await client.callTool({ name: 'siftmark_status', arguments: {} });
    expect(response).toMatchObject({
      isError: true,
      structuredContent: { ok: false, error: { code: 'unavailable' } }
    });
    expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(response.structuredContent) }]);
    expect(JSON.stringify(response)).not.toContain(credentials.token);
    expect(JSON.stringify(response)).not.toContain('private-instance');
  });

  it.each(writeInputs)('$name 调用边界抛错时返回 outcome_unknown 且不重试', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => {
      calls++;
      throw new Error(`${credentials.token} \\\\.\\pipe\\private-instance`);
    });
    const response = await client.callTool({ name, arguments: input });
    expect(response).toMatchObject({
      isError: true,
      structuredContent: { ok: false, error: { code: 'outcome_unknown' } }
    });
    expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(response.structuredContent) }]);
    expect(JSON.stringify(response)).toContain('siftmark_get_request');
    expect(JSON.stringify(response)).not.toContain(credentials.token);
    expect(JSON.stringify(response)).not.toContain('private-instance');
    expect(calls).toBe(1);
  });

  it.each(planMutations)('$name 调用边界抛错需确认方案是否登记，返回 outcome_unknown 且不重试', async ({ name, input }) => {
    let calls = 0;
    const client = await connect(async () => {
      calls++;
      throw new Error(`${credentials.token} \\\\.\\pipe\\private-instance`);
    });
    const response = await client.callTool({ name, arguments: input });
    expect(response).toMatchObject({
      isError: true,
      structuredContent: { ok: false, error: { code: 'outcome_unknown' } }
    });
    expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(response.structuredContent) }]);
    const serialized = JSON.stringify(response);
    expect(serialized).toContain('siftmark_get_plan');
    expect(serialized).toContain('登记');
    expect(serialized).toContain('不代表已修改收藏');
    expect(serialized).not.toContain(credentials.token);
    expect(serialized).not.toContain('private-instance');
    expect(calls).toBe(1);
  });

  it('get_plan 调用边界抛错仍返回 unavailable', async () => {
    const client = await connect(async () => { throw new Error('private-instance'); });
    expect(await client.callTool({ name: 'siftmark_get_plan', arguments: { planId } })).toMatchObject({
      isError: true, structuredContent: { ok: false, error: { code: 'unavailable' } }
    });
  });

  it.each([
    { name: 'siftmark_get_request', input: { requestId } },
    ...writeInputs
  ])('$name 经真实 SDK 和本地管道完整传递请求与结果', async ({ name, input }) => {
    const frames: unknown[] = [];
    const result: ExternalResult = {
      ok: true, data: { requestId, operationId: '00000000-0000-4000-8000-000000000004' }
    };
    const endpoint = await listen(socket => {
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        frames.push(JSON.parse(frame));
        socket.end(`${JSON.stringify(result)}\n`);
      });
    });
    const client = await connect((connectionCredentials, request, signal) => invokeNative(
      connectionCredentials, request, { endpoint, signal }
    ));
    expect(await client.callTool({ name, arguments: input })).toEqual({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false
    });
    expect(frames).toEqual([{
      id: expect.any(String), version: 1, credentials, request: { tool: name, input }
    }]);
  });

  it.each((['forbidden', 'conflict', 'not_found', 'invalid_request', 'unavailable', 'outcome_unknown'] as const)
    .flatMap(code => [writeInputs[0]!, ...planInputs].map(({ name, input }) => ({ code, name, input }))))(
    '真实 SDK 保留 $name 管道返回的 $code 业务错误',
    async ({ code, name, input }) => {
      const frames: unknown[] = [];
      const result: ExternalResult = { ok: false, error: { code, message: '写入未获许可或结果需确认' } };
      const endpoint = await listen(socket => {
        let frame = '';
        socket.on('data', chunk => {
          frame += chunk.toString();
          if (!frame.includes('\n')) return;
          frames.push(JSON.parse(frame));
          socket.end(`${JSON.stringify(result)}\n`);
        });
      });
      const client = await connect((connectionCredentials, request, signal) => invokeNative(
        connectionCredentials, request, { endpoint, signal }
      ));
      expect(await client.callTool({ name, arguments: input })).toEqual({
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
        isError: true
      });
      expect(frames).toHaveLength(1);
    }
  );

  it.each([writeInputs[0]!, ...planMutations])('真实 SDK 取消已发出的 $name 时关闭管道，结果为 outcome_unknown 且不重试', async ({ name, input }) => {
    const controller = new AbortController();
    let frames = 0;
    let closed = false;
    let confirmReceived!: () => void;
    const received = new Promise<void>(resolve => { confirmReceived = resolve; });
    const endpoint = await listen(socket => {
      socket.on('close', () => { closed = true; });
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        frames++;
        confirmReceived();
      });
    });
    let pipeResult: ExternalResult | undefined;
    const client = await connect(async (connectionCredentials, request, signal) => {
      pipeResult = await invokeNative(connectionCredentials, request, { endpoint, signal });
      return pipeResult;
    });
    const pending = client.callTool({ name, arguments: input }, undefined, { signal: controller.signal })
      .catch(error => error);
    await received;
    controller.abort();
    expect(await pending).toBeInstanceOf(Error);
    await expect.poll(() => pipeResult).toMatchObject({
      ok: false, error: { code: 'outcome_unknown' }
    });
    await expect.poll(() => closed).toBe(true);
    expect(frames).toBe(1);
  });

  it('执行方案超时后通过 get_plan 确认 taskId 和逐项状态，不自动重试执行', async () => {
    const requests: unknown[] = [];
    const confirmed: ExternalResult = {
      ok: true,
      data: {
        planId, version: 1, contentHash,
        taskId: '00000000-0000-4000-8000-000000000006',
        items: [{ id: 'folder', status: 'completed' }, { id: 'save', status: 'pending' }]
      }
    };
    const endpoint = await listen(socket => {
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        const parsed = JSON.parse(frame);
        requests.push(parsed.request);
        if (parsed.request.tool === 'siftmark_get_plan') socket.end(`${JSON.stringify(confirmed)}\n`);
      });
    });
    const client = await connect((connectionCredentials, request, signal) => invokeNative(
      connectionCredentials, request, { endpoint, signal, timeoutMs: 100 }
    ));
    const execution = planInputs.find(({ name }) => name === 'siftmark_execute_plan')!;
    expect(await client.callTool({ name: execution.name, arguments: execution.input })).toMatchObject({
      isError: true, structuredContent: { ok: false, error: { code: 'outcome_unknown' } }
    });
    expect(await client.callTool({ name: 'siftmark_get_plan', arguments: { planId } })).toEqual({
      content: [{ type: 'text', text: JSON.stringify(confirmed) }],
      structuredContent: confirmed,
      isError: false
    });
    expect(requests).toEqual([
      { tool: execution.name, input: execution.input }, { tool: 'siftmark_get_plan', input: { planId } }
    ]);
  });

  it('写入超时后可通过 get_request 确认上游结果，不自动重试写入', async () => {
    const requests: unknown[] = [];
    const confirmed: ExternalResult = { ok: true, data: { requestId, status: 'succeeded' } };
    const endpoint = await listen(socket => {
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        const parsed = JSON.parse(frame);
        requests.push(parsed.request);
        if (parsed.request.tool === 'siftmark_get_request') {
          socket.end(`${JSON.stringify(confirmed)}\n`);
        }
      });
    });
    const client = await connect((connectionCredentials, request, signal) => invokeNative(
      connectionCredentials, request, { endpoint, signal, timeoutMs: 100 }
    ));
    expect(await client.callTool({
      name: 'siftmark_save_bookmark', arguments: writeInputs[0]!.input
    })).toMatchObject({
      isError: true, structuredContent: { ok: false, error: { code: 'outcome_unknown' } }
    });
    expect(await client.callTool({
      name: 'siftmark_get_request', arguments: { requestId }
    })).toMatchObject({ isError: false, structuredContent: confirmed });
    expect(requests).toEqual([
      { tool: 'siftmark_save_bookmark', input: writeInputs[0]!.input },
      { tool: 'siftmark_get_request', input: { requestId } }
    ]);
  });

  it('同 requestId 不同参数的上游 conflict 经真实 SDK 透传', async () => {
    const requests: unknown[] = [];
    const success: ExternalResult = { ok: true, data: { requestId } };
    const conflict: ExternalResult = {
      ok: false, error: { code: 'conflict', message: '同一 requestId 已使用不同参数' }
    };
    const endpoint = await listen(socket => {
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        requests.push(JSON.parse(frame).request);
        // 上游响应是传输夹具；requestId 的实际冲突判定由应用负责。
        socket.end(`${JSON.stringify(requests.length === 1 ? success : conflict)}\n`);
      });
    });
    const client = await connect((connectionCredentials, request, signal) => invokeNative(
      connectionCredentials, request, { endpoint, signal }
    ));
    expect(await client.callTool({
      name: 'siftmark_save_bookmark', arguments: writeInputs[0]!.input
    })).toMatchObject({ isError: false, structuredContent: success });
    const changed = { ...writeInputs[0]!.input, title: '不同参数' };
    expect(await client.callTool({
      name: 'siftmark_save_bookmark', arguments: changed
    })).toMatchObject({ isError: true, structuredContent: conflict });
    expect(requests).toEqual([
      { tool: 'siftmark_save_bookmark', input: writeInputs[0]!.input },
      { tool: 'siftmark_save_bookmark', input: changed }
    ]);
  });

  it.each([
    { ...credentials, instanceId: '../other-instance' },
    { ...credentials, clientId: '' },
    { ...credentials, token: 'short' },
    { ...credentials, token: 'x'.repeat(129) },
    { ...credentials, extra: true }
  ])('拒绝无效凭据，错误不包含凭据值', invalid => {
    expect(() => createMcpServer({ credentials: invalid, invoke: async () => ({ ok: true, data: {} }) }))
      .toThrow('外部连接凭据无效');
  });

  it.each([
    ['siftmark_status', { extra: true }],
    ['siftmark_search', { text: '资料', limit: 0 }],
    ['siftmark_search', { text: '资料', cursor: 'invalid-cursor' }],
    ['siftmark_search', { text: '资料', token: credentials.token }],
    ['siftmark_get_bookmark', {}],
    ['siftmark_get_bookmark', { id: 12 }],
    ['siftmark_list_folder', { limit: 101 }],
    ['siftmark_list_folder', { id: 'folder-1', unknown: true }],
    ['siftmark_get_request', {}],
    ['siftmark_get_request', { requestId: 'not-a-uuid' }],
    ['siftmark_get_request', { requestId, clientId: credentials.clientId }],
    ['siftmark_save_bookmark', { ...writeInputs[0]!.input, url: 'file:///private.txt' }],
    ['siftmark_create_folder', { ...writeInputs[1]!.input, title: '   ' }],
    ['siftmark_move_bookmark', { ...writeInputs[2]!.input, index: -1 }],
    ['siftmark_rename_bookmark', { ...writeInputs[3]!.input, title: '   ' }],
    ['siftmark_set_tags', { requestId, id: 'bookmark-1', tags: ['标签'], expected }],
    ['siftmark_set_tags', { ...writeInputs[4]!.input, tags: ['标签', ' 标签 '] }],
    ['siftmark_undo_operation', { ...writeInputs[5]!.input, operationId: 'not-a-uuid' }],
    ['siftmark_delete_bookmark', { id: 'bookmark-1' }]
  ])('非法调用 %s 被 SDK 拒绝且不会到达应用边界', async (name, input) => {
    let invoked = false;
    const client = await connect(async () => {
      invoked = true;
      return { ok: true, data: {} };
    });
    const response = await client.callTool({ name, arguments: input });
    expect(response.isError).toBe(true);
    expect(invoked).toBe(false);
    expect(JSON.stringify(response)).not.toContain(credentials.token);
  });

  it('入口从环境变量读取凭据，经真实 stdio SDK 调用本机管道', async () => {
    const frames: unknown[] = [];
    const sockets = new Set<Socket>();
    const result: ExternalResult = { ok: true, data: { profileName: 'stdio 资料库' } };
    const bridge = createServer(socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        frames.push(JSON.parse(frame));
        socket.end(`${JSON.stringify(result)}\n`);
      });
    });
    cleanups.push(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      bridge.once('error', reject);
      bridge.listen(`\\\\.\\pipe\\siftmark-bridge-${credentials.instanceId}`, resolve);
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['-e', stdioBootstrap],
      env: {
        ...getDefaultEnvironment(),
        SIFTMARK_INSTANCE_ID: credentials.instanceId,
        SIFTMARK_CLIENT_ID: credentials.clientId,
        SIFTMARK_TOKEN: credentials.token
      },
      cwd: process.cwd(),
      stderr: 'pipe'
    });
    let stderr = '';
    transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    const client = new Client({ name: 'siftmark-stdio-test', version: '1.0.0' });
    cleanups.push(async () => {
      await client.close();
      await transport.close();
    });
    await client.connect(transport);
    expect((await client.listTools()).tools).toHaveLength(19);
    expect(await client.callTool({ name: 'siftmark_status', arguments: {} })).toMatchObject({
      structuredContent: result, isError: false
    });
    expect(frames).toEqual([{
      id: expect.any(String), version: 1, credentials, request: { tool: 'siftmark_status', input: {} }
    }]);
    expect(stderr).toBe('');
  });

  it.each([
    {},
    { SIFTMARK_INSTANCE_ID: '../private' },
    { SIFTMARK_CLIENT_ID: 'invalid-client' },
    { SIFTMARK_TOKEN: 'short' }
  ])('入口对缺失或非法凭据以失败状态退出，不写入 stdio', invalid => {
    const child = spawnSync(process.execPath, ['-e', stdioBootstrap], {
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        ...(Object.keys(invalid).length ? {
          SIFTMARK_INSTANCE_ID: credentials.instanceId,
          SIFTMARK_CLIENT_ID: credentials.clientId,
          SIFTMARK_TOKEN: credentials.token
        } : {}),
        ...invalid
      },
      encoding: 'utf8',
      timeout: 5000
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(child.stdout).toBe('');
    expect(child.stderr).toBe('');
  });
});
