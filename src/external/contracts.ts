import { z } from 'zod';
import { knowledgePublicRequest } from '../knowledge/contracts';

export const EXTERNAL_PROTOCOL_VERSION = 1;
export const EXTERNAL_HOST = 'com.siftmark.bridge';
export const EXTERNAL_SETTINGS_KEY = ['siftmark', 'external', 'access', 'v1'].join('.');

export const externalCredentialsSchema = z.object({
  instanceId: z.string().uuid(),
  clientId: z.string().uuid(),
  token: z.string().min(32).max(128)
}).strict();

export type ExternalCredentials = z.infer<typeof externalCredentialsSchema>;

export const externalSearchInput = z.object({
  text: z.string().max(2000),
  folderId: z.string().min(1).max(256).optional(),
  domain: z.string().min(1).max(256).optional(),
  tag: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional()
}).strict();
export const externalBookmarkInput = z.object({ id: z.string().min(1).max(256) }).strict();
export const externalStatusInput = z.object({}).strict();
export const externalRequestStatusInput = z.object({ requestId: z.string().uuid() }).strict();
export const externalSaveInput = z.object({
  requestId: z.string().uuid(),
  parentId: z.string().min(1).max(256),
  title: z.string().trim().min(1).max(500),
  url: z.string().url().max(8192).refine(value => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  }, '仅支持不含认证信息的 HTTP(S) 地址'),
  index: z.number().int().min(0).max(100_000).optional()
}).strict();
export const externalCreateFolderInput = externalSaveInput.omit({ url: true });
export const externalExpectedBookmark = z.object({
  parentId: z.string().min(1).max(256),
  index: z.number().int().min(0),
  title: z.string().max(500),
  url: z.string().max(8192)
}).strict();
export const externalMoveInput = z.object({
  requestId: z.string().uuid(),
  id: z.string().min(1).max(256),
  parentId: z.string().min(1).max(256),
  index: z.number().int().min(0).max(100_000).optional(),
  expected: externalExpectedBookmark
}).strict();
export const externalRenameInput = z.object({
  requestId: z.string().uuid(),
  id: z.string().min(1).max(256),
  title: z.string().trim().min(1).max(500),
  expected: externalExpectedBookmark
}).strict();
const tagList = z.array(z.string().trim().min(1).max(64)).max(30)
  .refine(tags => new Set(tags).size === tags.length, '标签不可重复');
export const externalTagsInput = z.object({
  requestId: z.string().uuid(),
  id: z.string().min(1).max(256),
  tags: tagList,
  expectedTags: tagList,
  expected: externalExpectedBookmark
}).strict();
export const externalUndoInput = z.object({
  requestId: z.string().uuid(),
  operationId: z.string().uuid()
}).strict();
export const externalWriteRequestSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('siftmark_save_bookmark'), input: externalSaveInput }).strict(),
  z.object({ tool: z.literal('siftmark_create_folder'), input: externalCreateFolderInput }).strict(),
  z.object({ tool: z.literal('siftmark_move_bookmark'), input: externalMoveInput }).strict(),
  z.object({ tool: z.literal('siftmark_rename_bookmark'), input: externalRenameInput }).strict(),
  z.object({ tool: z.literal('siftmark_set_tags'), input: externalTagsInput }).strict(),
  z.object({ tool: z.literal('siftmark_undo_operation'), input: externalUndoInput }).strict()
]);
const planItemFields = { id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), reason: z.string().max(300).optional() };
export const externalPlanItemSchema = z.discriminatedUnion('tool', [
  z.object({ ...planItemFields, tool: z.literal('siftmark_save_bookmark'), input: externalSaveInput.omit({ requestId: true }) }).strict(),
  z.object({ ...planItemFields, tool: z.literal('siftmark_create_folder'), input: externalCreateFolderInput.omit({ requestId: true }) }).strict(),
  z.object({ ...planItemFields, tool: z.literal('siftmark_move_bookmark'), input: externalMoveInput.omit({ requestId: true }) }).strict(),
  z.object({ ...planItemFields, tool: z.literal('siftmark_rename_bookmark'), input: externalRenameInput.omit({ requestId: true }) }).strict(),
  z.object({ ...planItemFields, tool: z.literal('siftmark_set_tags'), input: externalTagsInput.omit({ requestId: true }) }).strict()
]);
export const externalPlanDefinition = z.object({
  title: z.string().trim().min(1).max(120),
  items: z.array(externalPlanItemSchema).min(1).max(20)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, '步骤标识不能重复')
});
const planIdentity = { planId: z.string().uuid() };
export const externalPlanVersionInput = z.object({
  ...planIdentity, version: z.number().int().min(1), contentHash: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export const externalPlanRequestSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('siftmark_propose_plan'), input: externalPlanDefinition.extend({ requestId: z.string().uuid() }).strict() }).strict(),
  z.object({ tool: z.literal('siftmark_update_plan'), input: externalPlanDefinition.extend({
    requestId: z.string().uuid(), ...planIdentity, expectedVersion: z.number().int().min(1)
  }).strict() }).strict(),
  z.object({ tool: z.literal('siftmark_get_plan'), input: z.object(planIdentity).strict() }).strict(),
  z.object({ tool: z.literal('siftmark_execute_plan'), input: externalPlanVersionInput.extend({ requestId: z.string().uuid() }).strict() }).strict(),
  z.object({ tool: z.literal('siftmark_cancel_plan'), input: z.object({ ...planIdentity, requestId: z.string().uuid() }).strict() }).strict(),
  z.object({ tool: z.literal('siftmark_undo_plan'), input: z.object({ ...planIdentity, requestId: z.string().uuid() }).strict() }).strict()
]);
export const externalFolderInput = z.object({
  id: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional()
}).strict();
export const externalReadRequestSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('siftmark_get_request'), input: externalRequestStatusInput }).strict(),
  z.object({ tool: z.literal('siftmark_status'), input: externalStatusInput }).strict(),
  z.object({ tool: z.literal('siftmark_search'), input: externalSearchInput }).strict(),
  z.object({ tool: z.literal('siftmark_get_bookmark'), input: externalBookmarkInput }).strict(),
  z.object({ tool: z.literal('siftmark_list_folder'), input: externalFolderInput }).strict()
]);
export const externalRequestSchema = z.discriminatedUnion('tool', [
  ...externalReadRequestSchema.options,
  ...externalWriteRequestSchema.options,
  ...externalPlanRequestSchema.options,
  ...knowledgePublicRequest.options
]);

export interface ExternalClient {
  id: string;
  name: string;
  folderIds: string[];
  includeNotes: boolean;
  createdAt: number;
  allowWrites: boolean;
  allowBatchWrites?: boolean;
}

export interface ExternalAccessStatus {
  enabled: boolean;
  instanceId: string;
  profileName: string;
  clients: ExternalClient[];
}

export type ExternalErrorCode =
  | 'unauthorized'
  | 'invalid_request'
  | 'not_found'
  | 'invalid_cursor'
  | 'unavailable'
  | 'version_mismatch'
  | 'forbidden'
  | 'conflict'
  | 'outcome_unknown';

export type ExternalResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: { code: ExternalErrorCode; message: string } };

export function externalError(code: ExternalErrorCode, message: string): ExternalResult {
  return { ok: false, error: { code, message } };
}
