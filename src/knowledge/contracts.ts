import { z } from 'zod';
import { KNOWLEDGE_VECTOR_ENCODING } from './vector-codec';

export const knowledgeSearchInput = z.object({
  text: z.string().trim().min(1).max(2000),
  limit: z.number().int().min(1).max(20).default(10),
  folderId: z.string().min(1).max(256).optional()
}).strict();
export const knowledgeChunkInput = z.object({ chunkId: z.string().min(1).max(1024) }).strict();
export const knowledgePublicRequest = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('siftmark_search_knowledge'), input: knowledgeSearchInput }).strict(),
  z.object({ tool: z.literal('siftmark_get_knowledge_chunk'), input: knowledgeChunkInput }).strict()
]);
export const knowledgeInternalRequest = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('_knowledge_prepare'),
    input: knowledgeSearchInput.extend({ resumable: z.literal(true).optional() }).strict()
  }).strict(),
  z.object({ tool: z.literal('_knowledge_delta'), input: z.object({
    searchId: z.string().uuid(),
    sinceRevision: z.number().int().min(0),
    cursor: z.string().uuid().optional(),
    vectorEncoding: z.literal(KNOWLEDGE_VECTOR_ENCODING).optional(),
    resumable: z.literal(true).optional(),
    afterRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
  }).strict().refine(value => value.afterRevision === undefined ||
    (value.resumable && value.cursor === undefined), '恢复位置不能和会话游标混用') }).strict(),
  z.object({ tool: z.literal('_knowledge_resolve'), input: z.object({
    searchId: z.string().uuid(),
    hits: z.array(z.object({
      id: z.string().min(1).max(1536), score: z.number().finite().min(-1).max(1)
    }).strict()).max(100)
  }).strict() }).strict()
]);
