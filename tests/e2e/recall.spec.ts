import { expect, test } from './fixtures/extension';
import { openExtensionPage } from './helpers/extension-pages';

test('starts the search action with no default page access, history or legacy jobs', async ({ context, extensionId }) => {
  const popup = await openExtensionPage(context, extensionId, 'popup.html');
  const manifest = await popup.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.background).toMatchObject({ service_worker: `background-${manifest.version}.js` });
  expect((await popup.evaluate(() => chrome.permissions.getAll())).origins).toEqual([]);
  // 动作由后台处理；只有浏览器受限页才临时挂上原生弹窗。
  expect(manifest.action?.default_popup).toBeFalsy();
  expect(manifest.commands?.['open-search']).toMatchObject({
    description: '唤起搜索', suggested_key: { default: 'Ctrl+Shift+Space' }
  });
  expect(manifest.commands?._execute_action?.suggested_key).toBeUndefined();
  expect(manifest.commands?.['save-current-page']?.suggested_key?.default).toBe('Ctrl+Shift+H');
  expect(manifest.permissions).toEqual(expect.arrayContaining(['activeTab', 'contextMenus']));
  expect(manifest.web_accessible_resources?.flatMap(item => typeof item === 'string' ? item : item.resources)).toEqual(['save.html', 'launcher.html']);
  expect(manifest.optional_permissions).toContain('history');
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(manifest.content_scripts ?? []).toEqual([]);
  expect(manifest.permissions).not.toContain('nativeMessaging');
  expect(await popup.evaluate(() => chrome.permissions.contains({ permissions: ['history'] }))).toBe(false);
  await expect(popup.locator('input').first()).toBeFocused();
  await expect(popup.getByText('也搜浏览历史', { exact: false }).first()).toBeVisible();
  const options = await openExtensionPage(context, extensionId, 'options.html');
  await expect(options.getByText('简述', { exact: false }).first()).toBeVisible();
});

test('finds a bookmark and returns to the exact tab without navigating it', async ({ context, extensionId }) => {
  const url = 'http://siftmark.test:43173/health?source=qa#first';
  const existing = await context.newPage();
  await existing.goto(url);
  const options = await openExtensionPage(context, extensionId, 'options.html');
  const id = await options.evaluate(async link => {
    const bookmark = await chrome.bookmarks.create({ title: '临时校对工具', url: link });
    return bookmark.id;
  }, url);
  const popup = await openExtensionPage(context, extensionId, 'popup.html');
  const input = popup.locator('input').first();
  await input.fill('临时校对工具');
  await expect(popup.getByText('已打开', { exact: false }).first()).toBeVisible();
  const previous = await existing.evaluate(() => performance.timeOrigin);
  await input.press('Enter');
  await expect.poll(() => options.evaluate(async () => {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    return active?.url;
  })).toBe(url);
  expect(await existing.evaluate(() => performance.timeOrigin)).toBe(previous);
  expect(context.pages().filter(p => p.url() === url)).toHaveLength(1);
  const [unchanged] = await options.evaluate(bookmarkId => chrome.bookmarks.get(bookmarkId), id);
  expect(unchanged).toMatchObject({ title: '临时校对工具', url });
});

test('saves a native bookmark once and finds it by its private purpose after closing the page', async ({ context, extensionId }) => {
  const url = 'https://store.siftmark.test/editor?ref=tool#main';
  await context.route('https://store.siftmark.test/**', route => route.fulfill({
    contentType: 'text/html', body: '<title>Studio Canvas</title><input />'
  }));
  const options = await openExtensionPage(context, extensionId, 'options.html');
  const page = await context.newPage();
  await page.goto(url);
  // 让目标网页保持当前标签，与从工具栏打开弹窗时相同。
  const opened = context.waitForEvent('page');
  await options.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html'), active: false }));
  const popup = await opened;
  const bookmarks = () => options.evaluate(link => chrome.bookmarks.search({ url: link }), url);
  await popup.getByRole('button', { name: '收藏此页' }).click();
  await expect.poll(bookmarks).toHaveLength(1);
  const [saved] = await bookmarks();
  expect(saved).toMatchObject({ url, title: 'Studio Canvas' });
  await popup.getByRole('button', { name: '补用途' }).click();
  const purpose = popup.getByRole('textbox', { name: /用途/ });
  await purpose.fill('给商品图换白底');
  await purpose.press('Enter');
  await expect(popup.getByText('给商品图换白底', { exact: true })).toBeVisible();
  await popup.getByRole('button', { name: '收起', exact: true }).click();
  await popup.getByRole('button', { name: '已收藏', exact: true }).click();
  await expect(popup.getByText('给商品图换白底', { exact: true })).toBeVisible();
  await popup.close();
  await page.close();

  const search = await openExtensionPage(context, extensionId, 'popup.html');
  await search.getByRole('textbox', { name: '搜索' }).fill('给商品图换白底');
  await expect(search.getByText('Studio Canvas', { exact: false }).first()).toBeVisible();
  expect(await bookmarks()).toMatchObject([{ id: saved!.id, title: 'Studio Canvas', parentId: saved!.parentId, url }]);
  expect(await options.evaluate(() => chrome.permissions.contains({ permissions: ['history'] }))).toBe(false);
});
