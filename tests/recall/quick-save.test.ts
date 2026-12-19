// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { privateValues } from '../../src/recall/private-store';
import { availableFolders, editSaved, installSavedCleanup, quickSave, readSaved } from '../../src/recall/quick-save';
import { readBookmarks } from '../../src/recall/bookmarks';
import { search } from '../../src/recall/search';

type Node = chrome.bookmarks.BookmarkTreeNode;
const url = 'https://studio.example.test/photo?doc=23#main';
const input = { url, title: 'Studio Canvas' };
const other = { id: '2', parentId: '0', title: '其他书签', children: [] as Node[] };
const folder = { id: '3', parentId: '2', title: '商品修图', children: [] as Node[] };
const unrelated = { id: '4', parentId: '2', title: '无关资料', children: [] as Node[] };
const tree = { id: '0', title: '', children: [other] };
const all = (): Node[] => [tree, other, ...other.children, ...folder.children, ...unrelated.children];
let changed: (id: string, change: { title: string; url?: string }) => void;
let removed: (id: string, info: { node: Node }) => void;
let next: number;

const create = vi.fn(async (args: typeof input) => {
  const node = { ...args, id: String(next++), parentId: other.id };
  other.children.push(node);
  return node;
});
const move = vi.fn(async (id: string, dest: { parentId: string }) => {
  const node = other.children.find(item => item.id === id)!;
  other.children.splice(other.children.indexOf(node), 1);
  node.parentId = dest.parentId;
  folder.children.push(node);
  return node;
});

beforeEach(() => {
  next = 11;
  other.children = [folder, unrelated];
  folder.children = [];
  unrelated.children = [];
  vi.stubGlobal('chrome', { bookmarks: {
    getTree: async () => [tree],
    get: async (id: string) => all().filter(node => node.id === id),
    search: async (query: { url: string }) => all().filter(node => node.url === query.url),
    create, move,
    onChanged: { addListener: (f: typeof changed) => { changed = f; } },
    onRemoved: { addListener: (f: typeof removed) => { removed = f; } }
  } });
  installSavedCleanup();
});

afterEach(async () => {
  await privateValues.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('同时收藏精确网址只创建一次，保留原名和默认位置，参数和片段仍有区别', async () => {
  const [first, again] = await Promise.all([quickSave(input), quickSave({ url, title: '另一个标题' })]);
  expect(create).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(input);
  expect(again).toMatchObject({ ...input, id: first.id, parentId: '2', created: false });
  for (const href of [url.replace('23', '24'), url.replace('#main', '#other')]) {
    expect((await quickSave({ url: href, title: '另一个页面' })).created).toBe(true);
  }
});

it('只接受普通网页，拒绝过长用途、错位标识和非推荐移动', async () => {
  await expect(quickSave({ ...input, url: 'file:///tmp/a' })).rejects.toThrow();
  await expect(quickSave({ ...input, url: 'https://user@example.test/' })).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  const saved = await quickSave(input);
  await expect(editSaved(saved, { purpose: '字'.repeat(161) })).rejects.toThrow();
  await expect(editSaved({ ...saved, url: url + '2' }, { purpose: '错误' })).rejects.toThrow();
  await expect(editSaved(saved, { moveTo: '3', path: '其他书签 / 商品修图' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});

it('改名时浏览器会附带未变的网址，保留手写用途。切换网址后不再保留', async () => {
  const saved = await quickSave(input);
  const purpose = '给商品图换白底';
  await editSaved(saved, { purpose });
  changed(saved.id, { title: 'Studio', url });
  expect((await readSaved(saved)).purpose).toBe(purpose);
  expect(search({ pages: await readBookmarks(), historyEnabled: false }, purpose, 'all')[0])
    .toMatchObject({ url, purpose, hasSavedPurpose: true });
  changed(saved.id, { title: 'Studio', url: url + '2' });
  expect((await readSaved(saved)).purpose).toBe('');
});

it('同站优先于一批只含通用词的标题，确认后才移动，移动后不再推荐较差目录', async () => {
  unrelated.children = Array.from({ length: 10 }, (_, i) => ({
    id: 'u' + i, title: 'Studio Sample ' + i, url: 'https://docs.test/' + i, parentId: '4'
  }));
  folder.children.push({ id: '5', title: '参考图', url: 'https://studio.example.test/ref', parentId: '3' });
  const saved = await quickSave(input);
  expect(saved.suggested).toEqual({ id: '3', path: '其他书签 / 商品修图' });
  expect(move).not.toHaveBeenCalled();
  const moved = await editSaved(saved, { moveTo: '3', path: saved.suggested!.path });
  expect(moved.parentId).toBe('3');
  expect(moved.folderLabel).toBe('商品修图');
  expect(moved.suggested).toBeUndefined();
  await expect(readSaved(saved)).rejects.toThrow();
});

it('目录名自带分隔符时，不能按两条完全相同的显示路径移动', async () => {
  unrelated.children.push({ id: '8', parentId: unrelated.id, title: folder.title, children: [] });
  const combined = { id: '9', parentId: other.id, title: unrelated.title + ' / ' + folder.title, children: [] as Node[] };
  combined.children.push({ id: '10', parentId: combined.id, title: '参考', url: 'https://studio.example.test/a' });
  other.children.push(combined);
  // 8 号子目录让「无关资料」变成分类层，不再作为候选；只剩真正的叶子目录。
  expect((await availableFolders()).map(item => item.id)).toEqual([folder.id]);
  const saved = await quickSave(input);
  expect(saved.suggested).toBeUndefined();
  await expect(editSaved(saved, { moveTo: combined.id, path: '其他书签 / 无关资料 / 商品修图' })).rejects.toThrow('失效');
  expect(move).not.toHaveBeenCalled();
});

it('带子目录的分类层不作为推荐候选，只推荐能直接放书签的目录', async () => {
  const group = { id: '20', parentId: other.id, title: 'AI与Agent', children: [] as Node[] };
  const chat = { id: '21', parentId: group.id, title: '对话与检索', children: [] as Node[] };
  group.children.push(chat);
  other.children.push(group);
  const folders = await availableFolders();
  expect(folders.map(item => item.path)).not.toContain('其他书签 / AI与Agent');
  expect(folders.map(item => item.path)).toContain('其他书签 / AI与Agent / 对话与检索');
});

it('同名建议能核对上级；改名后即使同站仍然匹配也不能按旧路径移入', async () => {
  unrelated.children.push({ id: '8', parentId: unrelated.id, title: folder.title, children: [] });
  folder.children.push({ id: '7', parentId: folder.id, title: '参考', url: 'https://studio.example.test/a' });
  const saved = await quickSave(input);
  expect(saved.suggested?.label).toBe('其他书签 / 商品修图');
  const title = folder.title;
  try {
    folder.title = '改名';
    await expect(editSaved(saved, { moveTo: folder.id, path: saved.suggested!.path })).rejects.toThrow('失效');
    expect(move).not.toHaveBeenCalled();
  } finally {
    folder.title = title;
  }
});

it('只有用途指向已有目录时才推荐，清空或删除整层目录会移除对应记录', async () => {
  const saved = await quickSave(input);
  expect(saved.suggested).toBeUndefined();
  const target = await editSaved(saved, { purpose: '商品修图和换白底' });
  expect(target.suggested?.id).toBe('3');
  await editSaved(target, { purpose: '' });
  expect((await readSaved(saved)).purpose).toBe('');
  await editSaved(target, { purpose: '商品修图' });
  const moved = await editSaved(target, { moveTo: '3', path: target.suggested!.path });
  removed('3', { node: folder });
  expect((await readSaved(moved)).purpose).toBe('');
  expect(await privateValues.count()).toBe(0);
});

it('不同主题的论坛帖子不会只因同站就推荐到已有的资讯目录', async () => {
  unrelated.children.push({ id: '5', title: '社区公告', url: 'https://forum.test/t/topic/123', parentId: '4' });
  const saved = await quickSave({ title: '开源远控 Remote Control', url: 'https://forum.test/t/topic/987' });
  expect(saved.suggested).toBeUndefined();
  expect((await editSaved(saved, { purpose: '商品修图' })).suggested?.id).toBe('3');
});
