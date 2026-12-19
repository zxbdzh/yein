// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { installSaveActions } from '../../src/recall/save-actions';
import { editSaved, quickSave, readSaved } from '../../src/recall/quick-save';
import type { SaveReply, SaveRequest } from '../../src/recall/save-client';

vi.mock('../../src/recall/folder-chat', () => ({
  beginChat: async (bookmark: unknown) => bookmark,
  chatKey: (id: number) => 'folder-chat:' + id,
  respondToChat: vi.fn()
}));

vi.mock('../../src/recall/quick-save', () => ({
  quickSave: vi.fn(), editSaved: vi.fn(), readSaved: vi.fn(), installSavedCleanup: vi.fn()
}));

const tab = { id: 11, url: 'https://example.test/page', title: '页面', active: true };
const saved = { id: '4', url: tab.url, title: tab.title, parentId: '2', folder: '其他书签', purpose: '', created: true };

function setup(blockFrame = false) {
  const session: Record<string, unknown> = {};
  const event = () => ({ addListener: vi.fn() });
  const runtime = { id: 'test', getURL: (path: string) => 'chrome-extension://test/' + path, onMessage: event(), onInstalled: event() };
  const action = { setBadgeText: vi.fn(async () => {}), setTitle: vi.fn() };
  const menus = { onClicked: event() };
  const onCommand = event();
  const executeScript = vi.fn(async (input: { args: string[] }) => {
    expect(input.args[0]).toBe(tab.url);
    if (blockFrame) throw new Error('No access');
    return [{ result: true }];
  });
  vi.stubGlobal('chrome', {
    runtime, action, commands: { onCommand }, contextMenus: menus,
    tabs: { get: async () => tab, onRemoved: event(), onUpdated: event() },
    storage: { session: {
      get: async () => session, set: async (data: object) => Object.assign(session, data),
      remove: async (keys: string | string[]) => {
        for (const key of [keys].flat()) delete session[key];
      }
    } },
    scripting: { executeScript }
  });
  vi.mocked(quickSave).mockResolvedValue(saved);
  vi.mocked(readSaved).mockResolvedValue(saved);
  installSaveActions();
  const send = (message: SaveRequest, from = 'popup.html', source = tab) =>
    new Promise<SaveReply | null>(resolve => runtime.onMessage.addListener.mock.calls[0]![0](
      message, { id: 'test', url: runtime.getURL(from), tab: source, frameId: 2 }, resolve
    ));
  return { action, send, executeScript, command: onCommand.addListener.mock.calls[0]![0],
    menu: menus.onClicked.addListener.mock.calls[0]![0] };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('keeps the clicked link for the popup if the page cannot show a receipt', async () => {
  const { action, send, menu } = setup(true);
  const linkUrl = 'https://tools.test/open?q=2#result';
  const link = { ...saved, url: linkUrl, title: linkUrl };
  vi.mocked(quickSave).mockResolvedValue(link);
  vi.mocked(readSaved).mockResolvedValue(link);
  menu({ menuItemId: 'siftmark-save-link', pageUrl: tab.url, linkUrl }, tab);
  await vi.waitFor(() => expect(action.setBadgeText).toHaveBeenCalledWith({ tabId: tab.id, text: '已存' }));
  expect(quickSave).toHaveBeenCalledWith({ url: linkUrl, title: linkUrl });
  const request = { type: 'save-pending', tabId: tab.id } as const;
  expect(await send(request, 'save.html')).toBeNull();
  expect(await send(request, 'launcher.html')).toBeNull();
  expect(await send(request)).toEqual({ saved: link });
  expect(await send(request)).toBeNull();
});

it('binds the embedded editor to the specific tab, source URL and gesture', async () => {
  const { action, send, command, executeScript } = setup();
  command('save-current-page', tab);
  await vi.waitFor(() => expect(action.setBadgeText).toHaveBeenCalled());
  expect(quickSave).toHaveBeenCalledWith({ title: tab.title, url: tab.url });
  const token = executeScript.mock.calls[0]![0].args[2]!;
  const read = { type: 'save-receipt', token } as const;
  expect(await send(read, 'save.html')).toEqual({ saved });
  const change = { purpose: '给商品图换白底' };
  const edit = { ...read, change };
  await send({ ...edit, token: 'wrong' }, 'save.html');
  await send(edit, 'save.html', { ...tab, id: 12 });
  await send(edit, 'save.html', { ...tab, url: tab.url + '?new' });
  await send({ type: 'save-edit', ref: saved, change }, 'save.html');
  expect(editSaved).not.toHaveBeenCalled();
  vi.mocked(editSaved).mockResolvedValue({ ...saved, ...change });
  expect(await send(edit, 'save.html')).toEqual({ saved: { ...saved, ...change } });
  await send({ ...read, dismiss: true }, 'save.html');
  await send(edit, 'save.html');
  expect(editSaved).toHaveBeenCalledTimes(1);
});

it('never saves an unrelated page on navigation, an internal page, or a private tab', async () => {
  const { send, command, menu, executeScript } = setup();
  const oldUrl = 'https://before.test/';
  await send({ type: 'save-current', target: { ...tab, tabId: tab.id, url: oldUrl } });
  menu({ menuItemId: 'siftmark-save-page', pageUrl: oldUrl }, tab);
  command('save-current-page', { ...tab, incognito: true });
  vi.useFakeTimers();
  command('save-current-page', { ...tab, url: 'chrome://settings/' });
  expect(quickSave).not.toHaveBeenCalled();
  expect(executeScript).not.toHaveBeenCalled();
});
