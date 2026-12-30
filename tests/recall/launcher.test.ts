// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { installLauncher } from '../../src/recall/launcher';
import { showLauncher } from '../../src/recall/launcher-frame';

const url = 'https://example.test/demo';
const tab = { id: 4, url, active: true, windowId: 12 };
function setup() {
  const onMessage = vi.fn(), onClick = vi.fn(), onCommand = vi.fn();
  const getURL = (name: string) => 'chrome-extension://test/' + name;
  const action = { onClicked: { addListener: onClick }, openPopup: vi.fn(), setPopup: vi.fn(async () => {}) };
  const executeScript = vi.fn();
  const tabs = { get: vi.fn(async () => tab), create: vi.fn(), query: vi.fn(async () => [tab]) };
  vi.stubGlobal('chrome', {
    runtime: { id: 'test', getURL, onMessage: { addListener: onMessage } }, action, tabs,
    commands: { onCommand: { addListener: onCommand } },
    scripting: { executeScript }, storage: { session: { set: vi.fn(async () => {}) } }
  });
  installLauncher();
  const open = (source = tab) => onClick.mock.calls[0]![0](source);
  const sender = { id: 'test', frameId: 2, documentId: 'doc', url: getURL('launcher.html'), tab };
  const claim = (token: string, from = sender) => new Promise(resolve => {
    const result = onMessage.mock.calls[0]![0]({ type: 'open-launcher', token }, from, resolve);
    if (result !== true) resolve(false);
  });
  return { open, command: onCommand.mock.calls[0]?.[0], action, executeScript, sender, claim, tabs };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opens search on the command tab independently of toolbar clicks and ignores the save shortcut', async () => {
  const { command, executeScript, tabs } = setup();
  executeScript.mockResolvedValue([{ result: true }]);
  await command('save-current-page', tab);
  expect(executeScript).not.toHaveBeenCalled();
  await command('open-search', { ...tab, id: 19 });
  expect(tabs.query).not.toHaveBeenCalled();
  expect(executeScript).toHaveBeenCalledTimes(1);
  expect(executeScript.mock.calls[0]![0]).toMatchObject({ target: { tabId: 19 }, func: showLauncher });
});

it('uses the focused window only when the browser omits the command tab', async () => {
  const { command, executeScript, tabs, action } = setup();
  executeScript.mockResolvedValue([{ result: false }]);
  await command('open-search');
  expect(tabs.query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true });
  expect(action.openPopup).toHaveBeenCalledWith({ windowId: tab.windowId });
});

it('only grants the current gesture once to its own embedded document on the same tab and page', async () => {
  const { open, executeScript, sender, action, claim } = setup();
  expect(await claim('unknown')).toBe(false);
  const replies: unknown[] = [];
  executeScript.mockImplementation(async ({ args: [, , token] }) => {
    for (const from of [{ ...sender, frameId: 0 }, { ...sender, url }, { ...sender, tab: { ...tab, id: 8 } },
      { ...sender, tab: { ...tab, url: url + '#else' } }, { ...sender, tab: { ...tab, active: false } }]) {
      replies.push(await claim(token, from));
    }
    replies.push(await claim('wrong'), await claim(token), await claim(token));
    return [{ result: true }];
  });
  await open();
  expect(executeScript.mock.calls[0]![0].args[3]).toMatch(/^[0-9a-f-]{36}$/);
  expect(replies).toEqual([false, false, false, false, false, false, true, false]);
  expect(action.openPopup).not.toHaveBeenCalled();
});

it('keeps the first handshake valid when a second trigger arrives before it', async () => {
  const { open, executeScript, action, claim } = setup();
  // 第一次注入等第二次触发登记完再握手：按旧逻辑第二次会顶掉第一次的令牌，握手被拒后退回原生弹窗。
  let secondStarted!: () => void;
  const started = new Promise<void>(resolve => { secondStarted = resolve; });
  let calls = 0;
  executeScript.mockImplementation(async ({ args: [, , token] }) => {
    if (++calls === 1) { await started; return [{ result: await claim(token) }]; }
    secondStarted();
    return [{ result: true }];
  });
  expect(await Promise.all([open(), open()])).toEqual([undefined, undefined]);
  expect(action.openPopup).not.toHaveBeenCalled();
});

it('keeps the changing launcher frame separate from the non-interactive backdrop', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const attach = vi.spyOn(Element.prototype, 'attachShadow');
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  const animate = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  try {
    const pending = showLauncher(document.URL, 'chrome-extension://test/launcher.html', 'token', 'stamp');
    const root = attach.mock.results[0]!.value as ShadowRoot;
    const frame = root.querySelector('iframe')!;
    expect(root.mode).toBe('closed');
    expect(frame.parentNode).toBe(root);
    expect(frame.previousElementSibling).toHaveStyle({ pointerEvents: 'none', position: 'absolute' });
    expect(animate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pending).toBe(false);
    expect(root.host.isConnected).toBe(false);
  } finally {
    attach.mockRestore();
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    await vi.advanceTimersByTimeAsync(3000);
  }
});

it('opens the native popup if the embedded search never acknowledges the action', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const { open, executeScript, action } = setup();
  // 运行交给浏览器的真实函数；只模拟注入，不替页面预填「失败」的返回值。
  executeScript.mockImplementation(async ({ func, args }: { func: typeof showLauncher; args: Parameters<typeof showLauncher> }) =>
    [{ result: await func(...args) }]);
  const pending = open({ ...tab, url: document.URL });
  expect(document.querySelector('[data-pagecue]')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(3000);
  await pending;
  expect(document.querySelector('[data-pagecue]')).toBeNull();
  expect(action.openPopup).toHaveBeenCalledTimes(1);
  expect(action.openPopup).toHaveBeenCalledWith({ windowId: tab.windowId });
});

it('restores the native popup for a restricted page without leaving the next action bound to it', async () => {
  const { open, action, executeScript, tabs } = setup();
  const internal = { ...tab, url: 'chrome://settings/' };
  tabs.get.mockResolvedValue(internal);
  await open(internal);
  expect(executeScript).not.toHaveBeenCalled();
  expect(action.openPopup).toHaveBeenCalledWith({ windowId: tab.windowId });
  expect(action.setPopup.mock.calls).toEqual([[{ tabId: 4, popup: 'popup.html' }], [{ tabId: 4, popup: '' }]]);
});

it('does not show an outdated popup after switching tabs during injection', async () => {
  const { open, action, executeScript, tabs } = setup();
  executeScript.mockRejectedValue(new Error('Cannot access page'));
  tabs.get.mockResolvedValue({ ...tab, active: false });
  await open();
  expect(action.openPopup).not.toHaveBeenCalled();
  expect(tabs.create).not.toHaveBeenCalled();
});

it('falls back to the native popup when the page cannot host the launcher, even if its address changed', async () => {
  const { open, action, executeScript, tabs } = setup();
  executeScript.mockResolvedValue([{ result: false }]);
  tabs.get.mockResolvedValue({ ...tab, url: url + '#moved' });
  await open();
  expect(action.openPopup).toHaveBeenCalledWith({ windowId: tab.windowId });
  expect(action.setPopup.mock.calls).toEqual([[{ tabId: 4, popup: 'popup.html' }], [{ tabId: 4, popup: '' }]]);
});
