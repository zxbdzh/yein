import { isWebUrl } from './bookmarks';
import type { BookmarkRef, SaveChange, SavedBookmark } from './save-types';

export interface SaveTarget {
  tabId: number;
  url: string;
  title: string;
}

export type SaveRequest =
  | { type: 'save-current'; target: SaveTarget }
  | { type: 'save-edit'; ref: BookmarkRef; change: SaveChange }
  | { type: 'save-receipt'; token: string; change?: SaveChange; dismiss?: boolean }
  | { type: 'save-pending'; tabId: number };

export type SaveReply = { saved: SavedBookmark } | { error: string };

async function request(message: SaveRequest): Promise<SavedBookmark> {
  const reply: SaveReply | undefined = await chrome.runtime.sendMessage(message);
  if (!reply) throw new Error('未收到收藏结果，请重新打开插件查看');
  if ('error' in reply) throw new Error(reply.error);
  return reply.saved;
}

export async function currentTarget(): Promise<SaveTarget | undefined> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || tab.incognito || tab.pendingUrl || !tab.url || !isWebUrl(tab.url)) return;
  return { tabId: tab.id, url: tab.url, title: tab.title || tab.url };
}

export const saveCurrent = (target: SaveTarget) => request({ type: 'save-current', target });
export const editBookmark = ({ id, url, parentId }: BookmarkRef, change: SaveChange) =>
  request({ type: 'save-edit', ref: { id, url, parentId }, change });
export const receipt = (token: string, change?: SaveChange) => request({ type: 'save-receipt', token, change });

// 仅在网页不允许显示提示时，从当前标签取回刚刚收藏的目标（也可能是右键链接）。
export function pendingSave(tabId: number): Promise<SavedBookmark | undefined> {
  return chrome.runtime.sendMessage({ type: 'save-pending', tabId } satisfies SaveRequest)
    .then((reply?: SaveReply) => reply && 'saved' in reply ? reply.saved : undefined);
}
