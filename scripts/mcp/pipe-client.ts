import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { z } from 'zod';
import {
  type ExternalCredentials,
  type ExternalResult,
  externalCredentialsSchema,
  externalPlanRequestSchema,
  externalRequestSchema,
  externalWriteRequestSchema,
  externalError
} from '../../src/external/contracts';

const externalResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.record(z.unknown()) }).strict(),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.enum([
        'unauthorized', 'invalid_request', 'not_found', 'invalid_cursor', 'unavailable',
        'version_mismatch', 'forbidden', 'conflict', 'outcome_unknown'
      ]),
      message: z.string()
    }).strict()
  }).strict()
]);

export interface NativeInvokeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 仅测试显式注入；生产入口始终使用固定实例管道。 */
  endpoint?: string;
}

export function invokeNative(
  credentials: ExternalCredentials,
  request: z.infer<typeof externalRequestSchema>,
  options: NativeInvokeOptions = {}
): Promise<ExternalResult> {
  const parsedCredentials = externalCredentialsSchema.safeParse(credentials);
  const parsedRequest = externalRequestSchema.safeParse(request);
  if (!parsedCredentials.success || !parsedRequest.success) {
    return Promise.resolve(externalError('invalid_request', '外部请求无效'));
  }
  // 草案和取消也会改变方案状态，只有 get_plan 可按只读故障处理。
  const isPlanMutation = parsedRequest.data.tool !== 'siftmark_get_plan'
    && externalPlanRequestSchema.safeParse(parsedRequest.data).success;
  const isWrite = isPlanMutation || externalWriteRequestSchema.safeParse(parsedRequest.data).success;
  if (options.signal?.aborted) {
    return Promise.resolve(isWrite
      ? externalError('invalid_request', '写入请求尚未发出')
      : externalError('unavailable', '本机连接暂不可用'));
  }
  const frame = Buffer.from(`${JSON.stringify({
    id: randomUUID(), version: 1, credentials: parsedCredentials.data, request: parsedRequest.data
  })}\n`, 'utf8');
  if (frame.length > 64 * 1024) return Promise.resolve(externalError('invalid_request', '外部请求无效'));
  return new Promise(resolve => {
    const socket = createConnection(options.endpoint ?? `\\\\.\\pipe\\siftmark-bridge-${parsedCredentials.data.instanceId}`);
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let settled = false;
    let sent = false;
    const finish = (result: ExternalResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', fail);
      socket.destroy();
      resolve(result);
    };
    const fail = () => finish(isWrite
      ? sent
        ? externalError('outcome_unknown', isPlanMutation
          ? '方案请求结果不确定，不代表已修改收藏，请使用 siftmark_get_plan 查询确认方案或执行是否登记'
          : '写入结果不确定，请使用 siftmark_get_request 查询确认')
        : externalError('invalid_request', '写入请求尚未发出')
      : externalError('unavailable', '本机连接暂不可用'));
    // 使用整次调用期限，避免持续发送碎片的对端无限延长连接。
    const timer = setTimeout(fail, options.timeoutMs ?? 5000);
    // 中止只停止等待和连接，已写入的请求不能由此撤回。
    options.signal?.addEventListener('abort', fail, { once: true });
    socket.once('error', fail);
    socket.once('end', fail);
    socket.once('close', fail);
    socket.once('connect', () => {
      if (settled) return;
      // 从交给 socket 起就可能执行；取消、断线或超时均不能证明写入未发生。
      sent = true;
      socket.write(frame);
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      const newline = chunk.indexOf(10);
      receivedBytes += newline < 0 ? chunk.length : newline + 1;
      // 上限按 UTF-8 原始字节计数并包含换行，先拒绝再缓存，限制无换行回复的内存。
      if (receivedBytes > 1024 * 1024) {
        fail();
        return;
      }
      if (newline < 0) {
        chunks.push(chunk);
        return;
      }
      // 先拼接原始字节再解码，避免 UTF-8 汉字跨数据块时被替换为乱码。
      chunks.push(chunk.subarray(0, newline));
      try {
        const result = externalResultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        finish(result);
      } catch {
        // 对端输入和底层错误都不可信，不把解析详情或管道路径返回调用方。
        fail();
      }
    });
  });
}
