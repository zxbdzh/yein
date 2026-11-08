import { z } from 'zod';
import type { KnowledgeBackup, KnowledgeService, KnowledgeStatus } from './service';

const bookmarkIds = z.array(z.string().min(1)).min(1).max(200);
const settingsSchema = z.object({
  enabled: z.boolean(),
  folderIds: z.array(z.string().min(1)).max(100).transform(ids => [...new Set(ids)]),
  autoCapture: z.boolean(),
  allowModelContent: z.boolean(),
  allowRerankContent: z.boolean(),
  maxBytes: z.number().int().min(1048576).max(536870912),
  profileId: z.string().max(256)
}).strict().refine(settings => !settings.enabled || settings.folderIds.length > 0);

const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('configure'), settings: settingsSchema }).strict(),
  z.object({ action: z.literal('capture'), bookmarkIds }).strict(),
  z.object({ action: z.literal('capture-scope') }).strict(),
  z.object({ action: z.literal('index'), bookmarkIds: bookmarkIds.optional() }).strict(),
  z.object({ action: z.literal('remove'), bookmarkId: z.string().min(1) }).strict(),
  z.object({ action: z.literal('clear-index') }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
  z.object({ action: z.literal('cancel'), taskId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('pause'), taskId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('resume'), taskId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('export'), bookmarkIds: bookmarkIds.optional() }).strict(),
  z.object({ action: z.literal('restore'), backup: z.unknown() }).strict()
]).refine(input => input.action !== 'restore' || Object.hasOwn(input, 'backup'));

export type KnowledgeManagementResponse =
  | { ok: true; status: KnowledgeStatus; backup?: KnowledgeBackup; restored?: number; skipped?: number }
  | { ok: false; error: string };

interface Sender {
  id?: string;
  url?: string;
}

export class KnowledgeManagementService {
  constructor(private readonly dependencies: {
    service: KnowledgeService;
    extensionId: string;
    optionsUrl: string;
  }) {}

  async handle(input: unknown, sender?: Sender | null): Promise<KnowledgeManagementResponse> {
    if (!this.isOptionsSender(sender)) {
      return { ok: false, error: '仅允许当前扩展设置页管理正文知识库' };
    }
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: '知识库管理参数无效' };
    const command = parsed.data;
    const service = this.dependencies.service;
    try {
      if (command.action === 'status') return { ok: true, status: await service.status() };
      if (command.action === 'configure') {
        return { ok: true, status: await service.configure(command.settings) };
      }
      let backup: KnowledgeBackup | undefined;
      let restored: number | undefined;
      let skipped: number | undefined;
      switch (command.action) {
        case 'capture':
          await service.queueCapture(command.bookmarkIds);
          break;
        case 'capture-scope':
          await service.queueScopeCapture();
          break;
        case 'index':
          await service.queueIndex(command.bookmarkIds);
          break;
        case 'remove':
          await service.remove(command.bookmarkId);
          break;
        case 'clear-index':
          await service.clearIndex();
          break;
        case 'clear':
          await service.clear();
          break;
        case 'cancel':
          await service.cancelTask(command.taskId);
          break;
        case 'pause':
          await service.pauseTask(command.taskId);
          break;
        case 'resume':
          await service.resumeTask(command.taskId);
          break;
        case 'export':
          backup = await service.exportBodies(command.bookmarkIds);
          break;
        case 'restore': {
          const result = await service.restoreBodies(command.backup);
          restored = result.restored;
          skipped = result.skipped;
          break;
        }
      }
      return {
        ok: true, status: await service.status(),
        ...(backup ? { backup } : {}),
        ...(restored === undefined ? {} : { restored, skipped })
      };
    } catch {
      // 管理通道只返回固定提示，供应商异常可能含请求正文、端点凭据或密钥。
      const error = command.action === 'capture-scope'
        ? '目录正文采集失败：每次至多 200 个收藏，超出请缩小范围，并检查知识库设置'
        : '知识库操作失败，请检查设置后重试';
      return { ok: false, error };
    }
  }

  private isOptionsSender(sender: Sender | null | undefined): boolean {
    if (sender?.id !== this.dependencies.extensionId || !sender.url) return false;
    try {
      const expected = new URL(this.dependencies.optionsUrl);
      const actual = new URL(sender.url);
      return expected.protocol === 'chrome-extension:' &&
        expected.host === this.dependencies.extensionId &&
        expected.pathname === '/options.html' &&
        actual.protocol === expected.protocol && actual.host === expected.host &&
        actual.pathname === expected.pathname;
    } catch {
      return false;
    }
  }
}
