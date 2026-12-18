import { privateValues as store } from './private-store';
import { pageAccess, releasePageAccess } from './page-access';
import { captureAfterForegroundDwell, isSummaryUrlAllowed } from './capture';
import { isLocalVisit } from './history';
import { isSummaryExpired, isSummaryRecord, normalizeExcludedDomain, SUMMARY_RETENTION_MS, type SummaryRecord } from './retention';
import type { SummarySettings } from './types';

const settingsKey = 'summary-settings';
const prefix = 'page:';
const expiryAlarm = 'siftmark-summary-expiry';
const records = () => store.where(':id').startsWith(prefix);

type StoredSettings = SummarySettings & { revision: number };
export async function readSummarySettings(): Promise<StoredSettings> {
  const settings = await store.get(settingsKey) as StoredSettings | undefined;
  return settings ?? { enabled: false, excludedDomains: [], revision: 0 };
}

async function canTrack(): Promise<boolean> {
  return Boolean(chrome.history?.onVisitRemoved && chrome.history?.getVisits) &&
    chrome.permissions.contains({ permissions: ['history'], origins: pageAccess.origins }).catch(() => false);
}

export async function getSummarySettings(): Promise<SummarySettings> {
  const { enabled, excludedDomains } = await readSummarySettings();
  return { enabled: enabled && await canTrack(), excludedDomains };
}

// 关闭、清空和删除历史都让已经开始计时的采集失效。跨页面和后台用同一事务裁决写入。
async function changeSettings(next?: SummarySettings, removed?: { urls?: string[]; origins?: string[] }) {
  await store.db.transaction('rw', store, async () => {
    const old = await readSummarySettings();
    if (!next && !old.enabled && !await records().count()) return;
    await store.put({ ...(next ?? old), revision: old.revision + 1 }, settingsKey);
    if (removed?.origins) {
      const sites = removed.origins.map(origin => {
        const [scheme, host] = origin.split('://');
        return { scheme, host: host?.split('/')[0]?.toLowerCase() };
      });
      await records().filter(value => {
        if (!isSummaryRecord(value)) return true;
        const { hostname, protocol } = new URL(value.url);
        return sites.some(({ scheme, host }) => {
          if (!host || host === '*') return true;
          if (scheme !== '*' && scheme + ':' !== protocol) return false;
          return host.startsWith('*.')
            ? hostname === host.slice(2) || hostname.endsWith(host.slice(1))
            : hostname === host;
        });
      }).delete();
    } else if (removed?.urls) await store.bulkDelete(removed.urls.map(url => prefix + url));
    else if (!next?.enabled) await records().delete();
    else await records().filter(value => !isSummaryRecord(value) || !isSummaryUrlAllowed(value.url, next.excludedDomains)).delete();
  });
}

export async function saveSummarySettings(settings: SummarySettings) {
  const domains = settings.excludedDomains.map(normalizeExcludedDomain);
  if (domains.includes(null)) throw new Error('排除网站请填写域名，例如 example.com');
  if (settings.enabled && !await canTrack()) throw new Error('浏览器无法跟踪历史删除，未开启本机简述');
  await changeSettings({ enabled: settings.enabled, excludedDomains: [...new Set(domains as string[])] });
}

export async function clearSummaries() {
  await changeSettings();
}

async function stillLocal(record: SummaryRecord) {
  const visits = await chrome.history?.getVisits({ url: record.url }).catch(() => []) ?? [];
  return visits.some(visit => isLocalVisit(visit) && visit.visitId === record.visitId && visit.visitTime === record.visitedAt);
}

async function verifyRecords(settings: SummarySettings) {
  const values = await records().toArray();
  const result: Record<string, string> = {};
  const stale: SummaryRecord[] = [];
  for (let i = 0; i < values.length; i += 16) {
    await Promise.all(values.slice(i, i + 16).map(async item => {
      if (!isSummaryRecord(item)) return;
      if (isSummaryExpired(item) || !isSummaryUrlAllowed(item.url, settings.excludedDomains)
        || !await stillLocal(item)) stale.push(item);
      else result[item.url] = item.summary;
    }));
  }
  return { result, stale };
}

// Dexie 的 liveQuery 是只读事务，弹窗只过滤失效数据，由后台统一删除。
export async function getSummaries(): Promise<Record<string, string>> {
  const settings = await readSummarySettings();
  if (!settings.enabled || !await canTrack()) return {};
  const { result } = await verifyRecords(settings);
  return await canTrack() && (await readSummarySettings()).revision === settings.revision ? result : {};
}

async function prune() {
  const settings = await readSummarySettings();
  if (!settings.enabled) return;
  if (!await canTrack()) {
    await changeSettings({ ...settings, enabled: false });
    return;
  }
  // 时间段删除可能保留同网址的其他访问。保护核验期间刚更新的简述。
  const { stale } = await verifyRecords(settings);
  if (stale.length) await store.db.transaction('rw', store, async () => {
    const keys = stale.map(item => prefix + item.url);
    const current = await store.bulkGet(keys);
    await store.bulkDelete(keys.filter((_, index) => {
      const row = current[index];
      return isSummaryRecord(row) && row.visitId === stale[index]!.visitId &&
        row.capturedAt === stale[index]!.capturedAt;
    }));
  });
  const values = (await records().toArray()).filter(isSummaryRecord);
  if (values.length) {
    const oldest = values.reduce((min, row) => Math.min(min, row.capturedAt), Date.now());
    await chrome.alarms.create(expiryAlarm, { when: oldest + SUMMARY_RETENTION_MS });
  }
}

async function capture(tabId: number) {
  const settings = await readSummarySettings();
  if (!settings.enabled || !await canTrack()) return;
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url;
  if (!url || tab.incognito || !tab.active || tab.pendingUrl || tab.status !== 'complete' ||
    !isSummaryUrlAllowed(url, settings.excludedDomains)) return;
  const win = await chrome.windows.get(tab.windowId);
  if (win.incognito || win.type !== 'normal' || !win.focused) return;
  const visits = await chrome.history.getVisits({ url });
  const visit = visits.filter(isLocalVisit).sort((a, b) => (b.visitTime ?? 0) - (a.visitTime ?? 0))[0];
  if (!visit?.visitId || !visit.visitTime) return;
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: captureAfterForegroundDwell, args: [url, 10_000]
  });
  const summary = injection?.result;
  if (typeof summary !== 'string' || !summary || !await canTrack()) return;
  const record: SummaryRecord = {
    url, summary: summary.slice(0, 450), capturedAt: Date.now(), visitId: visit.visitId, visitedAt: visit.visitTime
  };
  const current = await chrome.tabs.get(tabId);
  if (!current.active || current.incognito || current.pendingUrl || current.url !== url || !await stillLocal(record)) return;
  if (!await chrome.alarms.get(expiryAlarm)) {
    await chrome.alarms.create(expiryAlarm, { when: record.capturedAt + SUMMARY_RETENTION_MS });
  }
  await store.db.transaction('rw', store, async () => {
    const latest = await readSummarySettings();
    if (latest.enabled && latest.revision === settings.revision) await store.put(record, prefix + url);
  });
}

export function installSummaryWorker(ready: Promise<void> = Promise.resolve()) {
  const pruneAfterStartup = () => ready.then(prune);
  function start(tabId: number) {
    // 关闭标签、跳转、受限页面和拒绝注入都直接放弃本次采集。
    void capture(tabId).catch(() => undefined);
  }
  function onRemoved(event: chrome.history.RemovedResult) {
    if (event.allHistory) void clearSummaries();
    else void changeSettings(undefined, { urls: event.urls ?? [] }).then(pruneAfterStartup);
  }
  function bindHistory() {
    const event = chrome.history?.onVisitRemoved;
    if (event && !event.hasListener(onRemoved)) event.addListener(onRemoved);
  }
  bindHistory();
  chrome.permissions.onAdded.addListener(bindHistory);
  chrome.permissions.onRemoved.addListener(grant => {
    const origins = grant.origins ?? [];
    if (grant.permissions?.includes('history') || origins.some(origin =>
      pageAccess.origins.includes(origin) || origin === '<all_urls>' || origin === '*://*/*')) {
      void readSummarySettings().then(async settings => {
        await changeSettings({ ...settings, enabled: false });
        // 从浏览器撤销历史权限时不会经过设置页，后台也要收回简述的访问权限。
        if (grant.permissions?.includes('history')) await releasePageAccess();
      });
    } else if (origins.length) {
      // 站点级撤权不一定会撤销整个通配权限，须同时作废该站点正在计时的采集。
      void changeSettings(undefined, { origins });
    }
  });
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === expiryAlarm) void pruneAfterStartup();
  });
  chrome.tabs.onActivated.addListener(info => start(info.tabId));
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (tab.active && (change.status === 'complete' || change.url)) start(tabId);
  });
  chrome.windows.onFocusChanged.addListener(windowId => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    void chrome.tabs.query({ active: true, windowId }).then(([tab]) => {
      if (tab?.id !== undefined) start(tab.id);
    }).catch(() => undefined);
  });
  void pruneAfterStartup();
}
