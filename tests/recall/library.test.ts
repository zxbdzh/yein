// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { openPage, watchLibrary } from '../../src/recall/library';
import { search } from '../../src/recall/search';
import { savedPurposeKey } from '../../src/recall/bookmarks';
import { privateValues } from '../../src/recall/private-store';
import type { Library } from '../../src/recall/types';

function event<T>() {
  const listeners = new Set<(arg: T) => void>();
  return {
    addListener: (fn: (arg: T) => void) => listeners.add(fn),
    removeListener: (fn: (arg: T) => void) => listeners.delete(fn),
    fire: (value: T) => listeners.forEach(fn => fn(value))
  };
}

const url = 'https://demo.test/item?q=1#part';
const origin = 'https://demo.test/start';
const tab = { id: 7, windowId: 2, title: '原标签标题', url, lastAccessed: 300 };
const target = { ...tab, tabId: 7, bookmarked: true, history: false };
function setup(granted = true) {
  const idle = event<{ permissions: string[] }>();
  const onRemoved = event<{ permissions: string[] }>();
  const onVisitRemoved = event<{ allHistory: boolean; urls?: string[] }>();
  const current = { id: 3, windowId: 1, active: true, url: 'https://demo.test/home' };
  const tabs = {
    query: vi.fn(async (q: { active?: boolean }) => q.active ? [current] : [
      current, tab, { ...tab, id: 8, url: origin, incognito: true },
      { ...tab, id: 10, url: 'chrome://settings/' },
      { ...tab, id: 11, url: url + '2', pendingUrl: origin }
    ]),
    get: vi.fn(async () => tab), update: vi.fn(), create: vi.fn(),
    onUpdated: idle, onActivated: idle, onCreated: idle, onRemoved: idle
  };
  const windows = { update: vi.fn() };
  const history = {
    onVisited: idle, onVisitRemoved,
    search: vi.fn(async () => [url, origin, url + '2', url + '3'].map((url, id) => ({
      url, id: String(id), title: '历史私有名称' + id, lastVisitTime: 900
    }))),
    getVisits: vi.fn(async ({ url: link }: { url: string }) => [
      { isLocal: false, visitId: '8', visitTime: 900, referringVisitId: '0' },
      { isLocal: link === url || link === origin ? true : undefined, visitId: link === origin ? '1' : '2',
        visitTime: 500, referringVisitId: link === url ? '1' : '0' }
    ])
  };
  const permissions = { onRemoved, onAdded: idle, contains: vi.fn(async () => granted) };
  const bookmarks = {
    getTree: async () => [{ children: [{ title: '我的名称', url, id: '1' }, { title: '同址', url, id: '2' },
      { title: '不同参数', url: url.replace('q=1', 'q=2'), id: '3' }] }],
    onChanged: idle, onMoved: idle, onCreated: idle, onRemoved: idle
  };
  vi.stubGlobal('chrome', { history, permissions, bookmarks, windows, tabs });
  return { history, permissions, windows, tabs };
}

afterEach(() => vi.unstubAllGlobals());

it('merges exact URLs, counts local visits only and strips deleted leads and revoked aliases', async () => {
  const { history, permissions } = setup();
  let state!: Library;
  const stop = watchLibrary(value => { state = value; });
  try {
    await vi.waitFor(() => expect(state?.pages.find(p => p.url === url)).toMatchObject({
      tabId: 7, title: '我的名称', history: true, bookmarked: true,
      visitCount: 1, lastSeen: 500, referrer: origin
    }));
    expect(history.search).toHaveBeenCalledWith(expect.objectContaining({ startTime: 0 }));
    expect(state.pages).toHaveLength(4);
    expect(search(state, '', 'all').map(p => p.url)).toEqual([url]);
    for (const text of ['同址', '历史私有名称0', '原标签标题']) {
      expect(search(state, text, 'all').map(p => p.url)).toEqual([url]);
    }
    history.onVisitRemoved.fire({ allHistory: false, urls: [origin] });
    expect(state.pages.some(p => p.referrer || p.url === origin)).toBe(false);
    permissions.onRemoved.fire({ permissions: ['history'] });
    expect(state.historyEnabled).toBe(false);
    expect(search(state, '历史私有名称', 'all')).toEqual([]);
    expect(state.pages.find(p => p.url === url)).toMatchObject({ tabId: 7, history: false, lastSeen: 300 });
  } finally { stop(); }
});

it('does not call history without access and ignores an in-flight response after revocation', async () => {
  const { history, permissions } = setup(false);
  let state!: Library;
  const stop = watchLibrary(value => { state = value; });
  try {
    await vi.waitFor(() => expect(state?.pages).toHaveLength(3));
    expect(history.search).not.toHaveBeenCalled();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const snapshot = await history.search();
    history.search.mockImplementationOnce(async () => { await pending; return snapshot; });
    permissions.contains.mockResolvedValue(true);
    permissions.onAdded.fire({ permissions: ['history'] });
    await vi.waitFor(() => expect(state.historyLoading).toBe(true));
    permissions.onRemoved.fire({ permissions: ['history'] });
    finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(history.getVisits).not.toHaveBeenCalled();
    expect(state.historyEnabled).toBe(false);
  } finally { stop(); }
});

it('activates the original tab before its window and opens fresh if navigation is pending or forced', async () => {
  const { tabs, windows } = setup();
  await openPage(target);
  expect(tabs.update).toHaveBeenCalledWith(7, { active: true });
  expect(windows.update).toHaveBeenCalledWith(2, { focused: true });
  expect(tabs.update.mock.invocationCallOrder[0]!).toBeLessThan(windows.update.mock.invocationCallOrder[0]!);
  expect(tabs.create).not.toHaveBeenCalled();
  tabs.get.mockResolvedValueOnce({ ...tab, url: url + '2' });
  await openPage(target);
  await openPage(target, true);
  expect(tabs.update).toHaveBeenCalledTimes(1);
  expect(tabs.create).toHaveBeenCalledTimes(2);
  expect(tabs.create).toHaveBeenCalledWith({ url, active: true });
  await expect(openPage({ ...target, url: 'javascript:void(0)' })).rejects.toThrow();
});

it('keeps the purpose written on each of two bookmarks sharing a URL', async () => {
  await privateValues.bulkPut(['客户演示', '离线批量处理'], [savedPurposeKey('1', url), savedPurposeKey('2', url)]);
  setup();
  let state!: Library;
  const stop = watchLibrary(value => { state = value; });
  try {
    await vi.waitFor(() => expect(state?.pages.find(p => p.url === url)).toMatchObject({
      purpose: '离线批量处理', otherPurposes: ['客户演示']
    }));
    expect(search(state, '客户演示', 'all').map(p => p.url)).toEqual([url]);
  } finally { stop(); await privateValues.clear(); }
});
