// @vitest-environment node
import 'fake-indexeddb/auto';
import { liveQuery } from 'dexie';
import { afterEach, expect, it, vi } from 'vitest';
import { privateValues as store } from '../../src/recall/private-store';
import { SUMMARY_RETENTION_MS } from '../../src/recall/retention';
import {
  clearSummaries, getSummaries, getSummarySettings, installSummaryWorker, saveSummarySettings
} from '../../src/recall/summaries';
import { setHistory } from '../../src/recall/settings';

const url = 'https://demo.test/article';
const other = 'https://other.test/guide';
const visit = { visitId: '4', visitTime: 42, isLocal: true };
const row = (url: string) => ({
  url, summary: '用途', capturedAt: Date.now(), visitId: visit.visitId, visitedAt: visit.visitTime
});
const enabled = { enabled: true, excludedDomains: ['skip.test'] };
function setup() {
  const event = () => ({ addListener: vi.fn(), hasListener: () => false });
  const onVisitRemoved = event();
  const onActivated = event();
  const onRemoved = event();
  const onAlarm = event();
  const tab = { active: true, url, status: 'complete', windowId: 1, incognito: false };
  const executeScript = vi.fn(async () => [{ result: '用途' }]);
  const getVisits = vi.fn(async () => [visit]);
  let allowed = true;
  vi.stubGlobal('chrome', {
    permissions: {
      contains: async () => allowed,
      getAll: async () => ({ origins: ['http://*/*', 'https://*/*'] }),
      remove: async (grant: chrome.permissions.Permissions) => {
        if (grant.permissions?.includes('history')) allowed = false;
        return true;
      },
      onRemoved, onAdded: event()
    },
    tabs: { get: async () => tab, onActivated, onUpdated: event() },
    windows: { get: async () => ({ focused: true, type: 'normal' }), onFocusChanged: event() },
    scripting: { executeScript },
    history: { getVisits, onVisitRemoved },
    alarms: { onAlarm, create: vi.fn(), get: vi.fn() }
  });
  installSummaryWorker();
  return {
    getVisits, tab, executeScript,
    remove: (allHistory: boolean, urls?: string[]) => onVisitRemoved.addListener.mock.calls[0]![0]({ allHistory, urls }),
    activate: () => onActivated.addListener.mock.calls[0]![0]({ tabId: 2 }),
    revoke: (site = 'https://*/*') => onRemoved.addListener.mock.calls[0]![0]({ origins: [site] }),
    revokeHistory: () => onRemoved.addListener.mock.calls[0]![0]({ permissions: ['history'] }),
    expire: () => onAlarm.addListener.mock.calls[0]![0]({ name: 'siftmark-summary-expiry' })
  };
}

it('releases broad site access when history is revoked outside the extension', async () => {
  const api = setup();
  const remove = vi.spyOn(chrome.permissions, 'remove');
  await saveSummarySettings(enabled);
  await store.put(row(url), 'page:' + url);
  api.revokeHistory();
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] }));
  expect(await store.get('page:' + url)).toBeUndefined();
  expect(await getSummarySettings()).toEqual({ ...enabled, enabled: false });
});

it.each(['http', 'https'])('releases the other protocol after losing %s access', async scheme => {
  const api = setup();
  const remaining = scheme === 'http' ? 'https://*/*' : 'http://*/*';
  vi.spyOn(chrome.permissions, 'getAll').mockImplementation(async () => ({ origins: [remaining, 'https://model.test/*'] }));
  const remove = vi.spyOn(chrome.permissions, 'remove');
  await saveSummarySettings(enabled);
  api.revoke(`${scheme}://*/*`);
  await vi.waitFor(() => expect(remove.mock.calls).toEqual([[{ origins: [remaining] }]]));
  expect(await getSummarySettings()).toEqual({ ...enabled, enabled: false });
});

it('removes revoked sites even when Chrome still reports broad site access', async () => {
  const api = setup();
  await saveSummarySettings(enabled);
  const subdomain = 'https://wiki.demo.test/page';
  await store.bulkPut([row(url), row(other), row(subdomain)], ['page:' + url, 'page:' + other, 'page:' + subdomain]);
  api.revoke('https://*.demo.test/*');
  await vi.waitFor(async () => expect(await getSummaries()).toEqual({ [other]: '用途' }));
  await saveSummarySettings(enabled);
  expect(await getSummaries()).toEqual({ [other]: '用途' });
});
afterEach(async () => {
  await store.clear();
  vi.unstubAllGlobals();
});

it('requires an opt-in and a normal local visit, then invalidates pending injection on clear', async () => {
  const api = setup();
  api.activate();
  await saveSummarySettings(enabled);
  api.tab.incognito = true;
  api.activate();
  await getSummarySettings();
  api.tab.incognito = false;
  let resolve!: (result: { result: string }[]) => void;
  api.executeScript.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  api.activate();
  await vi.waitFor(() => expect(api.executeScript).toHaveBeenCalledTimes(1));
  expect(api.executeScript.mock.calls[0]).toEqual([expect.objectContaining({ args: [url, 10_000], world: 'ISOLATED' })]);
  await clearSummaries();
  resolve([{ result: '已失效' }]);
  await vi.waitFor(() => expect(api.getVisits.mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(await getSummaries()).toEqual({});
  api.activate();
  await vi.waitFor(async () => expect(await getSummaries()).toEqual({ [url]: '用途' }));
  await saveSummarySettings({ enabled: true, excludedDomains: ['demo.test'] });
  expect(await store.get('page:' + url)).toBeUndefined();
});

it('deletes by URL, on full history clear, on permission removal and on disabling', async () => {
  const api = setup();
  await saveSummarySettings(enabled);
  const seed = () => store.bulkPut([row(url), row(other)], ['page:' + url, 'page:' + other]);
  await seed();
  api.remove(false, [url]);
  await vi.waitFor(async () => expect(await getSummaries()).toEqual({ [other]: '用途' }));
  api.remove(true);
  await vi.waitFor(async () => expect(await store.get('page:' + other)).toBeUndefined());
  await seed();
  api.revoke();
  await vi.waitFor(async () => expect(await getSummarySettings()).toEqual({ ...enabled, enabled: false }));
  expect(await store.get('page:' + url)).toBeUndefined();
  await saveSummarySettings(enabled);
  await seed();
  await saveSummarySettings({ ...enabled, enabled: false });
  expect(await store.get('page:' + other)).toBeUndefined();
  await saveSummarySettings(enabled);
  await seed();
  await setHistory(false);
  expect(await store.get('page:' + other)).toBeUndefined();
  expect(await store.get('summary-settings')).toMatchObject({ enabled: false });
});

it('never returns expired or unmatched visit IDs from a live query and prunes them on wake', async () => {
  const api = setup();
  await saveSummarySettings(enabled);
  await store.put({ ...row(url), capturedAt: Date.now() - SUMMARY_RETENTION_MS }, 'page:' + url);
  await store.put({ ...row(other), visitId: 'wrong' }, 'page:' + other);
  const result = await new Promise((resolve, reject) => {
    const subscription = liveQuery(getSummaries).subscribe({
      next(values) { subscription.unsubscribe(); resolve(values); }, error: reject
    });
  });
  expect(result).toEqual({});
  api.expire();
  await vi.waitFor(async () => expect(await store.count()).toBe(1));
  await store.put(row(url), 'page:' + url);
  api.getVisits.mockResolvedValue([{ ...visit, isLocal: false }]);
  expect(await getSummaries()).toEqual({});
});
