// @vitest-environment node
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import type { BookmarkRepository } from '../../src/bookmarks/ports';
import type { BookmarkNode } from '../../src/bookmarks/types';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalWriteService } from '../../src/external/write-service';
import { DexieExternalRequestRepository } from '../../src/external/request-repository';
import { openSiftmarkDatabase } from '../../src/storage/database';
import { DexieMetadataRepository } from '../../src/storage/metadata-repository';
import { DexieOperationRepository } from '../../src/operations/operation-repository';

const databases: ReturnType<typeof openSiftmarkDatabase>[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
});

class BrowserBookmarks implements BookmarkRepository {
  nodes: BookmarkNode[] = [
    { id: '0', parentId: '', index: 0, title: '' },
    { id: 'work', parentId: '0', index: 0, title: '工作' },
    { id: 'archive', parentId: 'work', index: 0, title: '归档' },
    { id: 'private', parentId: '0', index: 1, title: '私人' },
    { id: 'guide', parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
  ];
  created = 0;
  beforeCreate?: () => Promise<void>;
  beforeGet?: () => Promise<void>;

  async get(id: string) {
    await this.beforeGet?.();
    return structuredClone(this.nodes.find(node => node.id === id) ?? null);
  }
  async getTree() { return structuredClone(this.nodes); }
  async create(input: Omit<BookmarkNode, 'id'>) {
    await this.beforeCreate?.();
    const node = { ...input, id: `created-${++this.created}` };
    for (const sibling of this.nodes) {
      if (sibling.parentId === node.parentId && sibling.index >= node.index) sibling.index++;
    }
    this.nodes.push(node);
    return structuredClone(node);
  }
  async update(id: string, patch: Pick<BookmarkNode, 'title' | 'url'>) {
    const node = this.nodes.find(node => node.id === id)!;
    Object.assign(node, patch);
    return structuredClone(node);
  }
  async move(id: string, parentId: string, index = 0) {
    const node = this.nodes.find(node => node.id === id)!;
    node.parentId = parentId;
    node.index = index;
    return structuredClone(node);
  }
  async remove(id: string) {
    if (this.nodes.some(node => node.parentId === id)) throw new Error('Folder is not empty');
    this.nodes = this.nodes.filter(node => node.id !== id);
  }
}

async function setup() {
  const database = openSiftmarkDatabase(`external-writes-${crypto.randomUUID()}`);
  databases.push(database);
  const bookmarks = new BrowserBookmarks();
  const metadata = new DexieMetadataRepository(database);
  const operations = new DexieOperationRepository(database);
  const values: Record<string, unknown> = {};
  const reads: { beforeStorageGet?: () => Promise<void> } = {};
  const storage = {
    get: async (key: string) => {
      await reads.beforeStorageGet?.();
      return { [key]: values[key] };
    },
    set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
  };
  const journal = new DexieExternalRequestRepository(database);
  const reopen = () => new ExternalApplicationService({
    storage,
    loadLibrary: async () => ({ nodes: await bookmarks.getTree(), metadata: await metadata.list() }),
    writes: new ExternalWriteService({ bookmarks, metadata, operations, journal })
  });
  const application = reopen();
  await application.configure({ enabled: true, profileName: '测试浏览器' });
  const pair = (allowWrites = false) => application.pair({
    name: '测试 AI', folderIds: ['work'], includeNotes: false, allowWrites
  });
  return { application, bookmarks, metadata, operations, database, journal, reopen, pair, reads };
}

describe('external bookmark writes', () => {
  it('keeps existing clients read-only and does not mutate bookmarks without write permission', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair();

    expect(await application.execute(credentials, {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '新收藏', url: 'https://example.com/new' }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(bookmarks.created).toBe(0);
  });

  it('saves one authorized bookmark and reuses the result after retries and an application restart', async () => {
    const { application, bookmarks, operations, pair, reopen } = await setup();
    const credentials = await pair(true);
    const request = {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '新收藏', url: 'https://example.com/new' }
    };

    const first = await application.execute(credentials, request);

    expect(first).toMatchObject({
      ok: true,
      data: {
        requestId: request.input.requestId,
        state: 'succeeded',
        bookmarkId: 'created-1',
        operationId: expect.any(String)
      }
    });
    expect(await application.execute(credentials, request)).toEqual(first);
    expect(await reopen().execute(credentials, request)).toEqual(first);
    expect(bookmarks.created).toBe(1);
    expect(await bookmarks.get('created-1')).toMatchObject({
      parentId: 'work', title: '新收藏', url: 'https://example.com/new'
    });
    expect(await operations.listRecent()).toHaveLength(1);
  });

  it('coalesces concurrent retries of the same logical save', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const request = {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '并行收藏', url: 'https://example.com/concurrent' }
    };

    const [first, second] = await Promise.all([
      application.execute(credentials, request), application.execute(credentials, request)
    ]);

    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual(first);
    expect(bookmarks.created).toBe(1);
  });

  it('rejects changing the parameters of an already used request identifier', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const input = {
      requestId: crypto.randomUUID(), parentId: 'work', title: '原请求', url: 'https://example.com/original'
    };
    expect(await application.execute(credentials, { tool: 'siftmark_save_bookmark', input }))
      .toMatchObject({ ok: true });

    expect(await application.execute(credentials, {
      tool: 'siftmark_save_bookmark', input: { ...input, title: '另一份内容' }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(bookmarks.created).toBe(1);
  });

  it('can disable write access while preserving the same client read access', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    await application.setClientWrites(credentials.clientId, false);

    expect(await application.execute(credentials, {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '不应创建', url: 'https://example.com/blocked' }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await application.execute(credentials, { tool: 'siftmark_search', input: { text: '' } }))
      .toMatchObject({ ok: true, data: { results: [{ id: 'guide' }] } });
    expect(bookmarks.created).toBe(0);

    await application.setClientWrites(credentials.clientId, true);
    expect(await application.execute(credentials, { tool: 'siftmark_status', input: {} }))
      .toMatchObject({ ok: true, data: { readOnly: false, capabilities: expect.arrayContaining(['bookmark_write']) } });
  });

  it('exposes an owned request status and a credential-free audit trail to settings', async () => {
    const { application, pair } = await setup();
    const credentials = await pair(true);
    const requestId = crypto.randomUUID();
    expect(await application.execute(credentials, {
      tool: 'siftmark_save_bookmark',
      input: { requestId, parentId: 'work', title: '收藏', url: 'https://example.com/saved' }
    })).toMatchObject({ ok: true });

    expect(await application.execute(credentials, {
      tool: 'siftmark_get_request', input: { requestId }
    })).toMatchObject({
      ok: true, data: { requestId, state: 'succeeded', operationId: expect.any(String) }
    });
    const other = await pair(true);
    expect(await application.execute(other, {
      tool: 'siftmark_get_request', input: { requestId }
    })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const audit = await application.recentWrites();
    expect(audit).toMatchObject([{
      clientId: credentials.clientId, clientName: '测试 AI',
      requestId, tool: 'siftmark_save_bookmark', state: 'succeeded'
    }]);
    expect(JSON.stringify(audit)).not.toContain(credentials.token);
    expect(JSON.stringify(audit)).not.toContain('fingerprint');
    expect(JSON.stringify(audit)).not.toContain('https://');
  });

  it('marks an interrupted create as outcome unknown and never retries the browser mutation', async () => {
    const { application, bookmarks, pair, reopen } = await setup();
    const credentials = await pair(true);
    bookmarks.beforeCreate = async () => { throw new Error('Browser disconnected with a private error'); };
    const request = {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '中断', url: 'https://example.com/interrupted' }
    };

    expect(await application.execute(credentials, request))
      .toMatchObject({ ok: false, error: { code: 'outcome_unknown' } });
    bookmarks.beforeCreate = undefined;
    expect(await reopen().execute(credentials, request))
      .toMatchObject({ ok: false, error: { code: 'outcome_unknown' } });
    expect(await application.execute(credentials, {
      tool: 'siftmark_get_request', input: { requestId: request.input.requestId }
    })).toMatchObject({ ok: true, data: { state: 'outcome_unknown' } });
    expect(bookmarks.created).toBe(0);
  });

  it('creates a folder only within an authorized destination', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);

    expect(await application.execute(credentials, {
      tool: 'siftmark_create_folder',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '新分类' }
    })).toMatchObject({ ok: true, data: { bookmarkId: 'created-1' } });
    expect(await bookmarks.get('created-1')).toMatchObject({ parentId: 'work', title: '新分类' });
    expect(await bookmarks.get('created-1')).not.toHaveProperty('url');
    expect(await application.execute(credentials, {
      tool: 'siftmark_create_folder',
      input: { requestId: crypto.randomUUID(), parentId: 'private', title: '越权分类' }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(bookmarks.created).toBe(1);
  });

  it('moves a bookmark using an expected state and refuses stale or outside destinations', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const input = {
      requestId: crypto.randomUUID(), id: 'guide', parentId: 'archive',
      expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
    };

    expect(await application.execute(credentials, { tool: 'siftmark_move_bookmark', input }))
      .toMatchObject({ ok: true, data: { bookmarkId: 'guide' } });
    expect(await bookmarks.get('guide')).toMatchObject({ parentId: 'archive' });
    expect(await application.execute(credentials, {
      tool: 'siftmark_move_bookmark', input: { ...input, requestId: crypto.randomUUID() }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await application.execute(credentials, {
      tool: 'siftmark_move_bookmark', input: {
        ...input, requestId: crypto.randomUUID(), parentId: 'private',
        expected: { ...input.expected, parentId: 'archive', index: 0 }
      }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('renames a bookmark without changing its URL and refuses stale edits', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const input = {
      requestId: crypto.randomUUID(), id: 'guide', title: '新的标题',
      expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
    };
    expect(await application.execute(credentials, { tool: 'siftmark_rename_bookmark', input }))
      .toMatchObject({ ok: true, data: { bookmarkId: 'guide' } });
    expect(await bookmarks.get('guide')).toMatchObject({ title: '新的标题', url: 'https://example.com/guide' });
    expect(await application.execute(credentials, {
      tool: 'siftmark_rename_bookmark', input: { ...input, requestId: crypto.randomUUID(), title: '覆盖旧值' }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('updates only tags and preserves private notes, summaries and other metadata', async () => {
    const { application, metadata, pair } = await setup();
    await metadata.put({
      bookmarkId: 'guide', summary: '已有摘要', tags: ['原标签'], note: '私人笔记',
      reason: '内部理由', confidence: 'high', health: 'healthy', updatedAt: 1
    });
    const credentials = await pair(true);
    const input = {
      requestId: crypto.randomUUID(), id: 'guide', tags: ['开发', 'TypeScript'],
      expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' },
      expectedTags: ['原标签']
    };

    expect(await application.execute(credentials, { tool: 'siftmark_set_tags', input }))
      .toMatchObject({ ok: true, data: { bookmarkId: 'guide' } });
    expect(await metadata.get('guide')).toMatchObject({
      tags: ['开发', 'TypeScript'], summary: '已有摘要', note: '私人笔记',
      reason: '内部理由', confidence: 'high', health: 'healthy'
    });
    expect(await application.execute(credentials, {
      tool: 'siftmark_set_tags', input: { ...input, requestId: crypto.randomUUID(), tags: ['覆盖'] }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('undoes only its own operations and never overwrites later manual changes', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const saved = await application.execute(credentials, {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '可撤销', url: 'https://example.com/undo' }
    });
    if (!saved.ok) throw new Error('Expected save');
    const other = await pair(true);
    expect(await application.execute(other, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: saved.data.operationId }
    })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const undo = {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: saved.data.operationId }
    };
    expect(await application.execute(credentials, undo)).toMatchObject({ ok: true, data: { state: 'succeeded' } });
    expect(await bookmarks.get(String(saved.data.bookmarkId))).toBeNull();
    expect(await application.execute(credentials, undo)).toMatchObject({ ok: true });

    const renamed = await application.execute(credentials, {
      tool: 'siftmark_rename_bookmark',
      input: {
        requestId: crypto.randomUUID(), id: 'guide', title: 'AI 标题',
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
      }
    });
    if (!renamed.ok) throw new Error('Expected rename');
    await bookmarks.update('guide', { title: '后续手工编辑' });
    expect(await application.execute(credentials, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: renamed.data.operationId }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await bookmarks.get('guide')).toMatchObject({ title: '后续手工编辑' });
  });

  it('does not rename after write permission is disabled while the command reads browser state', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    bookmarks.beforeGet = () => {
      started();
      return new Promise<void>(resolve => { release = resolve; });
    };
    const pending = application.execute(credentials, {
      tool: 'siftmark_rename_bookmark',
      input: {
        requestId: crypto.randomUUID(), id: 'guide', title: '不应写入',
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
      }
    });
    await waiting;
    await application.setClientWrites(credentials.clientId, false);
    bookmarks.beforeGet = undefined;
    release();

    expect(await pending).toMatchObject({ ok: false });
    expect(await bookmarks.get('guide')).toMatchObject({ title: '原始标题' });
  });

  it('does not undo after write permission is disabled while undo checks browser state', async () => {
    const { application, bookmarks, pair } = await setup();
    const credentials = await pair(true);
    const renamed = await application.execute(credentials, {
      tool: 'siftmark_rename_bookmark', input: {
        requestId: crypto.randomUUID(), id: 'guide', title: 'AI 标题',
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
      }
    });
    if (!renamed.ok) throw new Error('Expected rename');
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    bookmarks.beforeGet = () => {
      started();
      return new Promise<void>(resolve => { release = resolve; });
    };
    const pending = application.execute(credentials, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: renamed.data.operationId }
    });
    await waiting;
    await application.setClientWrites(credentials.clientId, false);
    bookmarks.beforeGet = undefined;
    release();

    expect(await pending).toMatchObject({ ok: false });
    expect(await bookmarks.get('guide')).toMatchObject({ title: 'AI 标题' });
  });

  it('returns the expected snapshot needed for a safe subsequent edit', async () => {
    const { application, pair } = await setup();
    const credentials = await pair(true);

    expect(await application.execute(credentials, {
      tool: 'siftmark_get_bookmark', input: { id: 'guide' }
    })).toMatchObject({
      ok: true, data: {
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' },
        bookmark: { id: 'guide', tags: [] }
      }
    });
  });

  it('reports a persisted unfinished request as unknown after restart instead of executing it again', async () => {
    const { application, pair, database, bookmarks, reopen } = await setup();
    const credentials = await pair(true);
    const request = {
      tool: 'siftmark_save_bookmark',
      input: { requestId: crypto.randomUUID(), parentId: 'work', title: '中断窗口', url: 'https://example.com/once' }
    };
    expect(await application.execute(credentials, request)).toMatchObject({ ok: true });
    const id = `${credentials.clientId}:${request.input.requestId}`;
    await database.externalRequests.update(id, { state: 'pending', result: undefined, operationId: undefined });
    const restarted = reopen();

    expect(await restarted.recentWrites()).toMatchObject([{ state: 'outcome_unknown' }]);
    expect(await restarted.execute(credentials, {
      tool: 'siftmark_get_request', input: { requestId: request.input.requestId }
    })).toMatchObject({ ok: true, data: { state: 'outcome_unknown' } });
    expect(await restarted.execute(credentials, request))
      .toMatchObject({ ok: false, error: { code: 'outcome_unknown' } });
    expect(bookmarks.created).toBe(1);
  });

  it('does not overwrite a private note edited concurrently with tag updates', async () => {
    const { application, metadata, database, pair } = await setup();
    await metadata.put({
      bookmarkId: 'guide', tags: ['原标签'], summary: '', note: '原笔记',
      confidence: 'unknown', reason: '', health: 'unchecked', updatedAt: 1
    });
    const credentials = await pair(true);
    let edit: Promise<unknown> | undefined;
    database.bookmarkMetadata.hook('reading', row => {
      if (!edit) {
        // 用真实独立数据库事务模拟另一窗口编辑，不能把内部命令替换成 mock。
        edit = Dexie.ignoreTransaction(() =>
          database.bookmarkMetadata.update('guide', { note: '刚刚手工编辑的笔记', updatedAt: 2 }));
      }
      return row;
    });
    expect(await application.execute(credentials, {
      tool: 'siftmark_set_tags', input: {
        requestId: crypto.randomUUID(), id: 'guide', tags: ['新标签'], expectedTags: ['原标签'],
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
      }
    })).toMatchObject({ ok: true });
    await edit;

    expect(await metadata.get('guide')).toMatchObject({ tags: ['新标签'], note: '刚刚手工编辑的笔记' });
  });

  it('does not remove first-time metadata when write permission is revoked during undo', async () => {
    const { application, metadata, database, pair, reads } = await setup();
    const credentials = await pair(true);
    const tagged = await application.execute(credentials, {
      tool: 'siftmark_set_tags', input: {
        requestId: crypto.randomUUID(), id: 'guide', tags: ['保留标签'], expectedTags: [],
        expected: { parentId: 'work', index: 1, title: '原始标题', url: 'https://example.com/guide' }
      }
    });
    if (!tagged.ok) throw new Error('Expected tags');
    let installed = false;
    database.bookmarkMetadata.hook('reading', value => {
      if (!installed) {
        installed = true;
        reads.beforeStorageGet = async () => {
          reads.beforeStorageGet = undefined;
          await application.setClientWrites(credentials.clientId, false);
        };
      }
      return value;
    });
    expect(await application.execute(credentials, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: tagged.data.operationId }
    })).toMatchObject({ ok: false });
    expect(await metadata.get('guide')).toMatchObject({ tags: ['保留标签'] });
  });

  it('does not delete a created bookmark after another client adds tags', async () => {
    const { application, bookmarks, metadata, pair } = await setup();
    const creator = await pair(true);
    const editor = await pair(true);
    const saved = await application.execute(creator, {
      tool: 'siftmark_save_bookmark', input: {
        requestId: crypto.randomUUID(), parentId: 'work', title: '共同维护的收藏',
        url: 'https://example.com/shared'
      }
    });
    if (!saved.ok) throw new Error('Expected save');
    const details = await application.execute(editor, {
      tool: 'siftmark_get_bookmark', input: { id: saved.data.bookmarkId }
    });
    if (!details.ok) throw new Error('Expected bookmark details');
    expect(await application.execute(editor, {
      tool: 'siftmark_set_tags', input: {
        requestId: crypto.randomUUID(), id: saved.data.bookmarkId,
        tags: ['其他客户端添加的标签'], expectedTags: [], expected: details.data.expected
      }
    })).toMatchObject({ ok: true });

    expect(await application.execute(creator, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: saved.data.operationId }
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await bookmarks.get(String(saved.data.bookmarkId))).not.toBeNull();
    expect(await metadata.get(String(saved.data.bookmarkId)))
      .toMatchObject({ tags: ['其他客户端添加的标签'] });
  });
});
