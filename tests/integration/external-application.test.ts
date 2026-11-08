import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalApplicationService } from '../../src/external/application-service';
import type { BookmarkNode } from '../../src/bookmarks/types';
import type { BookmarkMetadata } from '../../src/storage/types';

function setup() {
  const values: Record<string, unknown> = {};
  const reads: { beforeLoad?: () => Promise<void> } = {};
  const library: { nodes: BookmarkNode[]; metadata: BookmarkMetadata[] } = {
    nodes: [
      { id: 'root', parentId: '', index: 0, title: '所有收藏' },
      { id: 'work', parentId: 'root', index: 0, title: '工作' },
      { id: 'private', parentId: 'root', index: 1, title: '私人' },
      { id: 'guide', parentId: 'work', index: 0, title: 'TypeScript 指南', url: 'https://example.com/guide' },
      { id: 'secret', parentId: 'private', index: 0, title: '私人医疗记录', url: 'https://example.com/medical' }
    ],
    metadata: []
  };
  const reopen = () => new ExternalApplicationService({
    storage: {
      get: async (key: string) => ({ [key]: values[key] }),
      set: async (items: Record<string, unknown>) => { Object.assign(values, items); }
    },
    loadLibrary: async () => {
      await reads.beforeLoad?.();
      return structuredClone(library);
    }
  });
  return { application: reopen(), library, reopen, reads };
}

describe('external application', () => {
  beforeEach(() => vi.stubGlobal('crypto', webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it('rejects an unpaired client without revealing bookmark content', async () => {
    const { application } = setup();

    expect(await application.execute({
      instanceId: 'unknown',
      clientId: 'unknown',
      token: 'unknown'
    }, { tool: 'siftmark_search', input: { text: '' } })).toEqual({
      ok: false,
      error: { code: 'unauthorized', message: '客户端未配对或授权已撤销' }
    });
  });

  it('pairs a read-only client and searches only its allowed folders', async () => {
    const { application } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({
      name: '桌面 AI',
      folderIds: ['work'],
      includeNotes: false
    });

    const result = await application.execute(credentials, {
      tool: 'siftmark_search', input: { text: '' }
    });

    expect(result).toMatchObject({
      ok: true,
      data: {
        mode: 'local',
        results: [{
          id: 'guide',
          title: 'TypeScript 指南',
          url: 'https://example.com/guide',
          folderId: 'work',
          folderPath: '工作',
          contentCoverage: 'metadata'
        }]
      }
    });
    expect(JSON.stringify(result)).not.toContain('医疗');
    expect(JSON.stringify(result)).not.toContain('所有收藏');
  });

  it('reads an allowed bookmark without exposing private notes or outside objects', async () => {
    const { application, library } = setup();
    library.metadata.push({
      bookmarkId: 'guide', summary: '类型系统入门', tags: ['开发'], note: '私人记事钥匙',
      confidence: 'high', reason: '内部推理', health: 'healthy', updatedAt: 100
    });
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: false });

    expect(await application.execute(credentials, {
      tool: 'siftmark_get_bookmark', input: { id: 'guide' }
    })).toEqual({
      ok: true,
      data: { bookmark: {
        id: 'guide', title: 'TypeScript 指南', url: 'https://example.com/guide',
        folderId: 'work', folderPath: '工作', tags: ['开发'], summary: '类型系统入门',
        contentCoverage: 'metadata'
      } }
    });
    expect(await application.execute(credentials, {
      tool: 'siftmark_search', input: { text: '私人记事钥匙' }
    })).toMatchObject({ ok: true, data: { results: [] } });
    const outside = await application.execute(credentials, {
      tool: 'siftmark_get_bookmark', input: { id: 'secret' }
    });
    expect(outside).toEqual(await application.execute(credentials, {
      tool: 'siftmark_get_bookmark', input: { id: 'missing' }
    }));
    expect(outside).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('persists per-client authorization and revokes it across application restarts', async () => {
    const { application, reopen } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const first = await application.pair({ name: '第一个 AI', folderIds: ['work'], includeNotes: false });
    const second = await application.pair({ name: '第二个 AI', folderIds: ['private'], includeNotes: false });
    const restarted = reopen();

    expect(await restarted.execute(first, { tool: 'siftmark_search', input: { text: '' } }))
      .toMatchObject({ ok: true });
    await restarted.revoke(first.clientId);

    expect(await application.execute(first, { tool: 'siftmark_search', input: { text: '' } }))
      .toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(await application.execute(second, { tool: 'siftmark_search', input: { text: '' } }))
      .toMatchObject({ ok: true, data: { results: [{ id: 'secret' }] } });
    const status = await restarted.status();
    expect(status.clients.map(client => client.id)).toEqual([second.clientId]);
    expect(JSON.stringify(status)).not.toContain(second.token);
    expect(JSON.stringify(status)).not.toContain('tokenHash');
    await restarted.configure({ enabled: false, profileName: '工作浏览器' });
    expect(await application.execute(second, { tool: 'siftmark_search', input: { text: '' } }))
      .toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('paginates visible folder contents and binds cursors to the client and current library', async () => {
    const { application, library } = setup();
    library.nodes.push({ id: 'second', parentId: 'work', index: 1, title: '第二份指南', url: 'https://example.com/second' });
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const firstClient = await application.pair({ name: 'AI 1', folderIds: ['work'], includeNotes: false });
    const secondClient = await application.pair({ name: 'AI 2', folderIds: ['work'], includeNotes: false });

    expect(await application.execute(firstClient, {
      tool: 'siftmark_list_folder', input: {}
    })).toMatchObject({
      ok: true, data: { items: [{ id: 'work', title: '工作', kind: 'folder' }], nextCursor: null }
    });
    const first = await application.execute(firstClient, {
      tool: 'siftmark_list_folder', input: { id: 'work', limit: 1 }
    });
    expect(first).toMatchObject({ ok: true, data: { items: [{ id: 'guide' }], nextCursor: expect.any(String) } });
    if (!first.ok) throw new Error('Expected a folder page');
    const input = { id: 'work', limit: 1, cursor: first.data.nextCursor };
    expect(await application.execute(firstClient, { tool: 'siftmark_list_folder', input }))
      .toMatchObject({ ok: true, data: { items: [{ id: 'second' }], nextCursor: null } });
    expect(await application.execute(secondClient, { tool: 'siftmark_list_folder', input }))
      .toMatchObject({ ok: false, error: { code: 'invalid_cursor' } });

    library.nodes.find(node => node.id === 'second')!.parentId = 'private';
    expect(await application.execute(firstClient, { tool: 'siftmark_list_folder', input }))
      .toMatchObject({ ok: false, error: { code: 'invalid_cursor' } });
    expect(await application.execute(firstClient, {
      tool: 'siftmark_get_bookmark', input: { id: 'second' }
    })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('paginates search results without allowing a cursor to change the query', async () => {
    const { application, library } = setup();
    library.nodes.push({ id: 'second', parentId: 'work', index: 1, title: 'TypeScript 入门', url: 'https://example.com/second' });
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: false });
    const first = await application.execute(credentials, {
      tool: 'siftmark_search', input: { text: 'TypeScript', limit: 1, folderId: 'work' }
    });
    expect(first).toMatchObject({ ok: true, data: { results: [expect.any(Object)], nextCursor: expect.any(String) } });
    if (!first.ok) throw new Error('Expected a search page');
    const second = await application.execute(credentials, {
      tool: 'siftmark_search',
      input: { text: 'TypeScript', limit: 1, folderId: 'work', cursor: first.data.nextCursor }
    });
    expect(second).toMatchObject({ ok: true, data: { nextCursor: null } });
    if (!second.ok) throw new Error('Expected the next search page');
    expect(second.data.results).not.toEqual(first.data.results);
    expect(await application.execute(credentials, {
      tool: 'siftmark_search',
      input: { text: '其他', limit: 1, folderId: 'work', cursor: first.data.nextCursor }
    })).toMatchObject({ ok: false, error: { code: 'invalid_cursor' } });
  });

  it('does not release an in-flight search after its client is revoked', async () => {
    const { application, reads } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: false });
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const started = new Promise<void>(resolve => { readStarted = resolve; });
    reads.beforeLoad = () => {
      readStarted();
      return new Promise<void>(resolve => { releaseRead = resolve; });
    };

    const pending = application.execute(credentials, { tool: 'siftmark_search', input: { text: '' } });
    await started;
    await application.revoke(credentials.clientId);
    releaseRead();

    expect(await pending).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('reports only the paired browser and client in connection status', async () => {
    const { application } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({ name: '桌面 AI', folderIds: ['work'], includeNotes: false });
    await application.pair({ name: '其他私人客户端', folderIds: ['private'], includeNotes: true });

    expect(await application.execute(credentials, { tool: 'siftmark_status', input: {} })).toEqual({
      ok: true,
      data: {
        instanceId: credentials.instanceId,
        profileName: '工作浏览器',
        clientName: '桌面 AI',
        protocolVersion: 1,
        capabilities: ['metadata_search', 'bookmark_details', 'folder_listing'],
        readOnly: true
      }
    });
  });

  it('keeps both authorizations when two clients are paired concurrently', async () => {
    const { application } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await Promise.all(['AI 1', 'AI 2'].map(name =>
      application.pair({ name, folderIds: ['work'], includeNotes: false })));

    expect((await application.status()).clients.map(client => client.name)).toEqual(['AI 1', 'AI 2']);
    for (const credential of credentials) {
      expect(await application.execute(credential, { tool: 'siftmark_status', input: {} }))
        .toMatchObject({ ok: true });
    }
  });
});
