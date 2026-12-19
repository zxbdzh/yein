import { SAVE_CURRENT_PAGE_COMMAND } from '../platform/chrome/commands';
import { isWebUrl } from './bookmarks';
import { editSaved, installSavedCleanup, quickSave, readSaved } from './quick-save';
import type { SaveReply, SaveRequest } from './save-client';
import { showSaveFrame } from './save-frame';
import type { BookmarkRef, SaveChange, SavedBookmark } from './save-types';
import { beginChat, chatKey, respondToChat } from './folder-chat';
import { launcherKey } from './launcher';

const savePage = 'siftmark-save-page';
const saveLink = 'siftmark-save-link';
const receiptKey = (tabId: number) => `save:${tabId}`;
interface Receipt {
  token: string;
  source: string;
  ref: BookmarkRef;
  created: boolean;
  pending?: boolean;
  expires: number;
}

async function registerMenus() {
  await chrome.contextMenus.removeAll();
  const web = ['http://*/*', 'https://*/*'];
  chrome.contextMenus.create({ id: savePage, title: '收藏此页', contexts: ['page'], documentUrlPatterns: web });
  chrome.contextMenus.create({ id: saveLink, title: '收藏此链接', contexts: ['link'], documentUrlPatterns: web, targetUrlPatterns: web });
}

async function badge(tabId: number, text: string, title = '') {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setTitle({ tabId, title })
  ]);
  if (text === '!') {
    setTimeout(() => {
      void chrome.action.getBadgeText({ tabId }).then(current => {
        if (current === '!') return badge(tabId, '');
      }).catch(() => undefined);
    }, 5000);
  }
}

function validTab(tab: chrome.tabs.Tab): tab is chrome.tabs.Tab & { id: number; url: string } {
  return tab.id !== undefined && tab.active && !tab.incognito && !tab.pendingUrl && !!tab.url && isWebUrl(tab.url);
}

async function getReceipt(tabId: number): Promise<Receipt | undefined> {
  const key = receiptKey(tabId);
  return (await chrome.storage.session.get(key))[key];
}

async function notify(tabId: number, source: string, saved: SavedBookmark) {
  const { id, url, parentId, created } = saved;
  const entry: Receipt = {
    token: crypto.randomUUID(), source, ref: { id, url, parentId }, created, expires: Date.now() + 30 * 60_000
  };
  const key = receiptKey(tabId);
  await chrome.storage.session.set({ [key]: entry });
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId }, func: showSaveFrame,
    args: [source, chrome.runtime.getURL('save.html'), entry.token]
  }).catch(() => []);
  // 有些站点禁止嵌入扩展。书签已落盘，保留原目标供弹窗补写，尤其是右键收藏的链接。
  if ((await getReceipt(tabId))?.token !== entry.token) return;
  if (frame?.result) return badge(tabId, '');
  await chrome.storage.session.set({ [key]: { ...entry, pending: true } });
  await badge(tabId, '已存', '已收藏，点此补用途');
}

async function saveFromTab(tab: chrome.tabs.Tab, link?: string) {
  if (tab.id === undefined || tab.incognito) return;
  const tabId = tab.id;
  if (!validTab(tab) || (link !== undefined && !isWebUrl(link))) {
    return badge(tabId, '!', '请在已加载的普通网页上收藏');
  }
  const saved = await quickSave({ url: link ?? tab.url, title: link ?? (tab.title || tab.url) })
    .catch(() => undefined);
  if (!saved) return badge(tabId, '!', '收藏失败，请在插件中重试');
  await notify(tabId, tab.url, saved).catch(() => badge(tabId, '已存', '已收藏，点此查看'));
}

function changeSaved(ref: BookmarkRef, change: SaveChange) {
  if ('session' in change) return respondToChat(ref, change);
  return editSaved(ref, change);
}
async function handleRequest(message: SaveRequest, sender: chrome.runtime.MessageSender): Promise<SaveReply | null> {
  if (sender.id !== chrome.runtime.id) return null;
  if (message.type === 'save-receipt') {
    // save.html 可由网页嵌入，只能操作当前标签内本次手势产生的那一条书签。
    const tab = sender.tab;
    if (sender.url !== chrome.runtime.getURL('save.html') || !sender.frameId || !tab || !validTab(tab)) return null;
    const entry = await getReceipt(tab.id);
    if (!entry || entry.pending || entry.source !== tab.url || entry.token !== message.token || entry.expires <= Date.now()) {
      return { error: '收藏提示已过期，请重新打开插件' };
    }
    if (message.dismiss) {
      await chrome.storage.session.remove([receiptKey(tab.id), chatKey(tab.id)]);
      return null;
    }
    if (!message.change) {
      const saved = { ...await readSaved(entry.ref), created: entry.created };
      return { saved: await beginChat(saved, tab) };
    }
    const saved = await changeSaved(entry.ref, message.change);
    if (saved.parentId !== entry.ref.parentId && (await getReceipt(tab.id))?.token === entry.token) {
      entry.ref.parentId = saved.parentId;
      await chrome.storage.session.set({ [receiptKey(tab.id)]: entry });
    }
    return { saved };
  }
  if (sender.url === chrome.runtime.getURL('launcher.html')) {
    const tab = sender.tab;
    if (!tab || !validTab(tab) || !sender.frameId || !sender.documentId) return null;
    const key = launcherKey(tab.id);
    if ((await chrome.storage.session.get(key))[key] !== sender.documentId) return null;
    if (message.type === 'save-current' && message.target.tabId !== tab.id) return null;
    if (message.type === 'save-pending' && message.tabId !== tab.id) return null;
  } else if (sender.url !== chrome.runtime.getURL('popup.html')) return null;
  if (message.type === 'save-edit') return { saved: await changeSaved(message.ref, message.change) };
  if (message.type === 'save-current') {
    const tab = await chrome.tabs.get(message.target.tabId);
    if (!validTab(tab) || tab.url !== message.target.url) return { error: '页面已变化，请重新打开插件' };
    const saved = await quickSave({ url: tab.url, title: tab.title || tab.url });
    return { saved: await beginChat(saved, tab) };
  }
  const { tabId } = message;
  const entry = await getReceipt(tabId);
  if (!entry?.pending) return null;
  const tab = await chrome.tabs.get(tabId);
  await chrome.storage.session.remove(receiptKey(tabId));
  await badge(tabId, '');
  if (!validTab(tab) || tab.url !== entry.source || entry.expires <= Date.now()) return null;
  const saved = await readSaved(entry.ref);
  return { saved: await beginChat({ ...saved, created: entry.created }, tab) };
}

export function installSaveActions() {
  installSavedCleanup();
  chrome.runtime.onInstalled.addListener(() => { void registerMenus(); });
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== SAVE_CURRENT_PAGE_COMMAND) return;
    if (tab) void saveFromTab(tab);
    else void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([active]) => active && saveFromTab(active));
  });
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab || (info.pageUrl && info.pageUrl !== tab.url)) return;
    if (info.menuItemId === savePage) void saveFromTab(tab);
    if (info.menuItemId === saveLink && info.linkUrl) void saveFromTab(tab, info.linkUrl);
  });
  chrome.runtime.onMessage.addListener((message: SaveRequest, sender, respond) => {
    if (!['save-current', 'save-edit', 'save-pending', 'save-receipt'].includes(message?.type)) return;
    void handleRequest(message, sender).then(respond, error => respond({
      error: error instanceof Error ? error.message : '操作失败，请重新打开插件'
    }));
    return true;
  });
  chrome.tabs.onRemoved.addListener(tabId => { void chrome.storage.session.remove([receiptKey(tabId), chatKey(tabId), launcherKey(tabId)]); });
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status !== 'loading' && !change.url) return;
    void chrome.storage.session.remove([chatKey(tabId), launcherKey(tabId)]);
    void getReceipt(tabId).then(async entry => {
      if (!entry) return;
      await chrome.storage.session.remove(receiptKey(tabId));
      if (entry.pending) await badge(tabId, '').catch(() => undefined);
    });
  });
}
