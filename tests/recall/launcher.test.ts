// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { installLauncher } from '../../src/recall/launcher';

const url = 'https://example.test/demo';
const tab = { id: 4, url, active: true, windowId: 12 };
function setup() {
  const onMessage = vi.fn(), onClick = vi.fn();
  const getURL = (name: string) => 'chrome-extension://test/' + name;
  const action = { onClicked: { addListener: onClick }, openPopup: vi.fn(), setPopup: vi.fn(async () => {}) };
  const executeScript = vi.fn();
  const tabs = { get: vi.fn(async () => tab), create: vi.fn() };
  vi.stubGlobal('chrome', {
    runtime: { id: 'test', getURL, onMessage: { addListener: onMessage } }, action, tabs,
    scripting: { executeScript }, storage: { session: { set: vi.fn(async () => {}) } }
  });
  installLauncher();
  const open = (source = tab) => onClick.mock.calls[0]![0](source);
  const sender = { id: 'test', frameId: 2, documentId: 'doc', url: getURL('launcher.html'), tab };
  const claim = (token: string, from = sender) => new Promise(resolve => {
    const result = onMessage.mock.calls[0]![0]({ type: 'open-launcher', token }, from, resolve);
    if (result !== true) resolve(false);
  });
  return { open, action, executeScript, sender, claim, tabs };
}
afterEach(() => vi.unstubAllGlobals());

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
