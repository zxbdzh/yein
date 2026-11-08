import { expect, test } from './fixtures/extension';
import { openExtensionPage } from './helpers/extension-pages';

test('captures selected original bodies, returns citations, exports and deletes without removing bookmarks', async ({
  context, extensionId
}) => {
  await context.route('https://knowledge.example.test/guide', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="zh"><head><meta charset="UTF-8"><title>类型知识</title></head><body><main><h1>类型收窄</h1><p>TypeScript 通过控制流分析实施类型收窄，避免字符串与数字混用。</p><p>这是一份原文引用验收资料。</p></main></body></html>'
  }));
  const article = await context.newPage();
  await article.goto('https://knowledge.example.test/guide');
  const options = await openExtensionPage(context, extensionId, 'options.html');
  const bookmarkId = await options.evaluate(async () => {
    const root = (await chrome.bookmarks.getTree())[0]?.children?.find(node => !node.url);
    if (!root) throw new Error('Missing native bookmark folder');
    const folder = await chrome.bookmarks.create({ parentId: root.id, title: '知识库验收范围' });
    return (await chrome.bookmarks.create({
      parentId: folder.id, title: '知识正文', url: 'https://knowledge.example.test/guide'
    })).id;
  });
  await options.reload();
  const section = options.getByRole('region', { name: '正文知识库' });
  await expect(section).toBeVisible();
  await section.getByRole('checkbox', { name: '开启正文知识库' }).check();
  await section.getByRole('checkbox', { name: /知识库验收范围/ }).check();
  await section.getByRole('button', { name: '保存知识库设置' }).click();
  await section.getByRole('button', { name: '采集所选目录正文' }).click();
  await expect(section.getByRole('table', { name: '已保存正文' })).toContainText('知识正文');
  await expect(section.getByRole('table', { name: '已保存正文' })).toContainText('仅关键词');
  const popup = await openExtensionPage(context, extensionId, 'popup.html');
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({
    type: 'knowledge-management', input: { action: 'status' }
  }))).toMatchObject({ ok: false });
  await popup.close();
  const download = options.waitForEvent('download');
  await section.getByRole('button', { name: '导出正文备份' }).click();
  expect((await download).suggestedFilename()).toContain('siftmark-knowledge');
  await section.getByRole('heading', { name: '正文知识库' }).scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('knowledge-desktop.png') });
  await options.setViewportSize({ width: 390, height: 844 });
  expect(await section.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await section.getByRole('heading', { name: '正文知识库' }).scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('knowledge-mobile.png') });
  await section.getByRole('button', { name: '删除正文 知识正文' }).click();
  await section.getByRole('dialog').getByRole('button', { name: '确认操作' }).click();
  await expect(section.getByRole('table', { name: '已保存正文' })).not.toContainText('知识正文');
  expect(await options.evaluate(id => chrome.bookmarks.get(id), bookmarkId)).toHaveLength(1);
  expect(await article.title()).toBe('类型知识');
});
