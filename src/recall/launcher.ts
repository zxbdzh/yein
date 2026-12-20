import { isWebUrl } from './bookmarks';
import { showLauncher } from './launcher-frame';

const pending = new Map<number, { url: string; token: string }>();
export const launcherKey = (tabId: number) => `launcher:${tabId}`;
// 同一次扩展实例共用的标记：页面里留下的层不是这一轮留下的，就当旧层清掉重开。
const stamp = crypto.randomUUID();


// 只给当前用户手势创建的那一个扩展文档放行，网页自行嵌入的空壳不能读取搜索来源。
function claim(token: string, sender: chrome.runtime.MessageSender, respond: (ok: boolean) => void) {
  const tab = sender.tab;
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('launcher.html')
    || !sender.documentId || !sender.frameId || !tab?.active || tab.incognito || tab.pendingUrl || tab.id === undefined) {
    return false;
  }
  const attempt = pending.get(tab.id);
  if (!attempt || attempt.token !== token || attempt.url !== tab.url) {
    return false;
  }
  pending.delete(tab.id);
  // Service Worker 可能休眠；后续收藏操作按文档 ID 复核，不依赖内存中的临时手势。
  void chrome.storage.session.set({ [launcherKey(tab.id)]: sender.documentId }).then(() => respond(true), () => respond(false));
  return true;
}

async function launch(tab: chrome.tabs.Tab) {
  const { id, url, windowId } = tab;
  if (id === undefined || tab.incognito) return;
  if (url && isWebUrl(url) && !tab.pendingUrl) {
    const attempt = { url, token: crypto.randomUUID() };
    pending.set(id, attempt);
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: id }, func: showLauncher, args: [url, chrome.runtime.getURL('launcher.html'), attempt.token, stamp]
    }).catch(() => []);
    if (pending.get(id) === attempt) pending.delete(id);
    if (frame?.result || pending.has(id)) return;
  }
  // 设置页、扩展商店、禁止嵌入的网页：只临时为此标签绑定原生弹窗。
  const current = await chrome.tabs.get(id).catch(() => undefined);
  if (!current?.active || current.windowId !== windowId) return;
  try {
    await chrome.action.setPopup({ tabId: id, popup: 'popup.html' });
    await chrome.action.openPopup({ windowId });
  } catch {
    // 旧版 Chromium 无法通过 API 打开动作弹窗，仍能在独立标签里搜索。
    await chrome.tabs.create({ windowId, url: chrome.runtime.getURL('popup.html') });
  } finally {
    await chrome.action.setPopup({ tabId: id, popup: '' }).catch(() => undefined);
  }
}

export function installLauncher() {
  chrome.action.onClicked.addListener(launch);
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'open-launcher') return;
    if (claim(message.token, sender, respond)) return true;
    respond(false);
  });
}
