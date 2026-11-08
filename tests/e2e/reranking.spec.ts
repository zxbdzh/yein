import { expect, test } from './fixtures/extension';
import { openExtensionPage } from './helpers/extension-pages';

test('configures content permission and reranks manager search using a controlled endpoint', async ({
  context, extensionId
}) => {
  let requests = 0;
  await context.route('https://rank.example.test/v2/rerank', async route => {
    requests++;
    const request = route.request().postDataJSON() as {
      documents: string[]; query: string; model: string
    };
    expect(request.query).toBe('TypeScript');
    expect(request.model).toBe('test-rank');
    expect(request.documents).toHaveLength(2);
    expect(JSON.stringify(request)).not.toContain('private-token');
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }]
      })
    });
  });
  const options = await openExtensionPage(context, extensionId, 'options.html');
  await options.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree();
    const parent = tree[0]?.children?.find(node => !node.url);
    if (!parent) throw new Error('Missing bookmark folder');
    const folder = await chrome.bookmarks.create({ parentId: parent.id, title: 'TDD 重排' });
    await chrome.bookmarks.create({
      parentId: folder.id, title: 'TypeScript', url: 'https://example.com/first?token=private-token'
    });
    await chrome.bookmarks.create({
      parentId: folder.id, title: 'TypeScript 入门', url: 'https://example.com/second'
    });
  });
  const section = options.getByRole('region', { name: '搜索重排模型' });
  await expect(section).toBeVisible();
  await section.getByRole('textbox', { name: '重排端点' }).fill('https://rank.example.test/v2/rerank');
  await section.getByRole('textbox', { name: '重排模型' }).fill('test-rank');
  await section.getByRole('checkbox', {
    name: '允许将查询和候选标题、标签、摘要发送到此端点'
  }).check();
  await section.getByRole('checkbox', { name: '启用搜索重排' }).check();
  await section.getByRole('button', { name: '保存重排设置' }).click();
  await expect(section.getByRole('status')).toContainText('已保存');
  await section.scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('rerank-settings-desktop.png') });
  await options.setViewportSize({ width: 390, height: 844 });
  expect(await section.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await section.scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('rerank-settings-mobile.png') });
  await options.setViewportSize({ width: 1280, height: 900 });

  const manager = await openExtensionPage(context, extensionId, 'manager.html');
  await manager.getByRole('searchbox').fill('TypeScript');
  await expect(manager.getByRole('status', { name: '搜索排序状态' })).toContainText('已按模型重排');
  await expect(manager.locator('.bookmark-tree-row[data-folder="false"] .tree-title > span').first()).toHaveText('TypeScript 入门');
  expect(requests).toBe(1);

  await context.route('https://rank.example.test/v2/rerank', route => route.fulfill({
    status: 503, body: 'controlled error'
  }));
  await manager.getByRole('searchbox').fill('');
  await expect(manager.getByRole('status', { name: '搜索排序状态' })).toBeEmpty();
  await manager.getByRole('searchbox').fill('TypeScript');
  await expect(manager.getByRole('status', { name: '搜索排序状态' })).toContainText('已使用原排序');
  await expect(manager.locator('.bookmark-tree-row[data-folder="false"] .tree-title > span').first()).toHaveText('TypeScript');
});
