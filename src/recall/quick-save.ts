import { isWebUrl, readSavedPurposes, savedPurposeKey, savedPurposePrefix } from './bookmarks';
import { privateValues } from './private-store';
import { purposeLimit, validFolderName, type BookmarkRef, type SaveChange, type SavedBookmark } from './save-types';

type Node = chrome.bookmarks.BookmarkTreeNode;
let pending: Promise<unknown> = Promise.resolve();

// 三个入口及清理共用队列，避免重复创建和清理覆盖刚写入的用途。
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work);
  pending = result.catch(() => undefined);
  return result;
}

function validUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\//iu.test(url)
    && !/[\s\p{Cc}]/u.test(url) && isWebUrl(url);
}

function checkRef(ref: BookmarkRef): void {
  if (!ref || typeof ref.id !== 'string' || !ref.id || typeof ref.parentId !== 'string'
    || !ref.parentId || !validUrl(ref.url)) throw new Error('收藏引用无效');
}

async function current(ref: BookmarkRef): Promise<Node> {
  const [node] = await chrome.bookmarks.get(ref.id);
  if (!node || node.id !== ref.id || node.url !== ref.url || node.parentId !== ref.parentId) {
    throw new Error('书签已删除或发生变化，请重新收藏查看');
  }
  return node;
}

function flatten(tree: Node[]): Node[] {
  return tree.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

function tokens(value: string): Set<string> {
  const words = value.normalize('NFKC').toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]+/gu) ?? [];
  return new Set(words.flatMap(word => /\p{Script=Han}/u.test(word)
    ? Array.from({ length: Math.max(0, word.length - 1) }, (_, i) => word.slice(i, i + 2)) : [word]));
}

function bookmarkIndex(tree: Node[]) {
  const nodes = flatten(tree);
  const byId = new Map(nodes.map(item => [item.id, item]));
  const path = (id: string): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    let folder = byId.get(id);
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id);
      if (folder.title) names.unshift(folder.title);
      folder = folder.parentId ? byId.get(folder.parentId) : undefined;
    }
    return names.join(' / ');
  };
  const writable = (folder: Node): boolean => {
    if (folder.url !== undefined || folder.parentId === undefined) return false;
    let ancestor: Node | undefined = folder;
    while (ancestor) {
      if (ancestor.unmodifiable) return false;
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
    return true;
  };
  // 目录名本身也可能含「 / 」。按用户看到的末段分组，完整路径仍相同就不给移动按钮。
  const leaf = (title: string) => title.split(' / ').at(-1)!;
  const names = new Map<string, Node[]>();
  for (const node of nodes) {
    if (node.url !== undefined) continue;
    const key = leaf(node.title);
    const list = names.get(key) ?? [];
    list.push(node);
    names.set(key, list);
  }
  function choice(id: string) {
    const node = byId.get(id);
    if (!node) return;
    const full = path(id);
    const others = (names.get(leaf(node.title)) ?? []).filter(item => item.id !== id).map(item => path(item.id));
    if (others.includes(full)) return;
    if (!others.length && !node.title.includes(' / ')) return { id, path: full };
    const parts = full.split(' / ');
    let label = node.title;
    const parentDepth = node.title.split(' / ').length + 1;
    for (let depth = parentDepth; depth <= parts.length && others.some(s => s === label || s.endsWith(' / ' + label)); depth++) {
      label = parts.slice(-depth).join(' / ');
    }
    return { id, path: full, label };
  }
  return { nodes, byId, path, writable, choice };
}

export async function availableFolders(asParent = false) {
  const { nodes, choice, writable } = bookmarkIndex(await chrome.bookmarks.getTree());
  // 带子目录的文件夹只是分类层，推荐到这一层会把书签丢进空壳，不作为候选。
  return nodes.filter(node => node.title.trim() && writable(node) && (asParent || (node.parentId !== '0'
    && !(node.children ?? []).some(child => child.url === undefined))))
    .flatMap(node => choice(node.id) ?? []);
}

async function describe(node: Node, created = false): Promise<SavedBookmark> {
  const [tree, purposes] = await Promise.all([
    chrome.bookmarks.getTree().catch(() => []),
    readSavedPurposes().catch(() => new Map<string, string>())
  ]);
  const { nodes, byId, path, writable, choice } = bookmarkIndex(tree);
  const purpose = purposes.get(savedPurposeKey(node.id, node.url!)) ?? '';
  // 右键收藏链接时标题可能就是网址，不能因为两个网址都有 https 或 com 就推荐目录。
  const label = (item: Node) => item.title === item.url ? '' : item.title;
  const text = `${label(node)} ${purpose}`.normalize('NFKC').toLowerCase();
  const source = tokens(text);
  const { hostname, pathname } = new URL(node.url!);
  // 讨论区里同一站点可以承载完全不同的主题，同站本身不能说明收藏用途。
  const discussion = /\/(?:t|topics?|threads?|discussions?|posts?|issues)\//iu.test(pathname);
  const scores = new Map<string, number>();
  for (const item of nodes) {
    if (!item.url) {
      const name = item.title.trim().normalize('NFKC').toLowerCase();
      if (name.length >= 2 && text.includes(name) && writable(item)) scores.set(item.id, 8);
      continue;
    }
    if (item.id === node.id || !item.parentId || !isWebUrl(item.url)) continue;
    const folder = byId.get(item.parentId);
    if (!folder || !writable(folder)) continue;
    const sameSite = !discussion && new URL(item.url).hostname === hostname;
    const peer = `${label(item)} ${purposes.get(savedPurposeKey(item.id, item.url)) ?? ''}`;
    const overlap = [...tokens(peer)].filter(word => source.has(word)).length;
    // 一个目录只取最强的一条证据，避免大量标题里相同的泛词压过同站书签。
    if (!sameSite && overlap < 2) continue;
    const score = Number(sameSite) * 4 + Math.min(overlap, 3);
    scores.set(folder.id, Math.max(scores.get(folder.id) ?? 0, score));
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  // 同分时缺乏唯一依据，留在当前目录。
  const suggested = ranked[0] && ranked[0][0] !== node.parentId && ranked[0][1] > (ranked[1]?.[1] ?? 0)
    ? choice(ranked[0][0]) : undefined;
  const location = choice(node.parentId!);
  return {
    id: node.id, url: node.url!, title: node.title, parentId: node.parentId!,
    folder: location?.path ?? path(node.parentId!),
    folderLabel: location && (location.label ?? byId.get(location.id)?.title),
    purpose, created, ...(suggested ? { suggested } : {})
  };
}

export async function quickSave(input: { url: string; title: string }): Promise<SavedBookmark> {
  if (!input || !validUrl(input.url) || typeof input.title !== 'string') throw new Error('只能收藏普通网页');
  const url = new URL(input.url).href;
  return serialize(async () => {
    const existing = (await chrome.bookmarks.search({ url })).find(node => node.url === url);
    // 不传 parentId，由浏览器决定默认目录；旧书签的标题和位置保持原样。
    const node = existing ?? await chrome.bookmarks.create({ url, title: input.title || url });
    return describe(node, !existing);
  });
}

export async function readSaved(ref: BookmarkRef): Promise<SavedBookmark> {
  checkRef(ref);
  return serialize(async () => describe(await current(ref)));
}

export async function editSaved(
  ref: BookmarkRef, change: SaveChange, approved?: { id: string; path: string }
): Promise<SavedBookmark> {
  checkRef(ref);
  if (!change || typeof change !== 'object' || Object.keys(change).length !== ('purpose' in change ? 1 : 2)) {
    throw new Error('收藏修改无效');
  }
  if ('purpose' in change) {
    if (typeof change.purpose !== 'string' || [...change.purpose].length > purposeLimit) {
      throw new Error(`用途最多 ${purposeLimit} 字`);
    }
  } else if (!('moveTo' in change) || typeof change.moveTo !== 'string' || !change.moveTo
    || !('path' in change) || typeof change.path !== 'string') {
    throw new Error('收藏修改无效');
  }
  return serialize(async () => {
    const node = await current(ref);
    if (node.unmodifiable) throw new Error('此书签不可修改');
    if ('purpose' in change) {
      const key = savedPurposeKey(ref.id, ref.url);
      if (change.purpose) await privateValues.put(change.purpose, key);
      else await privateValues.delete(key);
      // 同期改名或移动不能抹掉用途。网址变更与删除由同一队列中的清理事件处理。
      return describe(await current(ref));
    }
    // 模型推荐只认后台会话中保存的最新目录，点击前目标或任一父目录改名都必须重选。
    const destination = approved
      ? (await availableFolders()).find(item => item.id === approved.id && item.path === approved.path)
      : (await describe(node)).suggested;
    if (destination?.id !== change.moveTo || destination.path !== change.path) throw new Error('推荐目录已失效，请重新查看');
    const [folder] = await chrome.bookmarks.get(change.moveTo);
    if (!folder || folder.url !== undefined || folder.parentId === undefined || folder.unmodifiable) {
      throw new Error('推荐目录不可写');
    }
    await current(ref);
    const moved = await chrome.bookmarks.move(ref.id, { parentId: change.moveTo });
    return describe(moved);
  });
}

// 只接收会话中已确认的父目录。创建和移动不是原子操作，失败时不删除可能已被使用的目录。
export function createAndMove(ref: BookmarkRef, parent: { id: string; path: string }, name: string) {
  checkRef(ref);
  return serialize(async () => {
    if (!validFolderName(name)) throw new Error('请填写单个有效的目录名');
    const title = name.trim();
    const { nodes, byId, choice, writable, path } = bookmarkIndex(await chrome.bookmarks.getTree());
    const folder = byId.get(parent.id);
    if (!folder || !writable(folder) || choice(parent.id)?.path !== parent.path) throw new Error('父目录已变化，请重新提问');
    const destination = parent.path + ' / ' + title;
    const normalized = destination.normalize('NFKC').toLowerCase();
    if (nodes.some(item => item.url === undefined && path(item.id).normalize('NFKC').toLowerCase() === normalized)) {
      throw new Error('已有同名目录，请换个名称或改用已有目录');
    }
    if ((await current(ref)).unmodifiable) throw new Error('此书签不可修改');
    const created = await chrome.bookmarks.create({ parentId: parent.id, title });
    try {
      const target = bookmarkIndex(await chrome.bookmarks.getTree());
      const child = target.byId.get(created.id);
      if (!child || child.parentId !== parent.id || !target.writable(child) || target.choice(child.id)?.path !== destination) {
        throw new Error('目录已变化');
      }
      await current(ref);
      return describe(await chrome.bookmarks.move(ref.id, { parentId: created.id }));
    } catch {
      throw new Error('目录已创建，未能确认移入结果，请在书签中查看');
    }
  });
}

const purposeRecords = (id?: string) => privateValues.where(':id').startsWith(
  id === undefined ? savedPurposePrefix : `${savedPurposePrefix}${encodeURIComponent(id)}:`
);
let installed: typeof chrome.bookmarks.onRemoved | undefined;

export function installSavedCleanup(): void {
  if (installed === chrome.bookmarks.onRemoved) return;
  installed = chrome.bookmarks.onRemoved;
  const cleanup = (work: () => Promise<unknown>) => {
    void serialize(work).catch(() => console.warn('清理收藏用途失败'));
  };
  chrome.bookmarks.onRemoved.addListener((id, info) => cleanup(async () => {
    for (const node of [{ id }, ...flatten(info.node.children ?? [])]) await purposeRecords(node.id).delete();
  }));
  chrome.bookmarks.onChanged.addListener((id, change) => {
    // Chromium 只改标题也会附带当前网址。只清除同一 ID 已不再使用的网址。
    const url = change.url;
    if (url !== undefined) cleanup(async () => {
      const keep = savedPurposeKey(id, url);
      const keys = await purposeRecords(id).primaryKeys();
      await privateValues.bulkDelete(keys.filter(key => key !== keep));
    });
  });
  // 后台休眠期间发生的删除和网址变更，在唤醒时补清理。
  cleanup(async () => {
    const keys = await purposeRecords().primaryKeys();
    if (!keys.length) return;
    const tree = flatten(await chrome.bookmarks.getTree());
    const alive = new Set(tree.filter(node => node.url).map(node => savedPurposeKey(node.id, node.url!)));
    await privateValues.bulkDelete(keys.filter(key => !alive.has(key)));
  });
}
