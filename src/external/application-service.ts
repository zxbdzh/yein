import { z } from 'zod';
import type { BookmarkNode } from '../bookmarks/types';
import type { BookmarkMetadata } from '../storage/types';
import type { SettingsStorageArea } from '../settings/settings-repository';
import { buildSearchDocuments } from '../search/build-search-documents';
import { LocalSearchIndex } from '../search/local-search-index';
import type { SearchDocument } from '../search/types';
import type { RerankInfo, SearchReranker } from '../search/reranking/search-reranker';
import type { ExternalWriteService } from './write-service';
import type { ExternalPlanService } from './plan-service';
import type { KnowledgeService } from '../knowledge/service';
import { knowledgePublicRequest, knowledgeInternalRequest } from '../knowledge/contracts';
import type { TaskHandlerContext } from '../tasks/types';
import {
  EXTERNAL_SETTINGS_KEY,
  EXTERNAL_PROTOCOL_VERSION,
  externalCredentialsSchema,
  externalReadRequestSchema,
  externalWriteRequestSchema,
  externalPlanRequestSchema,
  externalError,
  type ExternalAccessStatus,
  type ExternalCredentials,
  type ExternalResult
} from './contracts';

const clientSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  folderIds: z.array(z.string().min(1)).min(1).max(100),
  includeNotes: z.boolean(),
  createdAt: z.number(),
  tokenHash: z.string().length(64),
  allowWrites: z.boolean().default(false),
  allowBatchWrites: z.boolean().default(false)
});
const accessSchema = z.object({
  enabled: z.boolean(),
  instanceId: z.string().uuid(),
  profileName: z.string().trim().min(1).max(80),
  clients: z.array(clientSchema)
});
type AccessState = z.infer<typeof accessSchema>;
type ClientGrant = z.infer<typeof clientSchema>;

export interface ExternalLibrary {
  nodes: BookmarkNode[];
  metadata: BookmarkMetadata[];
}

export class ExternalApplicationService {
  private mutation: Promise<unknown> = Promise.resolve();
  private readonly cursors = new Map<string, {
    key: string;
    offset: number;
    expiresAt: number;
    snapshotId?: string;
  }>();
  private readonly searchSnapshots = new Map<string, {
    key: string;
    results: unknown[];
    ranking: RerankInfo;
    expiresAt: number;
  }>();

  constructor(private readonly dependencies: {
    storage: SettingsStorageArea;
    loadLibrary: () => Promise<ExternalLibrary>;
    loadNodes?: () => Promise<BookmarkNode[]>;
    reranker?: SearchReranker;
    writes?: ExternalWriteService;
    plans?: ExternalPlanService;
    knowledge?: KnowledgeService;
    wakePlans?: () => Promise<unknown> | void;
  }) {}

  async status(): Promise<ExternalAccessStatus> {
    const state = await this.readAccess();
    return {
      ...state,
      clients: state.clients.map(({ id, name, folderIds, includeNotes, createdAt, allowWrites, allowBatchWrites }) => ({
        id, name, folderIds, includeNotes, createdAt, allowWrites, allowBatchWrites
      }))
    };
  }

  async folders(): Promise<{ id: string; path: string }[]> {
    const { nodes } = await this.dependencies.loadLibrary();
    const byId = new Map(nodes.map(node => [node.id, node]));
    return nodes.filter(node => !node.url).map(node => {
      const titles: string[] = [];
      const visited = new Set<string>();
      let current: BookmarkNode | undefined = node;
      while (current && !visited.has(current.id)) {
        visited.add(current.id);
        if (current.title) titles.unshift(current.title);
        current = byId.get(current.parentId);
      }
      return { id: node.id, path: titles.join(' / ') || '所有收藏' };
    });
  }

  async configure(input: { enabled: boolean; profileName: string }): Promise<ExternalAccessStatus> {
    const config = z.object({
      enabled: z.boolean(),
      profileName: z.string().trim().min(1).max(80)
    }).strict().parse(input);
    return this.changeAccess(async () => {
      await this.writeAccess({ ...await this.readAccess(), ...config });
      if (!config.enabled) await this.dependencies.plans?.invalidate();
      return this.status();
    });
  }

  async pair(input: { name: string; folderIds: string[]; includeNotes: boolean; allowWrites?: boolean; allowBatchWrites?: boolean }): Promise<ExternalCredentials> {
    const config = clientSchema.pick({ name: true, folderIds: true, includeNotes: true, allowWrites: true, allowBatchWrites: true }).strict().parse(input);
    if (config.allowBatchWrites && !config.allowWrites) throw new Error('批量权限需要先启用单条写入权限');
    return this.changeAccess(async () => {
      const state = await this.readAccess();
      if (!state.enabled) throw new Error('请先开启外部 AI 连接');
      const { nodes } = await this.dependencies.loadLibrary();
      if (config.folderIds.some(id => !nodes.some(node => node.id === id && !node.url))) {
        throw new Error('请选择仍然存在的授权文件夹');
      }
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      const clientId = crypto.randomUUID();
      await this.writeAccess({
        ...state,
        clients: [...state.clients, {
          ...config, id: clientId, tokenHash: await hashToken(token), createdAt: Date.now()
        }]
      });
      return { instanceId: state.instanceId, clientId, token };
    });
  }

  async revoke(clientId: string): Promise<ExternalAccessStatus> {
    return this.changeAccess(async () => {
      const state = await this.readAccess();
      await this.writeAccess({ ...state, clients: state.clients.filter(client => client.id !== clientId) });
      await this.dependencies.plans?.invalidate(clientId);
      return this.status();
    });
  }

  async setClientWrites(clientId: string, allowWrites: boolean): Promise<ExternalAccessStatus> {
    z.string().uuid().parse(clientId);
    z.boolean().parse(allowWrites);
    return this.changeAccess(async () => {
      const state = await this.readAccess();
      if (!state.clients.some(client => client.id === clientId)) throw new Error('Client not found');
      await this.writeAccess({
        ...state, clients: state.clients.map(client =>
          client.id === clientId ? { ...client, allowWrites, ...(!allowWrites ? { allowBatchWrites: false } : {}) } : client)
      });
      await this.dependencies.plans?.invalidate(clientId);
      return this.status();
    });
  }
  async setClientBatchWrites(clientId: string, allowBatchWrites: boolean): Promise<ExternalAccessStatus> {
    z.string().uuid().parse(clientId);
    z.boolean().parse(allowBatchWrites);
    return this.changeAccess(async () => {
      const state = await this.readAccess();
      const client = state.clients.find(row => row.id === clientId);
      if (!client || allowBatchWrites && !client.allowWrites) throw new Error('请先开启单条写入权限');
      await this.writeAccess({
        ...state, clients: state.clients.map(row => row.id === clientId ? { ...row, allowBatchWrites } : row)
      });
      await this.dependencies.plans?.invalidate(clientId);
      return this.status();
    });
  }

  async recentWrites() {
    return this.dependencies.writes?.recent() ?? [];
  }
  async recentPlans() { return this.dependencies.plans?.recent() ?? []; }
  async recoverExternalPlans() { await this.dependencies.plans?.recover(); }
  private async planGrant(clientId: string) {
    const access = await this.readAccess();
    if (!access.enabled) return null;
    return access.clients.find(client => client.id === clientId) ?? null;
  }
  async approveExternalPlan(identity: { planId: string; version: number; contentHash: string }) {
    const plan = await this.dependencies.plans?.get(identity.planId);
    return plan && this.dependencies.plans
      ? this.dependencies.plans.approve(identity, await this.planGrant(plan.clientId))
      : externalError('not_found', '方案不存在');
  }
  async rejectExternalPlan(identity: { planId: string; version: number; contentHash: string }) {
    return this.dependencies.plans?.reject(identity) ?? externalError('not_found', '方案不存在');
  }
  async executeExternalPlanAdmin(identity: { planId: string; version: number; contentHash: string }) {
    const plan = await this.dependencies.plans?.get(identity.planId);
    const grant = plan ? await this.planGrant(plan.clientId) : null;
    const result = grant && this.dependencies.plans ? await this.dependencies.plans.execute(grant, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    }) : externalError('forbidden', '客户端授权不可用');
    this.wakePlanResult(result);
    return result;
  }
  async runExternalPlan(context: TaskHandlerContext) {
    return this.dependencies.plans?.run(context, id => this.planGrant(id)) ?? { state: 'unknown' as const };
  }
  async cancelExternalPlan(planId: string) {
    return this.dependencies.plans?.cancel(planId) ?? externalError('not_found', '方案不存在');
  }
  async undoExternalPlan(planId: string) {
    const plan = await this.dependencies.plans?.get(planId);
    const result = plan && this.dependencies.plans
      ? await this.dependencies.plans.startUndo(await this.planGrant(plan.clientId), planId)
      : externalError('not_found', '方案不存在');
    this.wakePlanResult(result);
    return result;
  }
  private wakePlanResult(result: ExternalResult) {
    if (result.ok && result.data.taskId) {
      try { void Promise.resolve(this.dependencies.wakePlans?.()).catch(() => undefined); } catch { /* 持久任务仍可由 alarm 唤醒。 */ }
    }
  }

  async execute(credentials: unknown, request: unknown): Promise<ExternalResult> {
    const parsed = externalCredentialsSchema.safeParse(credentials);
    if (!parsed.success) return unauthorized();
    try {
      const state = await this.readAccess();
      const grant = state.clients.find(client => client.id === parsed.data.clientId);
      if (!state.enabled || state.instanceId !== parsed.data.instanceId || !grant ||
          grant.tokenHash !== await hashToken(parsed.data.token)) return unauthorized();
      const result = await this.executeGranted(grant, request);
      // 读取可能跨越撤权操作，交付结果前再次校验，防止在途请求泄漏内容。
      const latest = await this.readAccess();
      const latestGrant = latest.clients.find(client => client.id === grant.id);
      if (!latest.enabled || latest.instanceId !== state.instanceId ||
          JSON.stringify(latestGrant) !== JSON.stringify(grant)) return unauthorized();
      return result;
    } catch {
      return externalError('unavailable', '收藏服务暂时不可用，请稍后重试');
    }
  }

  private async executeGranted(grant: ClientGrant, request: unknown): Promise<ExternalResult> {
    const knowledge = knowledgePublicRequest.safeParse(request);
    const internalKnowledge = knowledgeInternalRequest.safeParse(request);
    if (knowledge.success || internalKnowledge.success) {
      if (!this.dependencies.knowledge) return externalError('unavailable', '正文知识库不可用');
      try {
        const authorization = async () => {
          const access = await this.readAccess();
          return access.enabled && JSON.stringify(access.clients.find(client => client.id === grant.id)) === JSON.stringify(grant);
        };
        const loadCurrentNodes = () => this.dependencies.loadNodes
          ? this.dependencies.loadNodes() : this.dependencies.loadLibrary().then(library => library.nodes);
        const scope = async (folderId?: string, snapshot?: BookmarkNode[]) => {
          // 正文同步只需实时目录，不必为每页额外加载所有摘要与私人笔记。
          const currentNodes = snapshot ?? await loadCurrentNodes();
          let nodes = visibleNodes(currentNodes, grant);
          if (folderId) nodes = visibleNodes(nodes, { ...grant, folderIds: [folderId] });
          return nodes.filter(node => node.url);
        };
        const scopeKey = (nodes: BookmarkNode[]) => JSON.stringify(
          nodes.map(node => [node.id, node.parentId, node.url, node.title]).sort((left, right) => String(left[0]).localeCompare(String(right[0])))
        );
        if (internalKnowledge.success) {
          const call = internalKnowledge.data;
          if (call.tool === '_knowledge_prepare') {
            const nodes = await scope(call.input.folderId);
            const expected = scopeKey(nodes);
            return { ok: true, data: await this.dependencies.knowledge.prepare(
              call.input.text, nodes.map(node => node.id), grant.id,
              async () => {
                if (!await authorization()) return false;
                const currentNodes = await loadCurrentNodes();
                if (scopeKey(await scope(call.input.folderId, currentNodes)) !== expected) return false;
                // 同一页复用刚验证的实时快照；不跨请求缓存，目录移动和撤权仍逐页复核。
                return { nodes: currentNodes };
              },
              call.input.limit, call.input.resumable
            ) };
          }
          if (call.tool === '_knowledge_delta') return { ok: true, data: await this.dependencies.knowledge.delta(
            call.input.searchId, grant.id, call.input.sinceRevision, call.input.cursor, call.input.vectorEncoding,
            call.input.resumable ? { afterRevision: call.input.afterRevision } : undefined
          ) };
          return { ok: true, data: await this.dependencies.knowledge.resolve(
            call.input.searchId, grant.id, call.input.hits
          ) };
        }
        if (!knowledge.success) return externalError('invalid_request', '知识库请求无效');
        if (knowledge.data.tool === 'siftmark_search_knowledge') {
          const nodes = await scope(knowledge.data.input.folderId);
          const result = await this.dependencies.knowledge.search(
            knowledge.data.input.text, nodes.map(node => node.id), knowledge.data.input.limit
          );
          if (!await authorization() || scopeKey(await scope(knowledge.data.input.folderId)) !== scopeKey(nodes)) {
            return externalError('unavailable', '授权目录已经变化，请重新查询');
          }
          return { ok: true, data: result };
        }
        const nodes = await scope();
        const hit = await this.dependencies.knowledge.getChunk(knowledge.data.input.chunkId, nodes.map(node => node.id));
        if (!await authorization() || scopeKey(await scope()) !== scopeKey(nodes)) {
          return externalError('unavailable', '授权目录已经变化，请重新查询');
        }
        return hit ? { ok: true, data: { ...hit } } : externalError('not_found', '正文片段不存在或不在授权范围内');
      } catch {
        return externalError('unavailable', '正文知识库暂时不可用');
      }
    }
    const plan = externalPlanRequestSchema.safeParse(request);
    if (plan.success) {
      const result = await this.dependencies.plans?.execute(grant, plan.data) ??
        externalError('unavailable', '批量方案服务不可用');
      this.wakePlanResult(result);
      return result;
    }
    const write = externalWriteRequestSchema.safeParse(request);
    if (write.success) {
      if (!grant.allowWrites) return externalError('forbidden', '客户端没有收藏写入权限');
      if (!this.dependencies.writes) return externalError('unavailable', '收藏写入服务不可用');
      return this.dependencies.writes.execute(grant, write.data, async () => {
        const latest = await this.readAccess();
        return latest.enabled &&
          JSON.stringify(latest.clients.find(client => client.id === grant.id)) === JSON.stringify(grant);
      });
    }
    const call = externalReadRequestSchema.safeParse(request);
    if (!call.success) return externalError('invalid_request', '工具或参数无效');
    if (call.data.tool === 'siftmark_get_request') {
      return this.dependencies.writes?.getRequest(grant.id, call.data.input.requestId) ??
        externalError('unavailable', '请求记录服务不可用');
    }
    if (call.data.tool === 'siftmark_status') {
      const state = await this.readAccess();
      return { ok: true, data: {
        instanceId: state.instanceId,
        profileName: state.profileName,
        clientName: grant.name,
        protocolVersion: EXTERNAL_PROTOCOL_VERSION,
        capabilities: [
          'metadata_search', 'bookmark_details', 'folder_listing',
          ...(grant.allowWrites && this.dependencies.writes ? ['bookmark_write'] : []),
          ...(grant.allowWrites && grant.allowBatchWrites && this.dependencies.plans ? ['approved_batch_write'] : [])
        ],
        readOnly: !grant.allowWrites || !this.dependencies.writes
      } };
    }

    const library = await this.dependencies.loadLibrary();
    const visible = visibleNodes(library.nodes, grant);
    const visibleIds = new Set(visible.map(node => node.id));
    if (call.data.tool === 'siftmark_list_folder') {
      const input = call.data.input;
      if (input.id && !visible.some(node => node.id === input.id && !node.url)) {
        return externalError('not_found', '文件夹不存在或不在授权范围内');
      }
      const children = visible.filter(node => input.id
        ? node.parentId === input.id
        : !visibleIds.has(node.parentId));
      children.sort((left, right) => left.index - right.index || left.id.localeCompare(right.id));
      const items = children.map(node => ({
        id: node.id, title: node.title, kind: node.url ? 'bookmark' : 'folder',
        ...(node.url ? { url: node.url } : {})
      }));
      const key = await hashToken(JSON.stringify([
        grant, call.data.tool, input.id, input.limit, items
      ]));
      return this.page(items, input, key, 'items');
    }
    const metadata = library.metadata.filter(row => visibleIds.has(row.bookmarkId))
      .map(row => ({ ...row, note: grant.includeNotes ? row.note : '' }));
    const documents = buildSearchDocuments(visible, new Map(metadata.map(row => [row.bookmarkId, row])), new Map());
    if (call.data.tool === 'siftmark_get_bookmark') {
      const { id } = call.data.input;
      const document = documents.find(row => row.bookmarkId === id);
      const node = visible.find(row => row.id === id);
      return document
        ? { ok: true, data: {
          bookmark: presentBookmark(document, grant.includeNotes),
          ...(grant.allowWrites && node ? {
            expected: { parentId: node.parentId, index: node.index, title: node.title, url: node.url }
          } : {})
        } }
        : externalError('not_found', '收藏不存在或不在授权范围内');
    }
    const index = new LocalSearchIndex();
    await index.rebuild(documents);
    const { cursor, limit, text, ...filters } = call.data.input;
    const matches = index.search({ text, filters, limit: documents.length });
    const documentsById = new Map(documents.map(document => [document.bookmarkId, document]));
    let results = matches.map(match => presentBookmark(documentsById.get(match.bookmarkId)!, grant.includeNotes));
    const key = await hashToken(JSON.stringify([grant, call.data.tool, text, filters, limit, results]));
    if (this.dependencies.reranker) {
      if (cursor) {
        const currentCursor = this.cursors.get(cursor);
        const snapshot = this.searchSnapshots.get(currentCursor?.snapshotId ?? '');
        if (!snapshot || snapshot.expiresAt <= Date.now() || snapshot.key !== key) {
          return externalError('invalid_cursor', '搜索结果已变化或分页已失效，请重新查询');
        }
        const page = this.page(snapshot.results, { cursor, limit }, key, 'results', currentCursor?.snapshotId);
        return page.ok
          ? { ok: true, data: { ...page.data, mode: 'local', ranking: snapshot.ranking } } : page;
      }
      const outcome = await this.dependencies.reranker.rank(
        text, matches.map(match => documentsById.get(match.bookmarkId)!), {
          external: true,
          beforeSend: async () => {
            if (!await this.searchAccessUnchanged(grant, results)) throw new Error('access-changed');
          }
        }
      );
      // 网络等待期间可能发生移动或删除；旧快照不得绕过新的目录范围和内容状态。
      if (!await this.searchAccessUnchanged(grant, results)) {
        return externalError('unavailable', '收藏内容或目录已变化，请重新查询');
      }
      const byId = new Map(results.map(row => [row.id, row]));
      results = outcome.orderedIds.map(id => byId.get(id)!).filter(Boolean);
      for (const [snapshotKey, snapshot] of this.searchSnapshots) {
        if (snapshot.expiresAt <= Date.now()) this.searchSnapshots.delete(snapshotKey);
      }
      if (this.searchSnapshots.size >= 20) this.searchSnapshots.delete(this.searchSnapshots.keys().next().value!);
      // 翻页只复用本次排序；缓存数量和有效期均受限，不重复发送候选或重复计费。
      const snapshotId = crypto.randomUUID();
      this.searchSnapshots.set(snapshotId, {
        key, results, ranking: outcome.info, expiresAt: Date.now() + 300_000
      });
      const page = this.page(results, { cursor, limit }, key, 'results', snapshotId);
      return page.ok ? { ok: true, data: { ...page.data, mode: 'local', ranking: outcome.info } } : page;
    }
    const page = this.page(results, { cursor, limit }, key, 'results');
    return page.ok ? { ok: true, data: { ...page.data, mode: 'local' } } : page;
  }

  private async readAccess(): Promise<AccessState> {
    const values = await this.dependencies.storage.get(EXTERNAL_SETTINGS_KEY);
    const parsed = accessSchema.safeParse(values[EXTERNAL_SETTINGS_KEY]);
    if (parsed.success) return parsed.data;
    return { enabled: false, instanceId: crypto.randomUUID(), profileName: '当前浏览器', clients: [] };
  }

  private async searchAccessUnchanged(
    grant: ClientGrant,
    results: ReturnType<typeof presentBookmark>[]
  ): Promise<boolean> {
    const library = await this.dependencies.loadLibrary();
    const visible = visibleNodes(library.nodes, grant);
    const ids = new Set(visible.map(node => node.id));
    const metadata = library.metadata.filter(row => ids.has(row.bookmarkId))
      .map(row => ({ ...row, note: grant.includeNotes ? row.note : '' }));
    const documents = buildSearchDocuments(
      visible, new Map(metadata.map(row => [row.bookmarkId, row])), new Map()
    );
    const byId = new Map(documents.map(document => [
      document.bookmarkId, presentBookmark(document, grant.includeNotes)
    ]));
    const access = await this.readAccess();
    return access.enabled &&
      JSON.stringify(access.clients.find(client => client.id === grant.id)) === JSON.stringify(grant) &&
      results.every(row => JSON.stringify(byId.get(row.id)) === JSON.stringify(row));
  }

  private async writeAccess(state: AccessState): Promise<void> {
    await this.dependencies.storage.set({ [EXTERNAL_SETTINGS_KEY]: state });
  }

  private changeAccess<Result>(change: () => Promise<Result>): Promise<Result> {
    // 后台是授权的唯一写入者；串行读改写，避免并行配对覆盖其他客户端。
    const pending = this.mutation.then(change);
    this.mutation = pending.catch(() => undefined);
    return pending;
  }

  private page(
    rows: unknown[],
    input: { cursor?: string; limit: number },
    key: string,
    field: string,
    snapshotId?: string
  ): ExternalResult {
    let offset = 0;
    if (input.cursor) {
      const cursor = this.cursors.get(input.cursor);
      if (!cursor || cursor.expiresAt <= Date.now() || cursor.key !== key) {
        return externalError('invalid_cursor', '分页已失效，请从第一页重新查询');
      }
      offset = cursor.offset;
    }
    let nextCursor: string | null = null;
    if (offset + input.limit < rows.length) {
      for (const [id, cursor] of this.cursors) {
        if (cursor.expiresAt <= Date.now()) this.cursors.delete(id);
      }
      if (this.cursors.size >= 1000) this.cursors.delete(this.cursors.keys().next().value!);
      nextCursor = crypto.randomUUID();
      this.cursors.set(nextCursor, {
        key, offset: offset + input.limit, expiresAt: Date.now() + 300_000, ...(snapshotId ? { snapshotId } : {})
      });
    }
    return { ok: true, data: { [field]: rows.slice(offset, offset + input.limit), nextCursor } };
  }
}

function presentBookmark(document: SearchDocument, includeNotes: boolean) {
  return {
    id: document.bookmarkId,
    title: document.title,
    url: document.url,
    folderId: document.folderId,
    folderPath: document.folderPath,
    tags: document.tags,
    summary: document.summary,
    ...(includeNotes ? { note: document.note } : {}),
    contentCoverage: 'metadata'
  };
}

function visibleNodes(nodes: BookmarkNode[], grant: ClientGrant): BookmarkNode[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const roots = new Set(grant.folderIds.filter(id => byId.has(id) && !byId.get(id)?.url));
  return nodes.filter(node => {
    const visited = new Set<string>();
    let current: BookmarkNode | undefined = node;
    while (current && !visited.has(current.id)) {
      if (roots.has(current.id)) return true;
      visited.add(current.id);
      current = byId.get(current.parentId);
    }
    return false;
  });
}

async function hashToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function unauthorized(): ExternalResult {
  return externalError('unauthorized', '客户端未配对或授权已撤销');
}
