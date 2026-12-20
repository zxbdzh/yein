import { liveQuery } from 'dexie';
import { isWebUrl, readBookmarks, readSavedPurposes } from './bookmarks';
import { hasHistoryPermission, readLocalHistory } from './history';
import type { Library, RecallPage } from './types';

export function watchLibrary(emit: (library: Library) => void): () => void {
  let disposed = false;
  let generation = 0;
  let historyGeneration = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let bookmarks: RecallPage[] = [];
  let purposes: ReadonlyMap<string, string> | undefined;
  let tabs: chrome.tabs.Tab[] = [];
  const history = new Map<string, RecallPage>();
  let activeTabId: number | undefined;
  let historyLoading = false;
  let boundHistory: typeof chrome.history | undefined;
  let warning = '';

  function publish() {
    if (disposed) return;
    const merged = new Map(history);
    // 每次从仍可用的来源合并标题。撤权后即使书签仍在，也不沿用历史里的名称。
    function merge(page: RecallPage) {
      const previous = merged.get(page.url);
      if (!previous) {
        merged.set(page.url, page);
        return;
      }
      const title = previous.bookmarked ? previous.title : page.title;
      const otherTitles = new Set([...(previous.otherTitles ?? []), previous.title, page.title]);
      otherTitles.delete(title);
      // 同一网址的两条书签各写了用途时都留着：后来的那条显示，之前的那条仍可搜索。
      const otherPurposes = new Set([...(previous.otherPurposes ?? []), ...(page.otherPurposes ?? [])]);
      if (previous.hasSavedPurpose && page.hasSavedPurpose && previous.purpose && previous.purpose !== page.purpose) {
        otherPurposes.add(previous.purpose);
      }
      if (page.purpose) otherPurposes.delete(page.purpose);
      merged.set(page.url, {
        ...previous, ...page, title, otherTitles: [...otherTitles],
        ...(otherPurposes.size ? { otherPurposes: [...otherPurposes] } : {}),
        // 同址旧书签可能只有自动简介，不能让它覆盖手写用途却沿用手写标记。
        ...(previous.hasSavedPurpose && !page.hasSavedPurpose ? { purpose: previous.purpose } : {}),
        bookmarked: previous.bookmarked || page.bookmarked,
        history: previous.history || page.history,
        lastSeen: Math.max(previous.lastSeen ?? 0, page.lastSeen ?? 0) || undefined
      });
    }
    for (const page of bookmarks) merge(page);
    for (const tab of tabs) {
      merge({
        url: tab.url!, title: tab.title || tab.url!, tabId: tab.id, windowId: tab.windowId,
        history: false, bookmarked: false, lastSeen: tab.lastAccessed
      });
    }
    emit({ pages: [...merged.values()], activeTabId, historyEnabled: !!boundHistory, historyLoading, warning });
  }

  async function refreshHistory() {
    const id = ++historyGeneration;
    const active = () => !disposed && id === historyGeneration;
    const granted = await hasHistoryPermission();
    if (!active()) return;
    if (!granted) return unbindHistory();
    if (!boundHistory) {
      boundHistory = chrome.history;
      boundHistory.onVisitRemoved.addListener(onHistoryRemoved);
      boundHistory.onVisited.addListener(scheduleHistory);
    }
    historyLoading = true;
    publish();
    try {
      await readLocalHistory(pages => {
        for (const page of pages) history.set(page.url, page);
        publish();
      }, active);
    } catch {
      if (active()) warning = '历史读取不完整';
    }
    if (!active()) return;
    historyLoading = false;
    publish();
  }

  function scheduleHistory() {
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => void refreshHistory(), 150);
  }

  function onHistoryRemoved(removed: chrome.history.RemovedResult) {
    ++historyGeneration;
    clearTimeout(historyTimer);
    historyLoading = false;
    if (removed.allHistory || !removed.urls) history.clear();
    else {
      const deleted = new Set(removed.urls);
      for (const url of deleted) history.delete(url);
      for (const [url, page] of history) {
        if (page.referrer && deleted.has(page.referrer)) history.set(url, { ...page, referrer: undefined });
      }
      scheduleHistory();
    }
    publish();
  }

  function unbindHistory() {
    ++historyGeneration;
    clearTimeout(historyTimer);
    boundHistory?.onVisitRemoved.removeListener(onHistoryRemoved);
    boundHistory?.onVisited.removeListener(scheduleHistory);
    boundHistory = undefined;
    history.clear();
    historyLoading = false;
    warning = '';
    publish();
  }

  function refreshBase() {
    const id = ++generation;
    // 某一来源暂不可用时，另一来源仍能先返回。
    void Promise.all([
      chrome.tabs.query({ windowType: 'normal' }),
      chrome.tabs.query({ active: true, lastFocusedWindow: true })
    ]).then(([all, current]) => {
      if (disposed || generation !== id) return;
      activeTabId = current[0]?.id;
      tabs = all.filter(tab => tab.id !== undefined && tab.url && isWebUrl(tab.url)
        && !tab.incognito && !tab.pendingUrl)
        .sort((a, b) => Number(a.id === activeTabId) - Number(b.id === activeTabId)
          || (a.lastAccessed ?? 0) - (b.lastAccessed ?? 0));
      publish();
    }).catch(() => {
      if (generation === id) { tabs = []; warning = '标签页暂不可用'; publish(); }
    });
    void readBookmarks(purposes).then(pages => {
      if (disposed || generation !== id) return;
      bookmarks = pages;
      publish();
    }).catch(() => {
      if (generation === id) { bookmarks = []; warning = '书签暂不可用'; publish(); }
    });
  }

  function onPermissionRemoved(grant: chrome.permissions.Permissions) {
    if (grant.permissions?.includes('history')) unbindHistory();
  }
  function onPermissionAdded(grant: chrome.permissions.Permissions) {
    if (grant.permissions?.includes('history')) void refreshHistory();
  }

  const scheduleBase = (): void => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refreshBase();
    }, 50);
  };

  const purposeSubscription = liveQuery(readSavedPurposes).subscribe({
    next(values) {
      if (purposes || values.size) scheduleBase();
      purposes = values;
    },
    error: () => { purposes = undefined; }
  });
  publish();
  void refreshBase();
  void refreshHistory();
  chrome.permissions.onRemoved.addListener(onPermissionRemoved);
  chrome.permissions.onAdded.addListener(onPermissionAdded);
  chrome.bookmarks.onCreated.addListener(scheduleBase);
  chrome.bookmarks.onChanged.addListener(scheduleBase);
  chrome.bookmarks.onRemoved.addListener(scheduleBase);
  chrome.bookmarks.onMoved.addListener(scheduleBase);
  chrome.tabs.onCreated.addListener(scheduleBase);
  chrome.tabs.onUpdated.addListener(scheduleBase);
  chrome.tabs.onRemoved.addListener(scheduleBase);
  chrome.tabs.onActivated.addListener(scheduleBase);

  return () => {
    disposed = true;
    purposeSubscription.unsubscribe();
    ++generation;
    ++historyGeneration;
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    if (historyTimer !== undefined) clearTimeout(historyTimer);
    unbindHistory();
    // 当前 @types/chrome 对这两个标准事件只声明了 addListener。
    type PermissionEvent = chrome.events.Event<typeof onPermissionRemoved>;
    (chrome.permissions.onRemoved as PermissionEvent).removeListener(onPermissionRemoved);
    (chrome.permissions.onAdded as PermissionEvent).removeListener(onPermissionAdded);
    chrome.bookmarks.onCreated.removeListener(scheduleBase);
    chrome.bookmarks.onChanged.removeListener(scheduleBase);
    chrome.bookmarks.onRemoved.removeListener(scheduleBase);
    chrome.bookmarks.onMoved.removeListener(scheduleBase);
    chrome.tabs.onCreated.removeListener(scheduleBase);
    chrome.tabs.onUpdated.removeListener(scheduleBase);
    chrome.tabs.onRemoved.removeListener(scheduleBase);
    chrome.tabs.onActivated.removeListener(scheduleBase);
  };
}

export async function openPage(page: RecallPage, forceNew = false): Promise<void> {
  if (!isWebUrl(page.url)) throw new Error('只能打开普通网页');
  if (!forceNew) {
    const matches = (tab: chrome.tabs.Tab) => !tab.incognito && !tab.pendingUrl && tab.url === page.url;
    const candidates = (await chrome.tabs.query({ windowType: 'normal' })).filter(matches);
    candidates.sort((a, b) => Number(b.id === page.tabId) - Number(a.id === page.tabId));
    for (const tab of candidates) {
      if (tab.id === undefined) continue;
      try {
        const current = await chrome.tabs.get(tab.id);
        if (!matches(current) || current.windowId !== tab.windowId) continue;
        // 切换窗口会让弹窗销毁，先激活标签再把窗口带回前台。
        await chrome.tabs.update(tab.id, { active: true });
      } catch {
        continue;
      }
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    }
  }
  await chrome.tabs.create({ url: page.url, active: true });
}
