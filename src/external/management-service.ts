import { z } from 'zod';
import type { ExternalApplicationService } from './application-service';
import type { ExternalNativeBridge, NativeBridgeStatus } from './native-bridge';
import type { ExternalAccessStatus, ExternalCredentials, ExternalResult } from './contracts';
import type { ExternalWriteAudit } from './request-repository';
import type { ExternalPlanRecord } from './plan-service';

const planIdentity = {
  planId: z.string().uuid(),
  version: z.number().int().min(1),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/)
};

const managementSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('get') }).strict(),
  z.object({ action: z.literal('status') }).strict(),
  z.object({
    action: z.literal('configure'), enabled: z.boolean(),
    profileName: z.string().trim().min(1).max(80)
  }).strict(),
  z.object({
    action: z.literal('pair'), name: z.string().trim().min(1).max(80),
    folderIds: z.array(z.string().min(1)).min(1).max(100), includeNotes: z.boolean(),
    // 未显式授予写权限的旧配对请求保持只读。
    allowWrites: z.boolean().default(false),
    allowBatchWrites: z.boolean().default(false)
  }).strict(),
  z.object({
    action: z.literal('set-write-access'), clientId: z.string().uuid(), allowWrites: z.boolean()
  }).strict(),
  z.object({
    action: z.literal('set-batch-access'), clientId: z.string().uuid(), allowBatchWrites: z.boolean()
  }).strict(),
  z.object({ action: z.literal('approve-plan'), ...planIdentity }).strict(),
  z.object({ action: z.literal('reject-plan'), ...planIdentity }).strict(),
  z.object({ action: z.literal('execute-plan'), ...planIdentity }).strict(),
  z.object({ action: z.literal('cancel-plan'), planId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('undo-plan'), planId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('revoke'), clientId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('retry') }).strict()
]);

export type ExternalPlanReview = Pick<ExternalPlanRecord,
  'id' | 'clientId' | 'clientName' | 'title' | 'version' | 'contentHash' |
  'state' | 'createdAt' | 'updatedAt' | 'expiresAt'> & {
  items: (Pick<ExternalPlanRecord['items'][number],
    'id' | 'label' | 'action' | 'state' | 'code' | 'operationId' | 'bookmarkId'> & {
      undoState?: ExternalPlanRecord['items'][number]['state'];
    })[];
  approval?: { version: number; contentHash: string; expiresAt: number };
};

export type ExternalManagementResponse = {
  ok: true;
  status: ExternalAccessStatus;
  connection: NativeBridgeStatus;
  folders: { id: string; path: string }[];
  audit: ExternalWriteAudit[];
  plans: ExternalPlanReview[];
  credentials?: ExternalCredentials;
} | { ok: false; error: string };

export class ExternalManagementService {
  constructor(private readonly dependencies: {
    application: ExternalApplicationService;
    bridge: ExternalNativeBridge;
    extensionId: string;
    optionsUrl: string;
  }) {}

  async handle(
    message: unknown,
    sender: { id?: string; url?: string }
  ): Promise<ExternalManagementResponse> {
    // content script 也带本扩展 ID；必须同时核对设置页 URL，防止网页取得配对凭据。
    if (sender.id !== this.dependencies.extensionId ||
        sender.url?.split(/[?#]/)[0] !== this.dependencies.optionsUrl) {
      return { ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' };
    }
    const parsed = managementSchema.safeParse(message);
    if (!parsed.success) return { ok: false, error: '授权管理参数无效' };
    if (parsed.data.action === 'pair' && parsed.data.allowBatchWrites && !parsed.data.allowWrites) {
      return { ok: false, error: '授权管理参数无效' };
    }
    try {
      const { application, bridge } = this.dependencies;
      const input = parsed.data;
      let credentials: ExternalCredentials | undefined;
      let result: ExternalResult | undefined;
      if (input.action === 'configure') {
        await application.configure({ enabled: input.enabled, profileName: input.profileName });
      } else if (input.action === 'pair') {
        credentials = await application.pair({
          name: input.name, folderIds: input.folderIds, includeNotes: input.includeNotes,
          allowWrites: input.allowWrites, allowBatchWrites: input.allowBatchWrites
        });
      } else if (input.action === 'set-write-access') {
        await application.setClientWrites(input.clientId, input.allowWrites);
      } else if (input.action === 'set-batch-access') {
        await application.setClientBatchWrites(input.clientId, input.allowBatchWrites);
      } else if (input.action === 'approve-plan') {
        result = await application.approveExternalPlan({
          planId: input.planId, version: input.version, contentHash: input.contentHash
        });
      } else if (input.action === 'reject-plan') {
        result = await application.rejectExternalPlan({
          planId: input.planId, version: input.version, contentHash: input.contentHash
        });
      } else if (input.action === 'execute-plan') {
        result = await application.executeExternalPlanAdmin({
          planId: input.planId, version: input.version, contentHash: input.contentHash
        });
      } else if (input.action === 'cancel-plan') {
        result = await application.cancelExternalPlan(input.planId);
      } else if (input.action === 'undo-plan') {
        result = await application.undoExternalPlan(input.planId);
      } else if (input.action === 'revoke') {
        await application.revoke(input.clientId);
      }
      // 失败必须透传为失败；使用固定安全文案，避免将执行层异常或凭据回显到设置页。
      if (result && !result.ok) return { ok: false, error: planErrorMessage(result.error.code) };
      if (input.action !== 'status' && input.action !== 'get') await bridge.refresh();
      return {
        ok: true,
        status: await application.status(),
        connection: bridge.status(),
        folders: await application.folders(),
        // 只返回脱敏摘要，原始请求正文与执行结果保留在应用层。
        audit: await application.recentWrites(),
        plans: (await application.recentPlans()).map(reviewPlan),
        ...(credentials ? { credentials } : {})
      };
    } catch {
      return { ok: false, error: '授权管理未完成，请检查开关、文件夹和本机组件后重试' };
    }
  }
}

function planErrorMessage(code: string): string {
  if (code === 'conflict' || code === 'version_mismatch') return '方案已变化或失效，请刷新后重新审核';
  if (code === 'not_found') return '方案不存在，请刷新列表';
  if (code === 'forbidden' || code === 'unauthorized') return '此操作需要有效的写入授权和方案批准';
  if (code === 'outcome_unknown') return '执行结果未知，请核对实际收藏后再操作';
  return '方案操作未完成，请刷新并检查授权后重试';
}

function reviewPlan(plan: ExternalPlanRecord): ExternalPlanReview {
  // 审核只需要用户提交的动作；工作快照、内部请求 ID 和批准密钥不跨越管理消息边界。
  return {
    id: plan.id, clientId: plan.clientId, clientName: plan.clientName, title: plan.title,
    version: plan.version, contentHash: plan.contentHash, state: plan.state,
    createdAt: plan.createdAt, updatedAt: plan.updatedAt, expiresAt: plan.expiresAt,
    items: plan.items.map(item => ({
      id: item.id, label: item.label, action: item.action, state: item.state,
      code: item.code, operationId: item.operationId, bookmarkId: item.bookmarkId,
      undoState: item.undoState
    })),
    ...(plan.approval ? { approval: {
      version: plan.approval.version, contentHash: plan.approval.contentHash, expiresAt: plan.approval.expiresAt
    } } : {})
  };
}
