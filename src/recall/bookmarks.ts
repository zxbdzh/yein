import Dexie from 'dexie';
import type { BookmarkMetadata } from '../storage/types';
import type { RecallPage } from './types';
import { privateValues } from './private-store';

export const savedPurposePrefix = 'bookmark-purpose:';
export const savedPurposeKey = (id: string, url: string) => `${savedPurposePrefix}${encodeURIComponent(id)}:${url}`;

// 大部分书签没有手写用途，只读取实际写过的记录，避免每次打开弹窗都逐条查库。
export async function readSavedPurposes() {
  const purposes = new Map<string, string>();
  await privateValues.where(':id').startsWith(savedPurposePrefix).each((value, cursor) => {
    if (typeof value === 'string') purposes.set(cursor.primaryKey, value);
  });
  return purposes;
}

export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function readMetadata(ids: string[]) {
  // 动态打开现有库，不声明版本、不跑迁移，首次安装不会创建旧库。
  const legacy = new Dexie('siftmark');
  try {
    if (!ids.length || !(await indexedDB.databases()).some(db => db.name === 'siftmark')) return [];
    await legacy.open();
    return await legacy.table<BookmarkMetadata, string>('bookmarkMetadata').bulkGet(ids);
  } catch {
    return [];
  } finally {
    legacy.close();
  }
}

export async function readBookmarks(cached?: ReadonlyMap<string, string>): Promise<RecallPage[]> {
  const nodes: chrome.bookmarks.BookmarkTreeNode[] = [];
  function visit(tree: chrome.bookmarks.BookmarkTreeNode[]) {
    for (const node of tree) {
      if (node.url && isWebUrl(node.url)) nodes.push(node);
      if (node.children) visit(node.children);
    }
  }
  visit(await chrome.bookmarks.getTree());
  const [metadata, purposes] = await Promise.all([
    readMetadata(nodes.map(node => node.id)),
    cached ?? readSavedPurposes().catch(() => new Map<string, string>())
  ]);
  return nodes.map((node, i) => {
    const item = metadata[i];
    const note = [item?.note, ...(Array.isArray(item?.tags) ? item.tags : [])]
      .filter(word => typeof word === 'string' && word).join(' · ');
    const summary = typeof item?.summary === 'string' ? item.summary : '';
    const saved = purposes.get(savedPurposeKey(node.id, node.url!));
    const purpose = saved || summary;
    return {
      url: node.url!, title: node.title || node.url!, bookmarked: true, history: false,
      ...(summary ? { description: summary } : {}),
      ...(purpose ? { purpose } : {}),
      ...(saved ? { hasSavedPurpose: true } : {}),
      ...(note ? { note } : {})
    };
  });
}
