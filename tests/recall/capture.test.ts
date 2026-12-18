import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureAfterForegroundDwell, isSummaryUrlAllowed } from '../../src/recall/capture';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  document.body.innerHTML = '<h1>示例标题</h1><p>正文</p><input value="私有内容">';
  document.head.innerHTML = '<meta name="description" content="简短说明">';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

it('reads only the heading and the description after 10 continuous seconds in the foreground', async () => {
  const pending = captureAfterForegroundDwell(document.URL, 10_000);
  const complete = vi.fn();
  void pending.then(complete);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(complete).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toBe('示例标题 — 简短说明');
});

it('drops an interrupted visit, a sensitive form and editable content', async () => {
  const pending = captureAfterForegroundDwell(document.URL, 10_000);
  await vi.advanceTimersByTimeAsync(9_999);
  window.dispatchEvent(new Event('blur'));
  expect(await pending).toBeNull();
  document.body.innerHTML = '<h1>标题</h1><input autocomplete="one-time-code">';
  expect(await captureAfterForegroundDwell(document.URL, 10_000)).toBeNull();
  document.body.innerHTML = '<div contenteditable><h1>草稿</h1></div>';
  const next = captureAfterForegroundDwell(document.URL, 10_000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await next).toBe('简短说明');
});

it('blocks credentials, private hosts, sensitive routes, and excluded sites including subdomains', () => {
  for (const url of ['file:///test', 'https://user@demo.test/', 'http://localhost/', 'http://192.168.1.2/',
    'https://demo.test/login', 'https://demo.test/#/checkout', 'https://demo.test/?access_token=x',
    'https://demo.test/%E6%94%AF%E4%BB%98', 'https://mail.skip.test/', 'https://skip.test./']) {
    expect(isSummaryUrlAllowed(url, ['skip.test']), url).toBe(false);
  }
  expect(isSummaryUrlAllowed('https://notskip.test/article', ['skip.test'])).toBe(true);
});
