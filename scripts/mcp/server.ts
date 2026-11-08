import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  externalCredentialsSchema,
  externalError,
  externalPlanRequestSchema,
  externalRequestSchema,
  externalWriteRequestSchema,
  type ExternalCredentials,
  type ExternalResult
} from '../../src/external/contracts';
import type { z } from 'zod';

export interface McpServerOptions {
  credentials: ExternalCredentials;
  invoke: (
    credentials: ExternalCredentials,
    request: z.infer<typeof externalRequestSchema>,
    signal?: AbortSignal
  ) => Promise<ExternalResult>;
}

const writeDescription = '客户端必须有写权限；必带 UUID requestId，以同一 requestId 和相同参数确认幂等结果，参数不同返回 conflict。取消不代表未执行，结果不确定时用 siftmark_get_request 确认；不要自动重试写入。不提供任意删除。';
const expectedDescription = '修改前先调用 siftmark_get_bookmark，使用其 expected 快照防止并发覆盖。';
const planMutationDescription = 'allowBatchWrites AND allowWrites 必须由用户分别启用，旧客户端默认关闭批量权限；MCP 不能自行批准或授予权限。必带 UUID requestId，同一 requestId 和相同参数复用结果，参数不同返回 conflict。取消、超时或断线可能返回 outcome_unknown，需要用 siftmark_get_plan 确认方案或执行是否登记；不要自动重试。不提供任意删除。';
const planDraftDescription = '仅持久化方案，不变更收藏；items 最多 20 项，steps 的 parentId 支持 $步骤id，仅引用前面创建的目录。不能传 approved=true；执行前用户必须在本扩展设置页批准相同 version 和 contentHash。';
const toolDefinitions = {
  siftmark_status: {
    description: '确认当前连接的浏览器名称、客户端身份和读写授权能力。浏览器必须运行。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_search: {
    description: '在授权目录内关键词搜索收藏标题、URL、标签、摘要；仅获额外授权时匹配私人笔记。可按 folderId、domain、tag 筛选并使用 nextCursor 分页。用户可独立开启重排，ranking 字段报告排序或降级状态；翻页沿用本次快照。当前不检索网页正文。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_search_knowledge: {
    description: '正文检索仅覆盖用户已保存且授权的内容，返回原文片段与可核验引用；不能把摘要当原文，不命中不虚构。可按授权 folderId 限定范围，向量不可用时降级为关键词检索。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_get_knowledge_chunk: {
    description: '按 chunkId 读取用户已保存且授权的原文片段与引用；不能把摘要当原文，不命中不虚构。正文未保存、失效或超出授权范围时不返回内容。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_get_bookmark: {
    description: '按搜索或目录列表返回的收藏 ID 读取详情及修改所需的 expected 快照。不返回范围外对象，也不提供未采集的正文。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_list_folder: {
    description: '分页浏览授权目录。省略 id 时列出授权根目录；指定 id 时列出其直接子项。收藏或目录变化后游标可能失效，届时从第一页查询。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_get_request: {
    description: '按 requestId 查询本客户端写入请求的执行结果。取消不代表未执行；遇到 outcome_unknown 时用此工具确认，不要自动重试写入。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_save_bookmark: {
    description: `在授权目标目录 parentId 内保存一个 HTTP(S) 收藏，目标目录必须已授权。${writeDescription}`,
    readOnlyHint: false, destructiveHint: false
  },
  siftmark_create_folder: {
    description: `在授权目标目录 parentId 内创建一个子目录，目标目录必须已授权。${writeDescription}`,
    readOnlyHint: false, destructiveHint: false
  },
  siftmark_move_bookmark: {
    description: `移动一个已授权收藏到授权目标目录 parentId。${expectedDescription}${writeDescription}`,
    readOnlyHint: false, destructiveHint: true
  },
  siftmark_rename_bookmark: {
    description: `重命名一个已授权收藏。${expectedDescription}${writeDescription}`,
    readOnlyHint: false, destructiveHint: true
  },
  siftmark_set_tags: {
    description: `设置一个已授权收藏的标签，同时传入当前 expectedTags 防止并发覆盖。${expectedDescription}${writeDescription}`,
    readOnlyHint: false, destructiveHint: true
  },
  siftmark_undo_operation: {
    description: `撤销仅本客户端自己的 operationId 对应的操作，不能撤销其他客户端操作；状态变化可能返回 conflict。${writeDescription}`,
    readOnlyHint: false, destructiveHint: true
  },
  siftmark_propose_plan: {
    description: `提出批量分类方案。${planDraftDescription}${planMutationDescription}`,
    readOnlyHint: false, destructiveHint: false
  },
  siftmark_update_plan: {
    description: `按 planId 和 expectedVersion 更新批量分类方案，内容变化后需重新批准。${planDraftDescription}${planMutationDescription}`,
    readOnlyHint: false, destructiveHint: false
  },
  siftmark_get_plan: {
    description: '按本客户端的 planId 只读查询批量分类方案及 version、contentHash、异步 taskId 和逐项状态，用于确认请求是否登记、执行或撤销的进度。',
    readOnlyHint: true, destructiveHint: false
  },
  siftmark_execute_plan: {
    description: `仅当用户已在本扩展设置页批准相同 version 和 contentHash 时执行方案，MCP 不能替代用户批准。返回异步 taskId 和逐项状态，通过 siftmark_get_plan 查询进度。${planMutationDescription}`,
    readOnlyHint: false, destructiveHint: true
  },
  siftmark_cancel_plan: {
    description: `按 planId 取消方案，停止尚未执行的项目，不自动回滚已完成项目；需要撤销时使用 siftmark_undo_plan。${planMutationDescription}`,
    readOnlyHint: false, destructiveHint: false
  },
  siftmark_undo_plan: {
    description: `按 planId 反向撤销已完成项目，仍受批量权限、授权范围和冲突检查约束；通过 siftmark_get_plan 查询逐项状态。${planMutationDescription}`,
    readOnlyHint: false, destructiveHint: true
  }
} satisfies Record<z.infer<typeof externalRequestSchema>['tool'], {
  description: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}>;

export function createMcpServer(options: McpServerOptions): McpServer {
  const parsedCredentials = externalCredentialsSchema.safeParse(options.credentials);
  if (!parsedCredentials.success) throw new Error('外部连接凭据无效');
  const credentials = parsedCredentials.data;
  const server = new McpServer({ name: 'siftmark', version: '1.0.0' });
  for (const schema of externalRequestSchema.options) {
    const definition = toolDefinitions[schema.shape.tool.value];
    server.registerTool(schema.shape.tool.value, {
      description: definition.description,
      // 直接注册严格对象，避免仅传 shape 时 SDK 丢弃未知字段而接受越界参数。
      inputSchema: schema.shape.input,
      annotations: {
        readOnlyHint: definition.readOnlyHint, destructiveHint: definition.destructiveHint,
        idempotentHint: true, openWorldHint: false
      }
    }, async (input: unknown, { signal }: { signal: AbortSignal }): Promise<CallToolResult> => {
      let result: ExternalResult;
      let invokedWrite = false;
      let invokedPlanMutation = false;
      try {
        const request = externalRequestSchema.parse({ tool: schema.shape.tool.value, input });
        // 方案登记也会持久化；未确认结果不能据此判断收藏是否已变更。
        invokedPlanMutation = request.tool !== 'siftmark_get_plan'
          && externalPlanRequestSchema.safeParse(request).success;
        invokedWrite = invokedPlanMutation || externalWriteRequestSchema.safeParse(request).success;
        result = await options.invoke(credentials, request, signal);
      } catch {
        // 调用写入后抛错无法证明未执行，也不能泄露底层异常中的令牌和路径。
        result = invokedWrite
          ? externalError('outcome_unknown', invokedPlanMutation
            ? '方案请求结果不确定，不代表已修改收藏，请使用 siftmark_get_plan 查询确认方案或执行是否登记'
            : '写入结果不确定，请使用 siftmark_get_request 查询确认')
          : externalError('unavailable', '本机连接暂不可用');
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
        isError: !result.ok
      };
    });
  }
  return server;
}
