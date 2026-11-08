// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { invokeNative } from '../../../scripts/mcp/pipe-client';
import type { ExternalCredentials, ExternalResult } from '../../../src/external/contracts';
import { externalRequestSchema } from '../../../src/external/contracts';
import type { z } from 'zod';

const credentials: ExternalCredentials = {
  instanceId: randomUUID(),
  clientId: randomUUID(),
  token: 'test-only-native-token-that-must-stay-private'
};
const request = { tool: 'siftmark_status', input: {} } as const;
const cleanups: Array<() => Promise<void>> = [];
const unavailable = { ok: false, error: { code: 'unavailable', message: expect.any(String) } };
const outcomeUnknown = {
  ok: false, error: { code: 'outcome_unknown', message: expect.any(String) }
};
const writeRequest = {
  tool: 'siftmark_save_bookmark',
  input: {
    requestId: '00000000-0000-4000-8000-000000000003',
    parentId: 'folder-1',
    title: '收藏',
    url: 'https://example.com'
  }
} as const;
const planId = '00000000-0000-4000-8000-000000000005';
const planDraft = {
  requestId: writeRequest.input.requestId,
  title: '批量分类',
  items: [{
    id: 'folder', tool: 'siftmark_create_folder' as const, input: { parentId: 'folder-1', title: '分类' }
  }]
};
const planMutations = [
  { tool: 'siftmark_propose_plan', input: planDraft },
  { tool: 'siftmark_update_plan', input: { ...planDraft, planId, expectedVersion: 1 } },
  {
    tool: 'siftmark_execute_plan',
    input: { requestId: writeRequest.input.requestId, planId, version: 1, contentHash: 'a'.repeat(64) }
  },
  { tool: 'siftmark_cancel_plan', input: { requestId: writeRequest.input.requestId, planId } },
  { tool: 'siftmark_undo_plan', input: { requestId: writeRequest.input.requestId, planId } }
] satisfies Array<z.infer<typeof externalRequestSchema>>;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(
  onConnection: (socket: Socket) => void,
  endpoint = `\\\\.\\pipe\\siftmark-test-${randomUUID()}`
) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return endpoint;
}

describe('Node 命名管道客户端', () => {
  it('默认连接固定实例路径，每次建立独立连接并发送一行带唯一 UUID 的 v1 信封', async () => {
    const frames: Array<Record<string, unknown>> = [];
    let connections = 0;
    let closed = 0;
    const result: ExternalResult = { ok: true, data: { profileName: '测试资料库' } };
    await listen(socket => {
      connections++;
      socket.on('close', () => closed++);
      let line = '';
      socket.on('data', chunk => {
        line += chunk.toString();
        if (!line.includes('\n')) return;
        expect(line.split('\n')).toHaveLength(2);
        frames.push(JSON.parse(line));
        socket.write(`${JSON.stringify(result)}\n`);
      });
    }, `\\\\.\\pipe\\siftmark-bridge-${credentials.instanceId}`);
    expect(await invokeNative(credentials, request)).toEqual(result);
    expect(await invokeNative(credentials, request)).toEqual(result);
    await expect.poll(() => closed).toBe(2);
    expect(connections).toBe(2);
    for (const frame of frames) {
      expect(frame).toEqual({ id: expect.any(String), version: 1, credentials, request });
      expect(frame.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(frames).toHaveLength(2);
    expect(frames[0]?.id).not.toBe(frames[1]?.id);
  });

  it('收到换行才交付结果，跨数据块保留 UTF-8 字节', async () => {
    let peer: Socket | undefined;
    let received: () => void = () => {};
    const written = new Promise<void>(resolve => { received = resolve; });
    const result: ExternalResult = { ok: true, data: { title: '中文资料' } };
    const bytes = Buffer.from(JSON.stringify(result));
    const endpoint = await listen(socket => {
      peer = socket;
      socket.once('data', () => {
        const split = bytes.indexOf(Buffer.from('中')) + 1;
        socket.write(bytes.subarray(0, split));
        socket.write(bytes.subarray(split), received);
      });
    });
    let settled = false;
    const pending = invokeNative(credentials, request, { endpoint }).then(result => {
      settled = true;
      return result;
    });
    await written;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    peer!.write('\n');
    expect(await pending).toEqual(result);
  });

  it.each(['连接失败', '对端中途断线', '无效 JSON', '无效结果'])('%s 统一返回不含连接详情的 unavailable', async failure => {
    const endpoint = failure === '连接失败'
      ? `\\\\.\\pipe\\missing-${randomUUID()}`
      : await listen(socket => {
        socket.once('data', () => {
          if (failure === '对端中途断线') socket.end('{"ok":');
          else if (failure === '无效 JSON') socket.end(`${credentials.token}\n`);
          else socket.end(`${JSON.stringify({ ok: false, error: { code: 'private', message: credentials.token } })}\n`);
        });
      });
    const result = await invokeNative(credentials, request, { endpoint });
    expect(result).toEqual(unavailable);
    expect(JSON.stringify(result)).not.toContain(credentials.token);
    expect(JSON.stringify(result)).not.toContain(endpoint);
  }, 1000);

  it('对端不回复时按调用期限返回 unavailable，并关闭连接', async () => {
    let closed = false;
    const endpoint = await listen(socket => {
      socket.on('data', () => {});
      socket.on('close', () => { closed = true; });
    });
    const started = Date.now();
    const result = await invokeNative(credentials, request, { endpoint, timeoutMs: 30 });
    expect(result).toEqual(unavailable);
    expect(Date.now() - started).toBeLessThan(500);
    await expect.poll(() => closed).toBe(true);
  }, 1000);

  it.each(['连接前', '发送后'])('%s 中止会停止 socket，且不会声称撤销已发送请求', async timing => {
    let connections = 0;
    let frames = 0;
    let closed = false;
    const controller = new AbortController();
    const endpoint = await listen(socket => {
      connections++;
      socket.on('data', () => { frames++; });
      socket.on('close', () => { closed = true; });
    });
    if (timing === '连接前') controller.abort();
    const pending = invokeNative(credentials, request, { endpoint, signal: controller.signal });
    if (timing === '发送后') {
      await expect.poll(() => frames).toBe(1);
      controller.abort();
    }
    expect(await pending).toEqual(unavailable);
    if (timing === '连接前') {
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(connections).toBe(0);
    } else {
      await expect.poll(() => closed).toBe(true);
      expect(frames).toBe(1);
    }
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  }, 1000);

  it.each(['恰好上限', '多字节超过上限', '无换行超过上限'])('回复 1 MiB 边界：%s', async mode => {
    const limit = 1024 * 1024;
    const overhead = Buffer.byteLength(`${JSON.stringify({ ok: true, data: { text: '' } })}\n`);
    const result: ExternalResult = {
      ok: true,
      data: { text: mode === '恰好上限' ? 'x'.repeat(limit - overhead) : '中'.repeat(Math.ceil(limit / 3)) }
    };
    const frame = JSON.stringify(result) + (mode === '无换行超过上限' ? '' : '\n');
    let closed = false;
    const endpoint = await listen(socket => {
      socket.once('data', () => socket.write(frame));
      socket.on('close', () => { closed = true; });
    });
    const actual = await invokeNative(credentials, request, { endpoint });
    expect(actual.ok).toBe(mode === '恰好上限');
    expect(actual).toEqual(
      mode === '恰好上限' ? result : unavailable
    );
    await expect.poll(() => closed).toBe(true);
  }, 1000);

  it.each(['实例路径注入', '凭据多余字段', '未知工具', '输入多余字段', '请求超过 64 KiB'])(
    '%s 在建立连接前拒绝',
    async invalid => {
      let connections = 0;
      const endpoint = await listen(socket => {
        connections++;
        socket.once('data', () => socket.end('{"ok":true,"data":{}}\n'));
      });
      const inputCredentials = invalid === '实例路径注入'
        ? { ...credentials, instanceId: '../private' }
        : invalid === '凭据多余字段' ? { ...credentials, extra: true } : credentials;
      const inputRequest = invalid === '未知工具'
        ? { tool: 'siftmark_delete_bookmark', input: {} }
        : invalid === '输入多余字段' ? { ...request, input: { token: credentials.token } }
          : invalid === '请求超过 64 KiB' ? { tool: 'siftmark_search', input: { text: '中'.repeat(23000) } } : request;
      const result = await invokeNative(inputCredentials, inputRequest as z.infer<typeof externalRequestSchema>, { endpoint });
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(connections).toBe(0);
      expect(JSON.stringify(result)).not.toContain(credentials.token);
    }
  );

  it('业务错误原样交付，完成后清除 signal 监听并忽略后续行', async () => {
    const controller = new AbortController();
    const result: ExternalResult = {
      ok: false, error: { code: 'unauthorized', message: '客户端授权已撤销' }
    };
    const endpoint = await listen(socket => {
      socket.once('data', () => socket.write(`${JSON.stringify(result)}\n${credentials.token}\n`));
    });
    expect(await invokeNative(credentials, request, { endpoint, signal: controller.signal })).toEqual(result);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    controller.abort();
  });

  it.each(['forbidden', 'conflict', 'outcome_unknown'] as const)('透传浏览器的 %s 错误', async code => {
    const response: ExternalResult = { ok: false, error: { code, message: '浏览器返回的业务错误' } };
    const endpoint = await listen(socket => {
      socket.once('data', () => socket.end(`${JSON.stringify(response)}\n`));
    });
    await expect(invokeNative(credentials, writeRequest, { endpoint })).resolves.toEqual(response);
  });

  it.each(['超时', '断线', '非 JSON', '错误结果结构', '超大帧'])(
    '写请求发出后%s返回 outcome_unknown 且不自动重试',
    async scenario => {
      let connections = 0;
      const frames: unknown[] = [];
      let closed = false;
      const endpoint = await listen(socket => {
        connections++;
        socket.on('close', () => { closed = true; });
        socket.on('data', chunk => {
          frames.push(JSON.parse(chunk.toString()));
          if (scenario === '断线') socket.end();
          if (scenario === '非 JSON') socket.end(`${credentials.token}\n`);
          if (scenario === '错误结果结构') socket.end('{"ok":true}\n');
          if (scenario === '超大帧') socket.write('x'.repeat(1_048_577));
        });
      });
      const result = await invokeNative(credentials, writeRequest, { endpoint, timeoutMs: 100 });
      expect(result).toEqual(outcomeUnknown);
      await expect.poll(() => closed).toBe(true);
      expect(connections).toBe(1);
      expect(frames).toEqual([{
        id: expect.any(String), version: 1, credentials, request: writeRequest
      }]);
      expect(JSON.stringify(result)).not.toContain(credentials.token);
      expect(JSON.stringify(result)).not.toContain(endpoint);
    }
  );

  it('写请求发出后取消返回 outcome_unknown 且不自动重试', async () => {
    const controller = new AbortController();
    let connections = 0;
    let frames = 0;
    let closed = false;
    const endpoint = await listen(socket => {
      connections++;
      socket.on('close', () => { closed = true; });
      socket.on('data', () => {
        frames++;
        controller.abort();
      });
    });
    const result = await invokeNative(credentials, writeRequest, { endpoint, signal: controller.signal });
    expect(result).toEqual(outcomeUnknown);
    await expect.poll(() => closed).toBe(true);
    expect(connections).toBe(1);
    expect(frames).toBe(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it.each(planMutations.flatMap(planRequest =>
    ['超时', '断线', '取消', '非 JSON', '错误结果结构', '超大帧'].map(failure => ({ planRequest, failure }))
  ))('$planRequest.tool 发出后$failure需确认方案登记结果，不重试或声称已修改收藏', async ({ planRequest, failure }) => {
    const controller = new AbortController();
    let connections = 0;
    let closed = false;
    const frames: unknown[] = [];
    const endpoint = await listen(socket => {
      connections++;
      socket.on('close', () => { closed = true; });
      let frame = '';
      socket.on('data', chunk => {
        frame += chunk.toString();
        if (!frame.includes('\n')) return;
        frames.push(JSON.parse(frame));
        if (failure === '断线') socket.end();
        if (failure === '取消') controller.abort();
        if (failure === '非 JSON') socket.end(`${credentials.token}\n`);
        if (failure === '错误结果结构') socket.end('{"ok":true}\n');
        if (failure === '超大帧') socket.write('x'.repeat(1_048_577));
      });
    });
    const result = await invokeNative(credentials, planRequest, {
      endpoint, signal: controller.signal, timeoutMs: 100
    });
    expect(result).toEqual(outcomeUnknown);
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('siftmark_get_plan');
    expect(serialized).toContain('登记');
    expect(serialized).toContain('不代表已修改收藏');
    expect(serialized).not.toContain(credentials.token);
    expect(serialized).not.toContain(endpoint);
    await expect.poll(() => closed).toBe(true);
    expect(connections).toBe(1);
    expect(frames).toEqual([{ id: expect.any(String), version: 1, credentials, request: planRequest }]);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it.each(['超时', '断线', '取消'])('get_plan 发出后%s仍返回 unavailable', async failure => {
    const controller = new AbortController();
    let closed = false;
    const frames: unknown[] = [];
    const endpoint = await listen(socket => {
      socket.on('close', () => { closed = true; });
      socket.once('data', chunk => {
        frames.push(JSON.parse(chunk.toString()));
        if (failure === '断线') socket.end();
        if (failure === '取消') controller.abort();
      });
    });
    const planRequest = { tool: 'siftmark_get_plan', input: { planId } } as const;
    expect(await invokeNative(credentials, planRequest, {
      endpoint, signal: controller.signal, timeoutMs: 100
    })).toEqual(unavailable);
    await expect.poll(() => closed).toBe(true);
    expect(frames).toEqual([{ id: expect.any(String), version: 1, credentials, request: planRequest }]);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it.each([writeRequest, ...planMutations].flatMap(pendingRequest =>
    ['预先取消', '连接失败'].map(timing => ({ pendingRequest, timing }))
  ))('$pendingRequest.tool $timing且尚未发出时返回 invalid_request', async ({ pendingRequest, timing }) => {
    const controller = new AbortController();
    let connections = 0;
    const endpoint = timing === '连接失败'
      ? `\\\\.\\pipe\\missing-${randomUUID()}`
      : await listen(socket => {
        connections++;
        socket.end();
      });
    if (timing === '预先取消') controller.abort();
    const result = await invokeNative(credentials, pendingRequest, { endpoint, signal: controller.signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(connections).toBe(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain(endpoint);
  });

  it.each([
    {
      tool: 'siftmark_create_folder',
      input: { requestId: writeRequest.input.requestId, parentId: 'folder-1', title: '目录' }
    },
    {
      tool: 'siftmark_move_bookmark',
      input: {
        requestId: writeRequest.input.requestId, id: 'bookmark-1', parentId: 'folder-2',
        expected: { parentId: 'folder-1', index: 0, title: '收藏', url: 'https://example.com' }
      }
    },
    {
      tool: 'siftmark_rename_bookmark',
      input: {
        requestId: writeRequest.input.requestId, id: 'bookmark-1', title: '新标题',
        expected: { parentId: 'folder-1', index: 0, title: '收藏', url: 'https://example.com' }
      }
    },
    {
      tool: 'siftmark_set_tags',
      input: {
        requestId: writeRequest.input.requestId, id: 'bookmark-1', tags: ['标签'], expectedTags: [],
        expected: { parentId: 'folder-1', index: 0, title: '收藏', url: 'https://example.com' }
      }
    },
    {
      tool: 'siftmark_undo_operation',
      input: {
        requestId: writeRequest.input.requestId, operationId: '00000000-0000-4000-8000-000000000004'
      }
    }
  ] satisfies Array<z.infer<typeof externalRequestSchema>>)('$tool 发出后断线同样返回 outcome_unknown', async write => {
    let frames = 0;
    const endpoint = await listen(socket => socket.once('data', () => {
      frames++;
      socket.end();
    }));
    expect(await invokeNative(credentials, write, { endpoint })).toEqual(outcomeUnknown);
    expect(frames).toBe(1);
  });

  it('get_request 查询断线保持 unavailable', async () => {
    const endpoint = await listen(socket => socket.once('data', () => socket.end()));
    expect(await invokeNative(credentials, {
      tool: 'siftmark_get_request', input: { requestId: writeRequest.input.requestId }
    }, { endpoint })).toEqual(unavailable);
  });

  it('无效写参数或凭据保持 invalid_request，且不建立连接', async () => {
    let connections = 0;
    const endpoint = await listen(socket => {
      connections++;
      socket.end();
    });
    const invalid = { ok: false, error: { code: 'invalid_request', message: expect.any(String) } };
    expect(await invokeNative({ ...credentials, token: 'short' }, writeRequest, { endpoint })).toEqual(invalid);
    expect(await invokeNative(credentials, {
      ...writeRequest, input: { ...writeRequest.input, requestId: 'not-a-uuid' }
    }, { endpoint })).toEqual(invalid);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(connections).toBe(0);
  });
});
