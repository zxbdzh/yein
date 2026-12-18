import { isWebUrl } from './bookmarks';
import type { RecallPage } from './types';

// Chrome 115 起这个标记只出现在 VisitItem，缺失或来自同步的访问均不能计入。
export function isLocalVisit(visit: chrome.history.VisitItem): boolean {
  return (visit as chrome.history.VisitItem & { isLocal?: boolean }).isLocal === true;
}

export async function hasHistoryPermission(): Promise<boolean> {
  return Boolean(chrome.history) && chrome.permissions.contains({ permissions: ['history'] }).catch(() => false);
}

export async function readLocalHistory(emit: (pages: RecallPage[]) => void, active: () => boolean) {
  const seen = new Set<string>();
  const byVisit = new Map<string, string>();
  const referrals = new Map<RecallPage, string>();
  const limit = 1000;
  let endTime = Date.now() + 1;
  let pending: RecallPage[] = [];
  let threshold = 32;
  while (active()) {
    // 不给 startTime 时浏览器只查最近一天。用递减的截止时间翻过默认条数限制。
    const batch = await chrome.history.search({ text: '', startTime: 0, endTime, maxResults: limit });
    for (let offset = 0; offset < batch.length; offset += 16) {
      if (!active()) return;
      await Promise.all(batch.slice(offset, offset + 16).map(async item => {
        const { url } = item;
        if (!url || seen.has(url) || !isWebUrl(url)) return;
        seen.add(url);
        const visits = (await chrome.history.getVisits({ url }).catch(() => [])).filter(isLocalVisit);
        if (!active() || !visits.length) return;
        let latest = visits[0]!;
        for (const visit of visits) {
          if (visit.visitId) byVisit.set(visit.visitId, url);
          if ((visit.visitTime ?? 0) > (latest.visitTime ?? 0)) latest = visit;
        }
        const page: RecallPage = {
          url, title: item.title || url, bookmarked: false, history: true,
          visitCount: visits.length, lastSeen: latest.visitTime
        };
        if (latest.referringVisitId && latest.referringVisitId !== '0') referrals.set(page, latest.referringVisitId);
        pending.push(page);
      }));
      // 最近一批优先可搜，随后降低重排频率。撤权或关闭弹窗立即停止新请求。
      if (active() && pending.length >= threshold) {
        if (!await hasHistoryPermission() || !active()) return;
        emit(pending);
        pending = [];
        threshold = Math.min(threshold * 4, 2048);
      }
    }
    const oldest = Math.min(...batch.map(item => item.lastVisitTime ?? Infinity));
    if (batch.length < limit || oldest <= 0 || oldest >= endTime) break;
    endTime = oldest;
  }
  if (!active() || !await hasHistoryPermission() || !active()) return;
  const updates = new Map(pending.map(page => [page.url, page]));
  for (const [page, id] of referrals) {
    const referrer = byVisit.get(id);
    if (referrer && page.url !== referrer) updates.set(page.url, { ...page, referrer });
  }
  if (updates.size) emit([...updates.values()]);
}
