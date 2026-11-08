import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extensionPath } from './fixtures/extension';
import { openExtensionPage } from './helpers/extension-pages';

test('pairs with explicit writes, persists grant toggles across browser restarts and revokes the client', async () => {
  const profileDirectory = await mkdtemp(path.join(tmpdir(), 'siftmark-mcp-browser-'));
  const relativePath = path.relative(path.resolve(tmpdir()), path.resolve(profileDirectory));
  if (!relativePath || relativePath.startsWith('..')) throw new Error('Unexpected temporary profile path');
  const launch = () => chromium.launchPersistentContext(profileDirectory, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  });
  let context: BrowserContext | undefined;
  try {
  context = await launch();
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;
  let options = await openExtensionPage(context, extensionId, 'options.html');
  await options.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree();
    const parent = tree[0]?.children?.find(node => !node.url);
    if (!parent) throw new Error('Missing bookmark folder');
    await chrome.bookmarks.create({ parentId: parent.id, title: 'TDD 工作目录' });
  });
  await options.reload();
  await expect(options.getByRole('heading', { name: '外部 AI 连接' })).toBeVisible();
  let enabled = options.getByRole('checkbox', { name: '开启外部 AI 连接' });
  await expect(enabled).toBeEnabled();
  await enabled.check();
  await options.getByRole('textbox', { name: '客户端名称' }).fill('TDD 客户端');
  await options.getByRole('textbox', { name: 'MCP 服务文件' }).fill('C:\\Siftmark\\server.cjs');
  await options.getByRole('region', { name: '外部 AI 连接' }).getByRole('checkbox', { name: /TDD 工作目录/ }).check();
  const grantWrites = options.getByRole('checkbox', { name: '允许单条收藏写入' });
  const grantBatch = options.getByRole('checkbox', { name: '允许批量执行（需设置页审核）' });
  await expect(grantWrites).not.toBeChecked();
  await expect(grantBatch).not.toBeChecked();
  await expect(grantBatch).toBeDisabled();
  await expect(options.getByRole('checkbox', { name: '允许读取私人笔记' })).not.toBeChecked();
  await grantWrites.check();
  await grantBatch.check();
  await options.getByRole('button', { name: '创建配对配置' }).click();
  let configField = options.getByRole('textbox', { name: 'MCP 客户端配置' });
  await expect(configField).toBeVisible();
  const credentials = JSON.parse(await configField.inputValue()).mcpServers.siftmark.env;
  expect(credentials.SIFTMARK_TOKEN).toHaveLength(64);
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的写入权限' })).toBeVisible();
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的批量权限' })).toBeVisible();
  await expect(options.getByText('暂无外部写入记录')).toBeVisible();

  const popup = await openExtensionPage(context, extensionId, 'popup.html');
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({
    type: 'external-access', input: { action: 'status' }
  }))).toMatchObject({ ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' });
  expect(await popup.evaluate(clientId => chrome.runtime.sendMessage({
    type: 'external-access', input: { action: 'set-write-access', clientId, allowWrites: false }
  }), credentials.SIFTMARK_CLIENT_ID)).toMatchObject({
    ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权'
  });
  const identity = { planId: crypto.randomUUID(), version: 1, contentHash: 'a'.repeat(64) };
  for (const input of [
    { action: 'set-batch-access', clientId: credentials.SIFTMARK_CLIENT_ID, allowBatchWrites: false },
    ...['approve-plan', 'reject-plan', 'execute-plan'].map(action => ({ action, ...identity })),
    ...['cancel-plan', 'undo-plan'].map(action => ({ action, planId: identity.planId }))
  ]) {
    expect(await popup.evaluate(input => chrome.runtime.sendMessage({ type: 'external-access', input }), input))
      .toMatchObject({ ok: false, error: '仅允许当前扩展设置页管理外部 AI 授权' });
  }
  await popup.close();

  await context.close();
  context = await launch();
  options = await openExtensionPage(context, extensionId, 'options.html');
  enabled = options.getByRole('checkbox', { name: '开启外部 AI 连接' });
  configField = options.getByRole('textbox', { name: 'MCP 客户端配置' });
  await expect(enabled).toBeChecked();
  await expect(configField).not.toBeVisible();
  await expect(options.getByRole('checkbox', { name: '允许单条收藏写入' })).not.toBeChecked();
  await expect(options.getByRole('checkbox', { name: '允许批量执行（需设置页审核）' })).not.toBeChecked();
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的批量权限' })).toBeVisible();
  await options.getByRole('button', { name: '关闭 TDD 客户端 的批量权限' }).click();
  await options.getByRole('button', { name: '允许 TDD 客户端 批量执行' }).click();
  const disableWrites = options.getByRole('button', { name: '关闭 TDD 客户端 的写入权限' });
  await expect(disableWrites).toBeVisible();
  await expect(disableWrites.locator('..')).toContainText('可写');
  await disableWrites.click();
  await expect(options.getByRole('button', { name: '允许 TDD 客户端 写入' })).toBeVisible();
  await expect(options.getByRole('button', { name: '允许 TDD 客户端 批量执行' })).toBeDisabled();

  // 沿用独立临时 profile，重启后核验关闭写入的持久化以及客户端仍保留授权。
  await context.close();
  context = await launch();
  options = await openExtensionPage(context, extensionId, 'options.html');
  enabled = options.getByRole('checkbox', { name: '开启外部 AI 连接' });
  await expect(enabled).toBeChecked();
  await expect(options.getByRole('textbox', { name: 'MCP 客户端配置' })).not.toBeVisible();
  const enableWrites = options.getByRole('button', { name: '允许 TDD 客户端 写入' });
  await expect(enableWrites).toBeVisible();
  await expect(enableWrites.locator('..')).toContainText('只读');
  await enableWrites.click();
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的写入权限' })).toBeVisible();
  await expect(options.getByRole('button', { name: '允许 TDD 客户端 批量执行' })).toBeEnabled();
  await options.getByRole('button', { name: '允许 TDD 客户端 批量执行' }).click();
  await options.reload();
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的写入权限' })).toBeVisible();
  await expect(options.getByRole('button', { name: '关闭 TDD 客户端 的批量权限' })).toBeVisible();
  const revoke = options.getByRole('button', { name: '撤销 TDD 客户端 的授权' });
  await expect(revoke).toBeVisible();
  const section = options.getByRole('region', { name: '外部 AI 连接' });
  const folders = await section.getByRole('group', { name: '允许访问的目录' }).boundingBox();
  const notes = await section.getByRole('checkbox', { name: '允许读取私人笔记' }).boundingBox();
  expect(folders).not.toBeNull();
  expect(notes).not.toBeNull();
  expect(notes!.y).toBeGreaterThanOrEqual(folders!.y + folders!.height);
  await section.getByRole('heading', { name: '外部 AI 连接' }).scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('external-access-settings.png') });
  await options.setViewportSize({ width: 390, height: 844 });
  expect(await section.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await section.getByRole('group', { name: '配对新客户端' }).scrollIntoViewIfNeeded();
  await options.screenshot({ path: test.info().outputPath('external-access-settings-mobile.png') });
  await revoke.click();
  await expect(revoke).not.toBeVisible();
  await enabled.uncheck();
  await expect(enabled).not.toBeChecked();
  await options.reload();
  await expect(enabled).not.toBeChecked();
  } finally {
    await context?.close();
    await rm(profileDirectory, { recursive: true, force: true });
  }
});

// 只替换临时扩展副本中的 Native Messaging 端口，其余授权、方案服务和 Chrome 书签均走真实实现。
const batchNativeBoundary = `
(() => {
  let currentPort;
  const replies = new Map();
  chrome.runtime.connectNative = name => {
    if (name !== 'com.siftmark.bridge') throw new Error('Unavailable test host');
    const messages = new Set();
    const disconnected = new Set();
    const port = {
      onMessage: { addListener: listener => messages.add(listener) },
      onDisconnect: { addListener: listener => disconnected.add(listener) },
      disconnect() {
        if (currentPort === port) currentPort = undefined;
        for (const listener of disconnected) listener();
      },
      postMessage(message) {
        if (message.kind === 'hello') queueMicrotask(() => {
          for (const listener of messages) listener({
            kind: 'ready', version: 1, instanceId: message.instanceId
          });
        });
        else if (message.kind === 'result') {
          const respond = replies.get(message.id);
          replies.delete(message.id);
          respond?.(message.result);
        }
      },
      deliver(message) { for (const listener of messages) listener(message); }
    };
    currentPort = port;
    return port;
  };
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== '__siftmark_test_batch_native') return;
    if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('options.html') || !currentPort) {
      respond({ ok: false, error: { code: 'unavailable' } });
      return;
    }
    const id = crypto.randomUUID();
    replies.set(id, respond);
    currentPort.deliver({ kind: 'call', version: 1, id, credentials: message.credentials, request: message.request });
    return true;
  });
})();
`;

async function invokeBatch(page: Page, credentials: Record<string, string>, request: unknown) {
  return page.evaluate(({ credentials, request }) => chrome.runtime.sendMessage({
    type: '__siftmark_test_batch_native', credentials, request
  }), { credentials, request });
}

test('reviews real native proposals, rejects stale approval, executes approved changes and undoes their items', async () => {
  const taskDirectory = await mkdtemp(path.join(tmpdir(), 'siftmark-batch-review-browser-'));
  const relativePath = path.relative(path.resolve(tmpdir()), path.resolve(taskDirectory));
  if (!relativePath || relativePath.startsWith('..')) throw new Error('Unexpected temporary directory');
  const clone = path.join(taskDirectory, 'extension');
  await cp(extensionPath, clone, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(clone, 'manifest.json'), 'utf8'));
  const background = path.join(clone, manifest.background.service_worker);
  await writeFile(background, batchNativeBoundary + await readFile(background, 'utf8'));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(path.join(taskDirectory, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${clone}`, `--load-extension=${clone}`]
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const options = await openExtensionPage(context, extensionId, 'options.html');
    const bookmarkId = await options.evaluate(async () => {
      const tree = await chrome.bookmarks.getTree();
      const parent = tree[0]?.children?.find(node => !node.url);
      if (!parent) throw new Error('Missing bookmark root');
      const folder = await chrome.bookmarks.create({ parentId: parent.id, title: 'TDD 批量审核范围' });
      const bookmark = await chrome.bookmarks.create({
        parentId: folder.id, title: '批量原标题', url: 'https://example.com/batch-review'
      });
      return bookmark.id;
    });
    await options.reload();
    await options.getByRole('checkbox', { name: '开启外部 AI 连接', exact: true }).check();
    await expect(options.getByRole('status').filter({ hasText: '本机组件已连接' })).toBeVisible();
    await options.getByRole('textbox', { name: '客户端名称' }).fill('批量验收客户端');
    await options.getByRole('textbox', { name: 'MCP 服务文件' }).fill('C:\\siftmark\\server.cjs');
    await options.getByRole('region', { name: '外部 AI 连接' }).getByRole('checkbox', { name: /TDD 批量审核范围/ }).check();
    await options.getByRole('checkbox', { name: '允许单条收藏写入' }).check();
    await options.getByRole('checkbox', { name: '允许批量执行（需设置页审核）' }).check();
    await options.getByRole('button', { name: '创建配对配置' }).click();
    const configField = options.getByRole('textbox', { name: 'MCP 客户端配置' });
    await expect(configField).toBeVisible();
    const config = JSON.parse(await configField.inputValue()).mcpServers.siftmark.env;
    const credentials = {
      instanceId: config.SIFTMARK_INSTANCE_ID, clientId: config.SIFTMARK_CLIENT_ID, token: config.SIFTMARK_TOKEN
    };
    await options.getByRole('button', { name: '隐藏配对配置' }).click();
    const original = await invokeBatch(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    });
    expect(original).toMatchObject({ ok: true });
    const items = [{
      id: 'rename', tool: 'siftmark_rename_bookmark', reason: '统一主题命名',
      input: { id: bookmarkId, title: '批量新标题', expected: original.data.expected }
    }];
    const proposal = await invokeBatch(options, credentials, {
      tool: 'siftmark_propose_plan', input: { requestId: crypto.randomUUID(), title: '批量审核验收', items }
    });
    expect(proposal).toMatchObject({ ok: true, data: { state: 'pending' } });
    const identity = {
      planId: proposal.data.planId, version: proposal.data.version, contentHash: proposal.data.contentHash
    };
    const review = options.getByRole('article', { name: '批量审核验收' });
    await expect(review).toBeVisible();
    await review.getByText('查看全部 1 项改动').click();
    await expect(review.getByText('客户端：批量验收客户端')).toBeVisible();
    await expect(review.getByText('原因：统一主题命名')).toBeVisible();
    await expect(review.getByLabel('修改前快照')).toContainText('批量原标题');
    await expect(review.getByLabel('目标修改')).toContainText('批量新标题');
    await expect(review).not.toContainText(credentials.token);
    await expect(review).not.toContainText('requestId');
    expect(await options.evaluate(async id => (await chrome.bookmarks.get(id))[0]?.title, bookmarkId))
      .toBe('批量原标题');
    expect(await invokeBatch(options, credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    }))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await invokeBatch(options, credentials, { tool: 'siftmark_approve_plan', input: identity }))
      .toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    const updated = await invokeBatch(options, credentials, {
      tool: 'siftmark_update_plan', input: {
        requestId: crypto.randomUUID(), planId: identity.planId, expectedVersion: identity.version,
        title: '批量审核验收', items: [{ ...items[0], reason: '更新后的审核理由' }]
      }
    });
    expect(updated).toMatchObject({ ok: true, data: { version: 2 } });
    expect(await options.evaluate(identity => chrome.runtime.sendMessage({
      type: 'external-access', input: { action: 'approve-plan', ...identity }
    }), identity)).toMatchObject({ ok: false, error: '方案已变化或失效，请刷新后重新审核' });
    await options.getByRole('button', { name: '检查连接' }).click();
    await expect(review.getByText('版本：2')).toBeVisible();
    await expect(review.getByText('原因：更新后的审核理由')).toBeVisible();
    await review.getByRole('button', { name: '批准并执行 批量审核验收' }).click();
    await expect.poll(() => options.evaluate(async id => (await chrome.bookmarks.get(id))[0]?.title, bookmarkId))
      .toBe('批量新标题');
    await expect(review.getByText('已完成', { exact: true })).toBeVisible();
    await review.getByRole('button', { name: '撤销批次 批量审核验收' }).click();
    await expect.poll(() => options.evaluate(async id => (await chrome.bookmarks.get(id))[0]?.title, bookmarkId))
      .toBe('批量原标题');
    await expect(review.getByText('撤销状态：成功')).toBeVisible();
    const rejected = await invokeBatch(options, credentials, {
      tool: 'siftmark_propose_plan',
      input: { requestId: crypto.randomUUID(), title: '拒绝审核验收', items }
    });
    expect(rejected).toMatchObject({ ok: true, data: { state: 'pending' } });
    const rejection = options.getByRole('article', { name: '拒绝审核验收' });
    await rejection.getByRole('button', { name: '拒绝 拒绝审核验收' }).click();
    await expect(rejection.locator(':scope > p').filter({ hasText: /^已取消$/ })).toBeVisible();
    expect(await options.evaluate(async id => (await chrome.bookmarks.get(id))[0]?.title, bookmarkId))
      .toBe('批量原标题');
    await options.setViewportSize({ width: 390, height: 844 });
    await review.scrollIntoViewIfNeeded();
    const access = options.getByRole('region', { name: '外部 AI 连接' });
    expect(await access.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await options.screenshot({ path: test.info().outputPath('external-batch-review-mobile.png') });
  } finally {
    await context?.close();
    await rm(taskDirectory, { recursive: true, force: true });
  }
});
