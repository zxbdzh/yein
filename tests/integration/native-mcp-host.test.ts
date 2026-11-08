// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../scripts/mcp/server';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalNativeBridge } from '../../src/external/native-bridge';
import { ExternalWriteService } from '../../src/external/write-service';
import { DexieExternalRequestRepository } from '../../src/external/request-repository';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieMetadataRepository } from '../../src/storage/metadata-repository';
import { DexieOperationRepository } from '../../src/operations/operation-repository';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import type { BookmarkNode } from '../../src/bookmarks/types';
import { ExternalPlanService } from '../../src/external/plan-service';
import { DexieExternalPlanRepository } from '../../src/external/plan-repository';
import { DexieTaskRepository } from '../../src/tasks/task-repository';
import { TaskRunner } from '../../src/tasks/task-runner';
import { KnowledgeService } from '../../src/knowledge/service';
import { KnowledgeRepository } from '../../src/knowledge/repository';
import { ChromeKnowledgeSettingsRepository, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { createKnowledgeInvoker, invokeKnowledgeNative } from '../../scripts/mcp/knowledge-client';
import { KnowledgeVectorStore } from '../../scripts/mcp/vector-store';

type Json = Record<string, unknown>;
const hosts: NativeHost[] = [];
const sockets: Socket[] = [];
const source = resolve('scripts/mcp/NativeHost.cs');
let temporaryDirectory: string;
let executable: string;

function frame(message: Json): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

class NativeHost {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<number | null>;
  readonly instanceId: string;
  readonly messages: Json[] = [];
  readonly listeners = new Set<(message: Json) => void>();
  stderr = '';
  private buffer = Buffer.alloc(0);
  private failure: Error | undefined;

  constructor(instanceId: string = randomUUID()) {
    this.instanceId = instanceId;
    this.child = spawn(executable, [], { windowsHide: true, stdio: 'pipe' });
    hosts.push(this);
    this.exited = new Promise((resolveExit) => {
      this.child.once('close', resolveExit);
      this.child.once('error', (error) => { this.failure = error; });
    });
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', (data: Buffer) => { this.stderr += data.toString(); });
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      try {
        while (this.buffer.length >= 4) {
          const length = this.buffer.readUInt32LE(0);
          if (length > 1024 * 1024) throw new Error('Native stdout exceeds 1 MiB');
          if (this.buffer.length < length + 4) break;
          const message = JSON.parse(this.buffer.subarray(4, length + 4).toString('utf8')) as Json;
          this.messages.push(message);
          for (const listener of this.listeners) listener(message);
          this.buffer = this.buffer.subarray(length + 4);
        }
      } catch (error) {
        this.failure = error as Error;
      }
    });
  }

  send(message: Json): void {
    this.child.stdin.write(frame(message));
  }

  async next(timeout = 4000): Promise<Json> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (this.failure) throw this.failure;
      const message = this.messages.shift();
      if (message) return message;
      if (this.child.exitCode !== null) throw new Error(`Host exited: ${this.stderr}`);
      await delay(10);
    }
    throw new Error(`Native frame timeout: ${this.stderr}`);
  }

  async ready(): Promise<void> {
    this.send({ kind: 'hello', version: 1, instanceId: this.instanceId });
    expect(await this.next()).toEqual({ kind: 'ready', version: 1, instanceId: this.instanceId });
  }
}

function pipePath(instanceId: string): string {
  return `\\\\.\\pipe\\siftmark-bridge-${instanceId}`;
}

function request(host: NativeHost, overrides: Json = {}): Json {
  return {
    id: randomUUID(),
    version: 1,
    credentials: { instanceId: host.instanceId, clientId: randomUUID(), token: 'secret-不可泄漏' },
    request: { tool: 'search', input: { query: '中文书签' } },
    ...overrides
  };
}

async function connect(instanceId: string): Promise<Socket> {
  const socket = createConnection(pipePath(instanceId));
  sockets.push(socket);
  socket.on('error', () => {});
  await once(socket, 'connect');
  return socket;
}

function reply(socket: Socket, timeout = 5000): Promise<Json> {
  return new Promise((resolveReply, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    const timer = setTimeout(() => reject(new Error('Pipe response/close timeout')), timeout);
    socket.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > 1024 * 1024 + 1) {
        clearTimeout(timer);
        reject(new Error('Pipe reply exceeds 1 MiB'));
        socket.destroy();
      }
      chunks.push(chunk);
    });
    socket.once('close', () => {
      clearTimeout(timer);
      try {
        const lines = Buffer.concat(chunks).toString('utf8').split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[1]).toBe('');
        resolveReply(JSON.parse(lines[0]!) as Json);
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function call(host: NativeHost, message = request(host)): Promise<{
  socket: Socket;
  response: Promise<Json>;
  message: Json;
}> {
  const socket = await connect(host.instanceId);
  const response = reply(socket);
  // 先挂接拒绝处理，避免测试断言失败后的清理产生未处理 rejection。
  void response.catch(() => {});
  socket.write(`${JSON.stringify(message)}\n`);
  return { socket, response, message };
}

describe.skipIf(process.platform !== 'win32')('Windows native MCP host', () => {
  it('connects the official MCP client through the real host to scoped application behavior', async () => {
    const values: Record<string, unknown> = {};
    const databaseName = `native-write-${randomUUID()}`;
    const database = openSiftmarkDatabase(databaseName);
    let nodes: BookmarkNode[] = [
      { id: 'work', parentId: '', index: 0, title: '工作' },
      { id: 'guide', parentId: 'work', index: 0, title: 'TypeScript 指南', url: 'https://example.com/guide' },
      { id: 'private', parentId: '', index: 1, title: '私人' },
      { id: 'secret', parentId: 'private', index: 0, title: '私人记录', url: 'https://example.com/private' }
    ];
    const bookmarks: BookmarkRepository = {
      get: async id => structuredClone(nodes.find(node => node.id === id) ?? null),
      getTree: async () => structuredClone(nodes),
      create: async input => {
        const node = { ...input, id: randomUUID() };
        nodes.push(node);
        return structuredClone(node);
      },
      update: async (id, patch) => {
        const node = nodes.find(node => node.id === id)!;
        Object.assign(node, patch);
        return structuredClone(node);
      },
      move: async (id, parentId, index = 0) => {
        const node = nodes.find(node => node.id === id)!;
        Object.assign(node, { parentId, index });
        return structuredClone(node);
      },
      remove: async id => { nodes = nodes.filter(node => node.id !== id); }
    };
    const metadata = new DexieMetadataRepository(database);
    const operations = new DexieOperationRepository(database);
    const writes = new ExternalWriteService({
      bookmarks, metadata, operations, journal: new DexieExternalRequestRepository(database)
    });
    const runner = new TaskRunner(new DexieTaskRepository(database));
    const knowledgeSettings = new ChromeKnowledgeSettingsRepository({
      get: async key => ({ [key]: values[key] }),
      set: async input => { Object.assign(values, input); }
    });
    await knowledgeSettings.save({
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      allowModelContent: true
    });
    const knowledgeRepository = new KnowledgeRepository(database);
    const document = await knowledgeRepository.put({
      bookmarkId: 'guide', title: 'TypeScript 指南', url: 'https://example.com/guide',
      text: '原文中介绍了类型收窄与控制流分析，用于减少字符串数字混用错误。', capturedAt: 1, truncated: false
    }, 1_048_576);
    const chunk = (await knowledgeRepository.chunks('guide'))[0]!;
    await knowledgeRepository.saveVectors('guide', document.version, 'embed-space', [{ chunkId: chunk.id, vector: [1, 0, 0] }]);
    const knowledge = new KnowledgeService({
      repository: knowledgeRepository, settings: knowledgeSettings, bookmarks,
      tasks: new DexieTaskRepository(database),
      capturePage: async () => { throw new Error('Unexpected capture'); },
      embedding: async () => ({
        profileId: 'embed', spaceKey: 'embed-space', endpoint: 'https://embed.example.com', model: 'test',
        embed: async () => [[1, 0, 0]]
      })
    });
    const application = new ExternalApplicationService({
      writes,
      knowledge,
      plans: new ExternalPlanService({
        bookmarks, metadata, operations, writes, repository: new DexieExternalPlanRepository(database)
      }),
      storage: {
        get: async key => ({ [key]: values[key] }),
        set: async items => { Object.assign(values, items); }
      },
      loadLibrary: async () => ({ nodes: await bookmarks.getTree(), metadata: await metadata.list() })
    });
    runner.register('external-plan', context => application.runExternalPlan(context));
    await application.configure({ enabled: true, profileName: '集成测试浏览器' });
    const credentials = await application.pair({
      name: '官方 MCP 客户端', folderIds: ['work'], includeNotes: false, allowWrites: true, allowBatchWrites: true
    });
    const host = new NativeHost(credentials.instanceId);
    const bridge = new ExternalNativeBridge({
      application,
      connect: () => ({
        postMessage: message => host.send(message as Json),
        disconnect: () => host.child.stdin.end(),
        onMessage: { addListener: listener => { host.listeners.add(listener); } },
        onDisconnect: { addListener: listener => { host.child.once('exit', listener); } }
      }),
      retry: async () => undefined,
      clearRetry: async () => undefined
    });
    await bridge.refresh();
    await vi.waitFor(() => expect(bridge.status().state).toBe('connected'));
    const vectorStore = new KnowledgeVectorStore(join(temporaryDirectory, `knowledge-${randomUUID()}.sqlite`));
    const invokeKnowledge = createKnowledgeInvoker({ invoke: invokeKnowledgeNative, store: () => vectorStore });
    const server = createMcpServer({
      credentials,
      invoke: (credential, request, signal) => invokeKnowledge(credential, request, { signal })
    });
    const client = new Client({ name: 'full-chain-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      expect(await client.callTool({ name: 'siftmark_search', arguments: { text: '' } })).toMatchObject({
        isError: false,
        structuredContent: {
          ok: true, data: { results: [{ id: 'guide', title: 'TypeScript 指南' }], nextCursor: null }
        }
      });
      expect(await client.callTool({ name: 'siftmark_get_bookmark', arguments: { id: 'secret' } }))
        .toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'not_found' } } });
      expect(await client.callTool({
        name: 'siftmark_search_knowledge', arguments: { text: '类型收窄' }
      })).toMatchObject({
        isError: false,
        structuredContent: { ok: true, data: { mode: 'hybrid', results: [{
          bookmarkId: 'guide', source: 'original', excerpt: expect.stringContaining('控制流分析'),
          chunkId: chunk.id, documentVersion: document.version
        }] } }
      });
      const save = {
        name: 'siftmark_save_bookmark',
        arguments: {
          requestId: randomUUID(), parentId: 'work', title: '经真实管道收藏',
          url: 'https://example.com/native-write'
        }
      };
      const saved = await client.callTool(save);
      expect(saved).toMatchObject({ isError: false, structuredContent: { ok: true, data: { state: 'succeeded' } } });
      expect(await client.callTool(save)).toEqual(saved);
      expect(nodes.filter(node => node.url === save.arguments.url)).toHaveLength(1);
      const content = saved.structuredContent as { data: { operationId: string; bookmarkId: string } };
      expect(await client.callTool({
        name: 'siftmark_undo_operation',
        arguments: { requestId: randomUUID(), operationId: content.data.operationId }
      })).toMatchObject({ isError: false, structuredContent: { ok: true } });
      expect(nodes.some(node => node.id === content.data.bookmarkId)).toBe(false);
      const proposed = await client.callTool({
        name: 'siftmark_propose_plan',
        arguments: { requestId: randomUUID(), title: '真实管道批次', items: [{
          id: 'rename', tool: 'siftmark_rename_bookmark', input: {
            id: 'guide', title: '批量改名',
            expected: { parentId: 'work', index: 0, title: 'TypeScript 指南', url: 'https://example.com/guide' }
          }
        }] }
      });
      expect(proposed).toMatchObject({ isError: false, structuredContent: { ok: true } });
      const identity = (proposed.structuredContent as { data: {
        planId: string; version: number; contentHash: string
      } }).data;
      const planIdentity = { planId: identity.planId, version: identity.version, contentHash: identity.contentHash };
      expect(await client.callTool({
        name: 'siftmark_execute_plan', arguments: { ...planIdentity, requestId: randomUUID() }
      })).toMatchObject({ isError: true, structuredContent: { error: { code: 'forbidden' } } });
      await application.approveExternalPlan(planIdentity);
      expect(await client.callTool({
        name: 'siftmark_execute_plan', arguments: { ...planIdentity, requestId: randomUUID() }
      })).toMatchObject({ isError: false, structuredContent: { data: { state: 'queued' } } });
      await runner.runUntilIdle();
      expect(nodes.find(node => node.id === 'guide')?.title).toBe('批量改名');
      expect(await client.callTool({
        name: 'siftmark_undo_plan', arguments: { planId: identity.planId, requestId: randomUUID() }
      })).toMatchObject({ isError: false, structuredContent: { data: { state: 'undo_queued' } } });
      await runner.runUntilIdle();
      expect(nodes.find(node => node.id === 'guide')?.title).toBe('TypeScript 指南');
      await application.revoke(credentials.clientId);
      expect(await client.callTool({ name: 'siftmark_status', arguments: {} }))
        .toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'unauthorized' } } });
    } finally {
      await client.close();
      await server.close();
      await application.configure({ enabled: false, profileName: '集成测试浏览器' });
      await bridge.refresh();
      vectorStore.close();
      database.close();
      await Dexie.delete(databaseName);
    }
  });

  beforeAll(async () => {
    expect(existsSync(source), 'NativeHost.cs must exist before compiling').toBe(true);
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'siftmark-native-mcp-'));
    executable = join(temporaryDirectory, 'NativeHost.exe');
    const compiled = spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; ' +
      'if ($PSVersionTable.PSVersion.Major -ne 5) { throw "Windows PowerShell 5.1 required" }; ' +
      'Add-Type -Path $env:SIFTMARK_HOST_SOURCE -ReferencedAssemblies System.Web.Extensions ' +
      '-OutputAssembly $env:SIFTMARK_HOST_EXE -OutputType ConsoleApplication'
    ], {
      env: { ...process.env, SIFTMARK_HOST_SOURCE: source, SIFTMARK_HOST_EXE: executable },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 1024 * 1024
    });
    expect(compiled.error).toBeUndefined();
    expect(compiled.status, compiled.stderr || compiled.stdout).toBe(0);
  }, 25000);

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const host of hosts.splice(0)) {
      host.child.stdin.end();
      const stopped = await Promise.race([host.exited.then(() => true), delay(1500).then(() => false)]);
      if (!stopped) {
        host.child.kill();
        await host.exited;
      }
    }
  });

  afterAll(async () => {
    // 只清理由本文件 mkdtemp 返回的目录，不按前缀枚举或删除其他测试目录。
    if (temporaryDirectory) {
      const target = resolve(temporaryDirectory);
      expect(dirname(target)).toBe(resolve(tmpdir()));
      expect(basename(target)).toMatch(/^siftmark-native-mcp-[a-zA-Z0-9]+$/);
      await rm(target, { recursive: true, force: true });
    }
  });

  it('handshakes and relays a UTF-8 call/result through native frames and a real pipe', async () => {
    const host = new NativeHost();
    const hello = frame({ kind: 'hello', version: 1, instanceId: host.instanceId });
    host.child.stdin.write(hello.subarray(0, 2));
    await delay(20);
    host.child.stdin.write(hello.subarray(2));
    expect(await host.next()).toEqual({ kind: 'ready', version: 1, instanceId: host.instanceId });
    const invocation = await call(host);
    expect(await host.next()).toEqual({ kind: 'call', ...invocation.message });
    const result = { ok: true, data: { title: '中文书签', count: 1 } };
    const responseFrame = frame({ kind: 'result', id: invocation.message.id, result });
    host.child.stdin.write(responseFrame.subarray(0, 7));
    host.child.stdin.write(responseFrame.subarray(7));
    expect(await invocation.response).toEqual(result);
    expect(host.stderr).toBe('');
  });

  it('correlates concurrent replies out of order and handles only one request per pipe', async () => {
    const host = new NativeHost();
    await host.ready();
    const first = await call(host);
    const firstCall = await host.next();
    const second = await call(host);
    const secondCall = await host.next();
    expect(firstCall.id).toBe(first.message.id);
    expect(secondCall.id).toBe(second.message.id);
    first.socket.write(`${JSON.stringify(request(host))}\n`);
    const failure = { ok: false, error: { code: 'not_found', message: '没有此书签' } };
    const success = { ok: true, data: { source: 'first' } };
    host.child.stdin.write(Buffer.concat([
      frame({ kind: 'result', id: second.message.id, result: failure }),
      frame({ kind: 'result', id: first.message.id, result: success })
    ]));
    expect(await second.response).toEqual(failure);
    expect(await first.response).toEqual(success);
    expect(host.messages).toEqual([]);
  });

  it('rejects a duplicate in-flight ID without losing the original caller', async () => {
    const host = new NativeHost();
    await host.ready();
    const first = await call(host);
    await host.next();
    const duplicate = await call(host, first.message);
    expect(await duplicate.response).toMatchObject({ ok: false, error: { code: 'duplicate_request' } });
    expect(host.messages).toEqual([]);
    const result = { ok: true, data: { original: true } };
    host.send({ kind: 'result', id: first.message.id, result });
    expect(await first.response).toEqual(result);
  });

  it('exits on native EOF and closes listeners and active pipe clients', async () => {
    const host = new NativeHost();
    await host.ready();
    const socket = await connect(host.instanceId);
    const closed = once(socket, 'close');
    socket.write(`${JSON.stringify(request(host))}\n`);
    await host.next();
    host.child.stdin.end();
    expect(await Promise.race([host.exited, delay(2500).then(() => 'still running')])).toBe(0);
    await closed;
    await expect(connect(host.instanceId)).rejects.toThrow();
    expect(host.messages).toEqual([]);
    expect(host.stderr).toBe('');
  });

  it.each([2, '1', null])('rejects handshake version %j before creating a pipe', async (version) => {
    const host = new NativeHost();
    host.send({ kind: 'hello', version, instanceId: host.instanceId });
    expect(await host.next()).toEqual({ kind: 'error', code: 'version_mismatch' });
    expect(await Promise.race([host.exited, delay(2500).then(() => 'still running')])).not.toBe('still running');
    await expect(connect(host.instanceId)).rejects.toThrow();
    expect(host.messages).toEqual([]);
  });

  it.each(['not-a-uuid', '../escape'])('rejects invalid handshake instanceId %s', async (instanceId) => {
    const host = new NativeHost(instanceId);
    host.send({ kind: 'hello', version: 1, instanceId });
    expect(await host.next()).toEqual({ kind: 'error', code: 'invalid_request' });
    expect(await Promise.race([host.exited, delay(2500).then(() => 'still running')])).not.toBe('still running');
    await expect(connect(instanceId)).rejects.toThrow();
  });

  it.each([
    'id', 'version', 'versionType', 'credentials', 'instanceId', 'clientId', 'token',
    'request', 'tool', 'input'
  ])('validates %s without forwarding or exposing credentials', async (field) => {
    const host = new NativeHost();
    await host.ready();
    const message = request(host);
    const credentials = message.credentials as Json;
    const invocation = message.request as Json;
    if (field === 'id') message.id = 'bad-id';
    if (field === 'version') message.version = 2;
    if (field === 'versionType') message.version = '1';
    if (field === 'credentials') message.credentials = null;
    if (field === 'instanceId') credentials.instanceId = randomUUID();
    if (field === 'clientId') credentials.clientId = 'not-a-uuid';
    if (field === 'token') credentials.token = '';
    if (field === 'request') message.request = null;
    if (field === 'tool') invocation.tool = '';
    if (field === 'input') invocation.input = [];
    const socket = await connect(host.instanceId);
    const response = reply(socket, 750);
    socket.write(`${JSON.stringify(message)}\n`);
    const result = await response;
    expect(result).toMatchObject({
      ok: false,
      error: { code: field.startsWith('version') ? 'version_mismatch' : 'invalid_request' }
    });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain(host.instanceId);
    expect(host.messages).toEqual([]);
  });

  it('ignores uncorrelated replies and returns a safe error for a malformed correlated result', async () => {
    const host = new NativeHost();
    await host.ready();
    const invocation = await call(host);
    await host.next();
    host.send({ kind: 'result', result: { ok: true, data: {} } });
    host.send({ kind: 'result', id: randomUUID(), result: { ok: true, data: {} } });
    host.send({ kind: 'result', id: invocation.message.id, result: { ok: false, error: null } });
    expect(await invocation.response).toMatchObject({ ok: false, error: { code: 'invalid_result' } });
    const next = await call(host);
    await host.next();
    host.send({ kind: 'result', id: next.message.id, result: { ok: true, data: {} } });
    expect(await next.response).toEqual({ ok: true, data: {} });
  });

  it('accepts exactly 64 KiB of request JSON and rejects oversized UTF-8 before forwarding', async () => {
    const host = new NativeHost();
    await host.ready();
    const message = request(host, { request: { tool: 'search', input: { value: '' } } });
    const input = (message.request as Json).input as Json;
    input.value = 'x'.repeat(65536 - Buffer.byteLength(JSON.stringify(message)));
    expect(Buffer.byteLength(JSON.stringify(message))).toBe(65536);
    const accepted = await call(host, message);
    expect(await host.next()).toEqual({ kind: 'call', ...message });
    host.send({ kind: 'result', id: message.id, result: { ok: true, data: {} } });
    expect(await accepted.response).toEqual({ ok: true, data: {} });

    const socket = await connect(host.instanceId);
    const response = reply(socket, 1000);
    // 字符数不足 64 KiB，实际 UTF-8 字节超过上限；不发送换行也必须及时拒绝。
    socket.write(JSON.stringify(request(host, {
      request: { tool: 'search', input: { value: '中'.repeat(22000) } }
    })));
    expect(await response).toMatchObject({ ok: false, error: { code: 'request_too_large' } });
    expect(host.messages).toEqual([]);
  });

  it('bounds result JSON to 1 MiB of UTF-8 and keeps serving after an oversized result', async () => {
    const host = new NativeHost();
    await host.ready();
    const accepted = await call(host);
    await host.next();
    const result = { ok: true, data: { value: '' } };
    result.data.value = 'x'.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(result)));
    host.send({ kind: 'result', id: accepted.message.id, result });
    expect(await accepted.response).toEqual(result);

    const oversized = await call(host);
    await host.next();
    host.send({
      kind: 'result', id: oversized.message.id,
      result: { ok: true, data: { value: '中'.repeat(350000) } }
    });
    expect(await oversized.response).toMatchObject({ ok: false, error: { code: 'response_too_large' } });
    const recovered = await call(host);
    await host.next();
    host.send({ kind: 'result', id: recovered.message.id, result: { ok: true, data: {} } });
    expect(await recovered.response).toEqual({ ok: true, data: {} });
  });

  it.each([
    Buffer.from('{ "credentials": { "token": "secret-parser-marker" }, invalid }\n'),
    Buffer.from([0x7b, 0x22, 0xc3, 0x28, 0x22, 0x7d, 0x0a])
  ])('rejects malformed JSON or UTF-8 without returning parser input', async (payload) => {
    const host = new NativeHost();
    await host.ready();
    const socket = await connect(host.instanceId);
    const response = reply(socket);
    socket.write(payload);
    const result = await response;
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(JSON.stringify(result)).not.toContain('secret-parser-marker');
    expect(host.messages).toEqual([]);
  });

  it('times out calls and unfinished pipe lines after 15 seconds, then releases the ID', async () => {
    const host = new NativeHost();
    await host.ready();
    const message = request(host);
    const socket = await connect(host.instanceId);
    const pending = reply(socket, 19000);
    const started = Date.now();
    socket.write(`${JSON.stringify(message)}\n`);
    await host.next();
    const slow = await connect(host.instanceId);
    const unfinished = reply(slow, 19000);
    slow.write('{"id":');
    const responses = await Promise.all([pending, unfinished]);
    for (const response of responses)
      expect(response).toMatchObject({ ok: false, error: { code: 'timeout' } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(14500);
    expect(Date.now() - started).toBeLessThan(18500);
    host.send({ kind: 'result', id: message.id, result: { ok: true, data: { late: true } } });
    const retried = await call(host, message);
    expect((await host.next()).id).toBe(message.id);
    host.send({ kind: 'result', id: message.id, result: { ok: true, data: { retry: true } } });
    expect(await retried.response).toEqual({ ok: true, data: { retry: true } });
  }, 23000);

  it('protects the pipe ACL, grants only the current user and explicitly denies NetworkSid', async () => {
    const host = new NativeHost();
    await host.ready();
    const inspected = spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; ' +
      '$pipe = [System.IO.Pipes.NamedPipeClientStream]::new(".", $env:SIFTMARK_PIPE_NAME, ' +
      '[System.IO.Pipes.PipeDirection]::InOut); ' +
      'try { $pipe.Connect(1000); $acl = $pipe.GetAccessControl(); ' +
      '$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ' +
      'ForEach-Object { @{ sid = $_.IdentityReference.Value; type = $_.AccessControlType.ToString(); ' +
      'rights = [int]$_.PipeAccessRights; inherited = $_.IsInherited } }); ' +
      '@{ protected = $acl.AreAccessRulesProtected; user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; ' +
      'rules = $rules } | ConvertTo-Json -Compress -Depth 5 ' +
      '} finally { $pipe.Dispose() }'
    ], {
      env: { ...process.env, SIFTMARK_PIPE_NAME: `siftmark-bridge-${host.instanceId}` },
      encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 65536
    });
    expect(inspected.error).toBeUndefined();
    expect(inspected.status, inspected.stderr).toBe(0);
    const acl = JSON.parse(inspected.stdout) as {
      protected: boolean; user: string;
      rules: { sid: string; type: string; rights: number; inherited: boolean }[];
    };
    expect(acl.protected).toBe(true);
    expect(acl.rules).toHaveLength(2);
    expect(acl.rules).toEqual(expect.arrayContaining([
      { sid: acl.user, type: 'Allow', rights: 2032031, inherited: false },
      { sid: 'S-1-5-2', type: 'Deny', rights: 2032031, inherited: false }
    ]));
  });

  it('fails closed when another host already owns the same pipe name', async () => {
    const original = new NativeHost();
    await original.ready();
    const contender = new NativeHost(original.instanceId);
    contender.send({ kind: 'hello', version: 1, instanceId: original.instanceId });
    expect(await contender.next()).toEqual({ kind: 'error', code: 'pipe_unavailable' });
    expect(await Promise.race([contender.exited, delay(2500).then(() => 'still running')])).toBe(1);
    const invocation = await call(original);
    expect((await original.next()).id).toBe(invocation.message.id);
    original.send({ kind: 'result', id: invocation.message.id, result: { ok: true, data: {} } });
    expect(await invocation.response).toEqual({ ok: true, data: {} });
  });

  it('never connects to a foreign server squatting on its intended pipe name', async () => {
    const host = new NativeHost();
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      sockets.push(socket);
      socket.destroy();
    });
    server.listen(pipePath(host.instanceId));
    await once(server, 'listening');
    try {
      host.send({ kind: 'hello', version: 1, instanceId: host.instanceId });
      expect(await host.next()).toEqual({ kind: 'error', code: 'pipe_unavailable' });
      expect(await Promise.race([host.exited, delay(2500).then(() => 'still running')])).toBe(1);
      expect(connections).toBe(0);
    } finally {
      await new Promise<void>((resolveClose, reject) => {
        server.close((error) => error ? reject(error) : resolveClose());
      });
    }
  });

  it('bounds active requests and resumes queued clients instead of shutting down at capacity', async () => {
    const host = new NativeHost();
    await host.ready();
    const active: Awaited<ReturnType<typeof call>>[] = [];
    for (let index = 0; index < 15; index++) {
      const invocation = await call(host);
      active.push(invocation);
      expect((await host.next()).id).toBe(invocation.message.id);
    }
    const queued = await call(host);
    const first = active.shift()!;
    host.send({ kind: 'result', id: first.message.id, result: { ok: true, data: {} } });
    expect(await first.response).toEqual({ ok: true, data: {} });
    expect((await host.next()).id).toBe(queued.message.id);
    active.push(queued);
    for (const invocation of active)
      host.send({ kind: 'result', id: invocation.message.id, result: { ok: true, data: {} } });
    expect(await Promise.all(active.map((invocation) => invocation.response)))
      .toEqual(active.map(() => ({ ok: true, data: {} })));
  });

  it('returns a bounded safe error when JSON escaping expands a result past the output limit', async () => {
    const host = new NativeHost();
    await host.ready();
    const invocation = await call(host);
    await host.next();
    host.send({
      kind: 'result', id: invocation.message.id,
      result: { ok: true, data: { value: '<'.repeat(200000) } }
    });
    expect(await invocation.response).toMatchObject({ ok: false, error: { code: 'response_too_large' } });
  });

  it.each([
    Buffer.alloc(0),
    Buffer.from([0x02, 0x00]),
    Buffer.from([0x08, 0x00, 0x00, 0x00, 0x7b]),
    Buffer.from([0xff, 0xff, 0xff, 0xff])
  ])('exits safely on EOF or invalid native framing before the handshake', async (payload) => {
    const host = new NativeHost();
    host.child.stdin.end(payload);
    expect(await Promise.race([host.exited, delay(2500).then(() => 'still running')]))
      .not.toBe('still running');
    expect(host.messages).toEqual([]);
    expect(host.stderr).toBe('');
    await expect(connect(host.instanceId)).rejects.toThrow();
  });

  it('keeps different instance pipes isolated', async () => {
    const first = new NativeHost();
    const second = new NativeHost();
    await Promise.all([first.ready(), second.ready()]);
    const left = await call(first);
    const right = await call(second);
    expect((await first.next()).id).toBe(left.message.id);
    expect((await second.next()).id).toBe(right.message.id);
    first.send({ kind: 'result', id: left.message.id, result: { ok: true, data: { side: 'left' } } });
    second.send({ kind: 'result', id: right.message.id, result: { ok: true, data: { side: 'right' } } });
    expect(await left.response).toEqual({ ok: true, data: { side: 'left' } });
    expect(await right.response).toEqual({ ok: true, data: { side: 'right' } });
  });
});
