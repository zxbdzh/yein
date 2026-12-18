import Dexie from 'dexie';
import type { BookmarkMetadata } from '../storage/types';
import type { RecallPage } from './types';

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

export async function readBookmarks(): Promise<RecallPage[]> {
  const nodes: chrome.bookmarks.BookmarkTreeNode[] = [];
  function visit(tree: chrome.bookmarks.BookmarkTreeNode[]) {
    for (const node of tree) {
      if (node.url && isWebUrl(node.url)) nodes.push(node);
      if (node.children) visit(node.children);
    }
  }
  visit(await chrome.bookmarks.getTree());
  const metadata = await readMetadata(nodes.map(node => node.id));
  return nodes.map((node, i) => {
    const item = metadata[i];
    const note = [item?.note, ...(Array.isArray(item?.tags) ? item.tags : [])]
      .filter(word => typeof word === 'string' && word).join(' · ');
    const summary = typeof item?.summary === 'string' ? item.summary : '';
    return {
      url: node.url!, title: node.title || node.url!, bookmarked: true, history: false,
      ...(summary ? { purpose: summary, description: summary } : {}),
      ...(note ? { note } : {})
    };
  });
}
