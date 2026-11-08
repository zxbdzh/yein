import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server';
import { invokeNative } from './pipe-client';
import { createKnowledgeInvoker, invokeKnowledgeNative } from './knowledge-client';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeVectorStore } from './vector-store';

async function main(): Promise<void> {
  let store: Promise<KnowledgeVectorStore> | undefined;
  const knowledge = createKnowledgeInvoker({
    invoke: invokeKnowledgeNative,
    store: () => {
      // 延迟加载 SQLite；缺 DLL 或不支持 SQLite 的 Node 仍能发现和调用其他工具。
      store ??= (async () => {
        const extensionPath = join(__dirname, 'vec0.dll');
        if (!process.env.LOCALAPPDATA || !existsSync(extensionPath)) throw new Error('Vector backend unavailable');
        const [major, minor] = process.versions.node.split('.').map(Number);
        if (!major || major < 22 || (major === 22 && (!minor || minor < 13))) throw new Error('SQLite unavailable');
        const { KnowledgeVectorStore } = await import('./vector-store');
        const directory = join(process.env.LOCALAPPDATA, 'Siftmark', 'Knowledge');
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        return new KnowledgeVectorStore(join(directory, 'vectors.sqlite'), extensionPath);
      })().catch(error => {
        store = undefined;
        throw error;
      });
      return store;
    }
  });
  const server = createMcpServer({
    // 由服务工厂按权威 schema 校验；凭据只来自环境，不进入命令行和工具描述。
    credentials: {
      instanceId: process.env.SIFTMARK_INSTANCE_ID ?? '',
      clientId: process.env.SIFTMARK_CLIENT_ID ?? '',
      token: process.env.SIFTMARK_TOKEN ?? ''
    },
    invoke: (credentials, request, signal) => request.tool === 'siftmark_search_knowledge'
      ? knowledge(credentials, request, { signal })
      : invokeNative(credentials, request, { signal })
  });
  await server.connect(new StdioServerTransport());
}

void main().catch(() => {
  // stdout 专供 SDK JSON-RPC；启动错误既不打印原始异常，也不暴露环境中的凭据。
  process.exitCode = 1;
});
