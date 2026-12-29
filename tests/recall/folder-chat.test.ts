// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { beginChat, respondToChat } from '../../src/recall/folder-chat';
import { requestFolder } from '../../src/recall/model';
import { editSaved, quickSave } from '../../src/recall/quick-save';
import { privateValues } from '../../src/recall/private-store';
import { saveModel } from '../../src/recall/settings';
import type { FolderAdvice } from '../../src/recall/folder-query';
import type { SavedBookmark } from '../../src/recall/save-types';

vi.mock('../../src/recall/model', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/recall/model')>(), requestFolder: vi.fn()
}));

const model = { model: 'model', endpoint: 'https://model.test/v1/chat/completions', apiKey: '', classify: true };
const tab = { id: 9, active: true, incognito: false, url: 'https://forum.test/t/topic/9?ref=private#part', title: '开源远控 Remote Control 4K 144Hz' };
const ref = { id: '7', parentId: '2', url: tab.url };
const other = { id: '2', parentId: '0', title: '其他书签' };
const forum = { id: '4', parentId: '2', title: '资讯社区与购物' };
const tool = { id: '5', parentId: '2', title: '远程控制' };
const bookmark = { ...ref, title: '我自己改过的名字' };
const entries = [other, forum, tool, bookmark,
  { id: '8', parentId: '4', title: '社区公告', url: 'https://forum.test/t/topic/1' },
  { id: '6', parentId: '2', title: '企业管理', unmodifiable: 'managed' }
];
const move = vi.fn(async (_id: string, dest: { parentId: string }) => Object.assign(bookmark, dest));
const executeScript = vi.fn();
const contains = vi.fn();
const ask = vi.mocked(requestFolder);
let saved: SavedBookmark;

beforeEach(async () => {
  const data: Record<string, unknown> = {};
  const session = {
    get: async (key: string) => ({ [key]: structuredClone(data[key]) }),
    set: async (patch: object) => Object.assign(data, structuredClone(patch)),
    remove: async (key: string) => { delete data[key]; }
  };
  tool.title = '远程控制';
  Object.assign(bookmark, ref);
  vi.stubGlobal('chrome', {
    bookmarks: { get: async (id: string) => entries.filter(n => n.id === id), search: async () => [bookmark], getTree: async () => entries, move },
    tabs: { get: async () => ({ ...tab }) }, scripting: { executeScript },
    permissions: { contains, request: async () => true, remove: async () => true },
    storage: { session }
  });
  contains.mockResolvedValue(true);
  executeScript.mockResolvedValue([{ result: { description: '桌面远控简介', content: '正文节选：本地远控工具对比' } }]);
  await saveModel(model);
  saved = await quickSave(tab);
});
afterEach(async () => {
  await privateValues.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('用户明确要求新建才给方案，确认修改的名称后创建并移动，重复确认无效', async () => {
  const session = (await beginChat(saved, tab)).ai!.session!;
  const create = vi.fn(async ({ parentId, title }: { parentId: string; title: string }) => {
    const folder = { id: '17', parentId, title };
    entries.push(folder);
    return folder;
  });
  Object.assign(chrome.bookmarks, { create });
  ask.mockResolvedValueOnce({ folder: null, reply: '没有匹配 UI 动效的目录。' })
    .mockResolvedValueOnce({ folder: '其他书签', name: 'UI 动效', reply: '你说得对，界面动效不属于三维后期。' });
  await respondToChat(ref, { session, ask: '这是动效相关的吧？' });
  const next = await respondToChat(ref, { session, ask: '那你可以建立一个，这和三维没什么关系' });
  expect(ask.mock.calls.map(call => call[1].creating)).toEqual([false, true]);
  expect(next.ai?.proposal).toMatchObject({ parent: '其他书签', name: 'UI 动效' });
  expect(next.suggested).toBeUndefined();
  const proposal = next.ai!.proposal!.id;
  for (const name of ['远程控制', '界面/动效', ' ']) {
    await expect(respondToChat(ref, { session, create: { proposal, name } })).rejects.toThrow();
  }
  expect(create).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  const confirm = { session, create: { proposal, name: '界面动效' } };
  try {
    expect((await respondToChat(ref, confirm)).folder).toBe('其他书签 / 界面动效');
    expect(create).toHaveBeenCalledWith({ parentId: '2', title: '界面动效' });
    expect(move).toHaveBeenCalledWith('7', { parentId: '17' });
    await expect(respondToChat(ref, confirm)).rejects.toThrow();
    expect(create).toHaveBeenCalledOnce();
  } finally { if (entries.at(-1)?.id === '17') entries.pop(); }
});

it('撤权、父目录改名或用户改变主意后不能再执行旧方案', async () => {
  const session = (await beginChat(saved, tab)).ai!.session!;
  const create = vi.fn();
  Object.assign(chrome.bookmarks, { create });
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', name: '串流', reply: '建议单放串流工具。' })
    .mockResolvedValueOnce({ folder: null, reply: '保留原位。' });
  const next = await respondToChat(ref, { session, ask: '新建一个串流目录' });
  const confirm = { session, create: { proposal: next.ai!.proposal!.id, name: '串流' } };
  contains.mockResolvedValue(false);
  await expect(respondToChat(ref, confirm)).rejects.toThrow();
  contains.mockResolvedValue(true);
  tool.title = '已改名';
  await expect(respondToChat(ref, confirm)).rejects.toThrow('父目录已变化');
  tool.title = '远程控制';
  await respondToChat(ref, { session, ask: '不要新建了' });
  expect(ask.mock.calls[1]![1].creating).toBe(false);
  await expect(respondToChat(ref, confirm)).rejects.toThrow('失效');
  expect(create).not.toHaveBeenCalled();
});

it('目录已建但移动失败时说明实际进度，再次确认不会重复创建', async () => {
  const session = (await beginChat(saved, tab)).ai!.session!;
  const folder = { id: '18', parentId: '2', title: '交互动效' };
  const create = vi.fn(async () => { entries.push(folder); return folder; });
  Object.assign(chrome.bookmarks, { create });
  ask.mockResolvedValueOnce({ folder: null, name: folder.title, reply: '在当前位置新建一个目录。' });
  const next = await respondToChat(ref, { session, ask: '新建交互动效' });
  expect(next.ai?.proposal?.parent).toBe('其他书签');
  const confirm = { session, create: { proposal: next.ai!.proposal!.id, name: folder.title } };
  move.mockRejectedValueOnce(new Error('未能移动'));
  try {
    await expect(respondToChat(ref, confirm)).rejects.toThrow('目录已创建');
    await expect(respondToChat(ref, confirm)).rejects.toThrow('已有同名目录');
    expect(create).toHaveBeenCalledOnce();
    expect(bookmark.parentId).toBe(ref.parentId);
  } finally { if (entries.at(-1) === folder) entries.pop(); }
});

it('没有单独勾选收藏推荐、已撤权或已排除网站时不发起分类', async () => {
  await saveModel({ ...model, classify: false });
  expect((await beginChat(saved, tab)).ai?.status).toBe('off');
  await saveModel(model);
  const { ai } = await beginChat(saved, tab);
  contains.mockResolvedValue(false);
  await expect(respondToChat(ref, { ask: '', session: ai!.session! })).rejects.toThrow();
  contains.mockResolvedValue(true);
  await privateValues.put({ enabled: false, excludedDomains: ['forum.test'] }, 'summary-settings');
  expect((await beginChat(saved, tab)).ai?.status).toBe('blocked');
  expect(ask).not.toHaveBeenCalled();
});

it('先保存，按主题追问，选择最新建议才移动；不把用途、旧书签或完整网址交给模型', async () => {
  const value = await editSaved(saved, { purpose: '手写的私人用途' });
  const { ai } = await beginChat(value, tab);
  const session = ai!.session!;
  expect(ask).not.toHaveBeenCalled();
  ask.mockResolvedValueOnce({ folder: '其他书签 / 资讯社区与购物', reply: '帖子来自社区' })
    .mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '按远控工具查找更合适' });
  const first = await respondToChat(ref, { session, ask: '' });
  const question = '按远程控制工具分，别按论坛分';
  const next = await respondToChat(ref, { session, ask: question });
  expect(move).not.toHaveBeenCalled();
  expect(first.suggested?.id).toBe('4');
  expect(next.suggested?.id).toBe('5');
  expect(ask.mock.calls[1]?.[1]).toMatchObject({
    question, title: tab.title, domain: 'forum.test',
    turns: [{ question: '', answer: '帖子来自社区', folder: '其他书签 / 资讯社区与购物' }]
  });
  expect(JSON.stringify(ask.mock.calls)).not.toMatch(/手写的私人用途|ref=private|社区公告|自己改过|企业管理/);
  await expect(respondToChat(ref, { session, moveTo: '4' })).rejects.toThrow();
  await expect(respondToChat(ref, { session: session + 'x', moveTo: '5' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
  await respondToChat(ref, { session, moveTo: '5' });
  expect(move).toHaveBeenCalledOnce();
  expect(move).toHaveBeenCalledWith('7', { parentId: '5' });
});

it('右键链接不取来源页标题和简介；模型答不确定时不允许沿用旧建议', async () => {
  const host = { ...tab, url: 'https://other.test/' };
  vi.spyOn(chrome.tabs, 'get').mockImplementation(async () => host as chrome.tabs.Tab);
  const { ai } = await beginChat(saved, host);
  const session = ai!.session!;
  ask.mockResolvedValueOnce({ folder: '其他书签 / 资讯社区与购物', reply: '先放社区' }).mockResolvedValueOnce({ folder: null, reply: '你打算怎么用？' });
  await respondToChat(ref, { session, ask: '' });
  const result = await respondToChat(ref, { session, ask: '不是社区' });
  expect(executeScript).not.toHaveBeenCalled();
  expect(ask.mock.calls[0]?.[1]).toMatchObject({ domain: 'forum.test', title: '' });
  expect(result.suggested).toBeUndefined();
  await expect(respondToChat(ref, { session, moveTo: '4' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});

it('短标题可附网页简介，重新命名过的目标目录不能静默接收书签', async () => {
  const page = { ...tab, title: 'Studio' };
  vi.spyOn(chrome.tabs, 'get').mockImplementation(async () => page as chrome.tabs.Tab);
  const { ai } = await beginChat(saved, page);
  const session = ai!.session!;
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '放到远程控制' });
  await respondToChat(ref, { session, ask: '' });
  expect(ask.mock.calls[0]?.[1]).toMatchObject({ description: '桌面远控简介', content: '正文节选：本地远控工具对比' });
  tool.title = '別的资料';
  await expect(respondToChat(ref, { session, moveTo: '5' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});

it('正文节选只在首次推荐发送，追问不再重复上传，超长截到上限', async () => {
  const { ai } = await beginChat(saved, tab);
  const session = ai!.session!;
  executeScript.mockResolvedValueOnce([{ result: { content: 'x'.repeat(3000) } }]);
  ask.mockResolvedValueOnce({ folder: null, reply: '想收藏哪方面？' })
    .mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '按远程控制分更合适' });
  await respondToChat(ref, { session, ask: '' });
  expect(ask.mock.calls[0]?.[1].content).toHaveLength(2000);
  await respondToChat(ref, { session, ask: '按远程控制分' });
  expect(ask.mock.calls[1]?.[1].content).toBeUndefined();
});

it('用户切换模型后不把上一轮对话发送给新地址', async () => {
  const { ai } = await beginChat(saved, tab);
  const session = ai!.session!;
  ask.mockResolvedValueOnce({ folder: null, reply: '想收藏哪方面？' });
  await respondToChat(ref, { session, ask: '' });
  await saveModel({ ...model, endpoint: 'https://new.test/v1/chat/completions' });
  await expect(respondToChat(ref, { session, ask: '按用途分类' })).rejects.toThrow();
  expect(ask).toHaveBeenCalledOnce();
});

it('敏感表单不发请求，简介中出现的完整链接和手写用途都不会发出', async () => {
  const short = { ...tab, title: 'Desk' };
  vi.spyOn(chrome.tabs, 'get').mockImplementation(async () => short as chrome.tabs.Tab);
  const { ai } = await beginChat(saved, short);
  const session = ai!.session!;
  executeScript.mockResolvedValueOnce([{ result: 'form' }]);
  await expect(respondToChat(ref, { session, ask: '' })).rejects.toThrow('页面上有密码框');
  executeScript.mockResolvedValueOnce([{ result: 'moved' }]);
  await expect(respondToChat(ref, { session, ask: '' })).rejects.toThrow('网页地址变了');
  expect(ask).not.toHaveBeenCalled();
  executeScript.mockResolvedValueOnce([{ result: { description: '异地远控 https://hidden.test/secret?q=private', content: '正文提到 hidden.test' } }]);
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '按远控收好更容易找' });
  await respondToChat(ref, { session, ask: '' });
  expect(ask.mock.calls[0]?.[1].description).toBe('异地远控');
});

it('标题带登录字样时写明原因，不发请求', async () => {
  const login = { ...tab, title: '用户登录 - 示例站' };
  vi.spyOn(chrome.tabs, 'get').mockImplementation(async () => login as chrome.tabs.Tab);
  const { ai } = await beginChat(saved, login);
  await expect(respondToChat(ref, { session: ai!.session!, ask: '' })).rejects.toThrow('标题里有登录');
  expect(ask).not.toHaveBeenCalled();
});

it('等待时关闭收藏推荐，迟到的回复不能生成可移动的建议', async () => {
  const { ai } = await beginChat(saved, tab);
  const session = ai!.session!;
  ask.mockImplementationOnce(async () => {
    await saveModel({ ...model, classify: false });
    return { folder: '其他书签 / 远程控制', reply: '建议放在远程控制' };
  });
  await expect(respondToChat(ref, { session, ask: '' })).rejects.toThrow();
  await expect(respondToChat(ref, { session, moveTo: '5' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});

it('收回模型权限后，旧窗口的 AI 建议不再接受移动', async () => {
  const { ai } = await beginChat(saved, tab);
  const session = ai!.session!;
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '这是远程控制工具' });
  const result = await respondToChat(ref, { session, ask: '' });
  expect(result.suggested?.id).toBe('5');
  contains.mockResolvedValue(false);
  await expect(respondToChat(ref, { session, moveTo: '5' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});
it('同标签发起下一次收藏后，旧的模型回复作废，不能覆盖新一轮推荐', async () => {
  const { ai } = await beginChat(saved, tab);
  let resolve!: (value: FolderAdvice) => void;
  ask.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const late = respondToChat(ref, { session: ai!.session!, ask: '' });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  const again = await beginChat(saved, tab);
  resolve({ folder: '其他书签 / 资讯社区与购物', reply: '旧回复' });
  await expect(late).rejects.toThrow();
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '新回复' });
  expect((await respondToChat(ref, { session: again.ai!.session!, ask: '' })).suggested?.id).toBe('5');
  expect(move).not.toHaveBeenCalled();
});

it('目录很多时把追问点名的目录带进有限候选，并拒绝已经失效的建议', async () => {
  const added = Array.from({ length: 80 }, (_, i) => ({ id: 'd' + i, title: '分类' + i, parentId: '2' }));
  added.at(-1)!.title = '跨端串流';
  entries.push(...added);
  try {
    const { ai } = await beginChat(saved, tab);
    ask.mockResolvedValueOnce({ folder: null, reply: '需要选哪个？' })
      .mockResolvedValueOnce({ folder: '其他书签 / 跨端串流', reply: '建议放到跨端串流' });
    const session = ai!.session!;
    await respondToChat(ref, { session, ask: '' });
    expect(ask.mock.calls[0]![1].folders).toHaveLength(64);
    const result = await respondToChat(ref, { session, ask: '我希望放到跨端串流' });
    expect(result.suggested?.id).toBe('d79');
    entries.pop();
    await expect(respondToChat(ref, { session, moveTo: 'd79' })).rejects.toThrow();
    expect(move).not.toHaveBeenCalled();
  } finally {
    entries.splice(entries.indexOf(added[0]!));
  }
});

it('理由点名别的候选目录时不给移动按钮，下一轮一致才给', async () => {
  const { ai } = await beginChat(saved, tab);
  const session = ai!.session!;
  ask.mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '这是图片压缩工具，放到资讯社区与购物更合适' })
    .mockResolvedValueOnce({ folder: '其他书签 / 远程控制', reply: '按远程控制工具分更合适' });
  await expect(respondToChat(ref, { session, ask: '' })).rejects.toThrow('对不上');
  await expect(respondToChat(ref, { session, moveTo: '5' })).rejects.toThrow();
  const result = await respondToChat(ref, { session, ask: '还是按工具分' });
  expect(result.suggested?.id).toBe('5');
  expect(move).not.toHaveBeenCalled();
});
