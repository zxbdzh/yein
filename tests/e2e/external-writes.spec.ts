import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extensionPath } from './fixtures/extension';
import { openExtensionPage } from './helpers/extension-pages';

// 只在临时扩展副本替换原生端口；授权、应用服务、数据库和 Chrome 书签 API 均使用实际实现。
const nativeBoundary = `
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
    if (message?.type !== '__siftmark_test_native_request') return;
    if (!sender.url?.startsWith(chrome.runtime.getURL('options.html')) || !currentPort) {
      respond({ ok: false, error: { code: 'unavailable' } });
      return;
    }
    const id = crypto.randomUUID();
    replies.set(id, respond);
    currentPort.deliver({
      kind: 'call', version: 1, id,
      credentials: message.credentials, request: message.request
    });
    return true;
  });
})();
`;

async function invoke(page: Page, credentials: Record<string, string>, request: unknown) {
  return page.evaluate(({ credentials, request }) => chrome.runtime.sendMessage({
    type: '__siftmark_test_native_request', credentials, request
  }), { credentials, request });
}

test('executes scoped writes through the native bridge and preserves idempotency after browser restart', async () => {
  const taskDirectory = await mkdtemp(path.join(tmpdir(), 'siftmark-external-write-browser-'));
  const relativePath = path.relative(path.resolve(tmpdir()), path.resolve(taskDirectory));
  if (!relativePath || relativePath.startsWith('..')) throw new Error('Unexpected temporary directory');
  const clone = path.join(taskDirectory, 'extension');
  await cp(extensionPath, clone, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(clone, 'manifest.json'), 'utf8'));
  const background = path.join(clone, manifest.background.service_worker);
  await writeFile(background, nativeBoundary + await readFile(background, 'utf8'));
  const launch = () => chromium.launchPersistentContext(path.join(taskDirectory, 'profile'), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${clone}`, `--load-extension=${clone}`]
  });
  let context: BrowserContext | undefined;
  try {
    context = await launch();
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    let options = await openExtensionPage(context, extensionId, 'options.html');
    const folderId = await options.evaluate(async () => {
      const tree = await chrome.bookmarks.getTree();
      const parent = tree[0]?.children?.find(node => !node.url);
      if (!parent) throw new Error('Missing native bookmark folder');
      return (await chrome.bookmarks.create({ parentId: parent.id, title: 'TDD 写入范围' })).id;
    });
    await options.reload();
    await options.getByRole('checkbox', { name: '开启外部 AI 连接', exact: true }).check();
    await expect(options.getByRole('status').filter({ hasText: '本机组件已连接' })).toBeVisible();
    await options.getByRole('textbox', { name: '客户端名称' }).fill('写入验收客户端');
    await options.getByRole('textbox', { name: 'MCP 服务文件' }).fill('C:\\Siftmark\\server.cjs');
    await options.getByRole('region', { name: '外部 AI 连接' }).getByRole('checkbox', { name: /TDD 写入范围/ }).check();
    await options.getByRole('checkbox', { name: '允许单条收藏写入' }).check();
    await options.getByRole('button', { name: '创建配对配置' }).click();
    const configField = options.getByRole('textbox', { name: 'MCP 客户端配置' });
    await expect(configField).toBeVisible();
    const config = JSON.parse(await configField.inputValue()).mcpServers.siftmark.env;
    const credentials = {
      instanceId: config.SIFTMARK_INSTANCE_ID, clientId: config.SIFTMARK_CLIENT_ID, token: config.SIFTMARK_TOKEN
    };
    await options.getByRole('button', { name: '隐藏配对配置' }).click();
    const save = {
      tool: 'siftmark_save_bookmark',
      input: {
        requestId: crypto.randomUUID(), parentId: folderId,
        title: '最初的收藏', url: 'https://example.com/external-write'
      }
    };
    const saved = await invoke(options, credentials, save);
    expect(saved).toMatchObject({ ok: true, data: { state: 'succeeded' } });
    const bookmarkId = saved.data.bookmarkId as string;
    expect(await invoke(options, credentials, save)).toEqual(saved);
    const folder = await invoke(options, credentials, {
      tool: 'siftmark_create_folder',
      input: { requestId: crypto.randomUUID(), parentId: folderId, title: '分类目录' }
    });
    expect(folder).toMatchObject({ ok: true });
    const original = await invoke(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    });
    const moved = await invoke(options, credentials, {
      tool: 'siftmark_move_bookmark',
      input: {
        requestId: crypto.randomUUID(), id: bookmarkId, parentId: folder.data.bookmarkId,
        expected: original.data.expected
      }
    });
    expect(moved).toMatchObject({ ok: true });
    const afterMove = await invoke(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    });
    const renamed = await invoke(options, credentials, {
      tool: 'siftmark_rename_bookmark',
      input: {
        requestId: crypto.randomUUID(), id: bookmarkId,
        title: 'AI 整理后的标题', expected: afterMove.data.expected
      }
    });
    expect(renamed).toMatchObject({ ok: true });
    const afterRename = await invoke(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    });
    const tagged = await invoke(options, credentials, {
      tool: 'siftmark_set_tags',
      input: {
        requestId: crypto.randomUUID(), id: bookmarkId, tags: ['验收标签'],
        expectedTags: [], expected: afterRename.data.expected
      }
    });
    expect(tagged).toMatchObject({ ok: true });
    expect(await invoke(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    })).toMatchObject({ ok: true, data: { bookmark: { title: 'AI 整理后的标题', tags: ['验收标签'] } } });
    expect(await invoke(options, credentials, {
      tool: 'siftmark_undo_operation',
      input: { requestId: crypto.randomUUID(), operationId: tagged.data.operationId }
    })).toMatchObject({ ok: true });
    expect(await invoke(options, credentials, {
      tool: 'siftmark_get_bookmark', input: { id: bookmarkId }
    })).toMatchObject({ ok: true, data: { bookmark: { tags: [] } } });
    await options.getByRole('button', { name: '关闭 写入验收客户端 的写入权限' }).click();
    expect(await invoke(options, credentials, {
      tool: 'siftmark_create_folder',
      input: { requestId: crypto.randomUUID(), parentId: folderId, title: '不得创建' }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await invoke(options, credentials, { tool: 'siftmark_status', input: {} }))
      .toMatchObject({ ok: true, data: { readOnly: true } });
    await options.getByRole('button', { name: '允许 写入验收客户端 写入' }).click();
    await context.close();
    context = await launch();
    options = await openExtensionPage(context, extensionId, 'options.html');
    await expect(options.getByRole('status').filter({ hasText: '本机组件已连接' })).toBeVisible();
    expect(await invoke(options, credentials, save)).toEqual(saved);
    expect(await options.evaluate(async id =>
      (await chrome.bookmarks.getSubTree(id))[0]?.children?.filter(node =>
        node.url === 'https://example.com/external-write').length, String(folder.data.bookmarkId)
    )).toBe(1);
    const access = options.getByRole('region', { name: '外部 AI 连接' });
    await access.getByRole('heading', { name: '已授权客户端' }).scrollIntoViewIfNeeded();
    await options.screenshot({ path: test.info().outputPath('external-writes-audit-desktop.png') });
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await access.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await access.getByRole('heading', { name: '已授权客户端' }).scrollIntoViewIfNeeded();
    await options.screenshot({ path: test.info().outputPath('external-writes-audit-mobile.png') });
    await options.getByRole('button', { name: '撤销 写入验收客户端 的授权' }).click();
    expect(await invoke(options, credentials, { tool: 'siftmark_status', input: {} }))
      .toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  } finally {
    await context?.close();
    await rm(taskDirectory, { recursive: true, force: true });
  }
});

test('requires trusted plan approval, executes the approved batch and undoes it in reverse', async () => {
  const taskDirectory = await mkdtemp(path.join(tmpdir(), 'siftmark-external-plan-browser-'));
  const relativePath = path.relative(path.resolve(tmpdir()), path.resolve(taskDirectory));
  if (!relativePath || relativePath.startsWith('..')) throw new Error('Unexpected temporary directory');
  const clone = path.join(taskDirectory, 'extension');
  await cp(extensionPath, clone, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(clone, 'manifest.json'), 'utf8'));
  const background = path.join(clone, manifest.background.service_worker);
  await writeFile(background, nativeBoundary + await readFile(background, 'utf8'));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(path.join(taskDirectory, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${clone}`, `--load-extension=${clone}`]
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const options = await openExtensionPage(context, extensionId, 'options.html');
    const seed = await options.evaluate(async () => {
      const root = (await chrome.bookmarks.getTree())[0]?.children?.find(node => !node.url);
      if (!root) throw new Error('Missing bookmark folder');
      const folder = await chrome.bookmarks.create({ parentId: root.id, title: '批量验收范围' });
      const first = await chrome.bookmarks.create({ parentId: folder.id, title: '第一篇资料', url: 'https://example.com/plan/1' });
      const second = await chrome.bookmarks.create({ parentId: folder.id, title: '第二篇资料', url: 'https://example.com/plan/2' });
      return { folderId: folder.id, ids: [first.id, second.id] };
    });
    await options.reload();
    await options.getByRole('checkbox', { name: '开启外部 AI 连接', exact: true }).check();
    await options.getByRole('textbox', { name: '客户端名称' }).fill('批量验收客户端');
    await options.getByRole('textbox', { name: 'MCP 服务文件' }).fill('C:\\Siftmark\\server.cjs');
    await options.getByRole('region', { name: '外部 AI 连接' }).getByRole('checkbox', { name: /批量验收范围/ }).check();
    await options.getByRole('checkbox', { name: '允许单条收藏写入' }).check();
    await options.getByRole('button', { name: '创建配对配置' }).click();
    const field = options.getByRole('textbox', { name: 'MCP 客户端配置' });
    await expect(field).toBeVisible();
    const config = JSON.parse(await field.inputValue()).mcpServers.siftmark.env;
    const credentials = { instanceId: config.SIFTMARK_INSTANCE_ID, clientId: config.SIFTMARK_CLIENT_ID, token: config.SIFTMARK_TOKEN };
    await options.getByRole('button', { name: '隐藏配对配置' }).click();
    await options.getByRole('button', { name: '允许 批量验收客户端 批量执行' }).click();
    const first = await invoke(options, credentials, { tool: 'siftmark_get_bookmark', input: { id: seed.ids[0] } });
    const second = await invoke(options, credentials, { tool: 'siftmark_get_bookmark', input: { id: seed.ids[1] } });
    const proposal = await invoke(options, credentials, {
      tool: 'siftmark_propose_plan', input: {
        requestId: crypto.randomUUID(), title: '整理开发资料',
        items: [
          { id: 'folder', tool: 'siftmark_create_folder', input: { parentId: seed.folderId, title: '开发分类' }, reason: '把两篇资料归到同一分类' },
          { id: 'first', tool: 'siftmark_move_bookmark', input: { id: seed.ids[0], parentId: '$folder', expected: first.data.expected } },
          { id: 'second', tool: 'siftmark_move_bookmark', input: { id: seed.ids[1], parentId: '$folder', expected: second.data.expected } }
        ]
      }
    });
    expect(proposal).toMatchObject({ ok: true, data: { state: 'pending' } });
    const identity = {
      planId: proposal.data.planId, version: proposal.data.version, contentHash: proposal.data.contentHash
    };
    expect(await invoke(options, credentials, {
      tool: 'siftmark_execute_plan', input: { ...identity, requestId: crypto.randomUUID() }
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const popup = await openExtensionPage(context, extensionId, 'popup.html');
    expect(await popup.evaluate(identity => chrome.runtime.sendMessage({
      type: 'external-access', input: { action: 'approve-plan', ...identity }
    }), identity)).toMatchObject({ ok: false });
    await popup.close();
    const approve = options.getByRole('button', { name: '批准并执行 整理开发资料' });
    await expect(approve).toBeVisible();
    await options.getByText('查看全部 3 项改动', { exact: true }).click();
    await expect(options.getByText('第一篇资料', { exact: true })).toBeVisible();
    await approve.scrollIntoViewIfNeeded();
    await options.screenshot({ path: test.info().outputPath('external-plan-review-desktop.png') });
    await options.setViewportSize({ width: 390, height: 844 });
    const access = options.getByRole('region', { name: '外部 AI 连接' });
    expect(await access.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await approve.scrollIntoViewIfNeeded();
    await options.screenshot({ path: test.info().outputPath('external-plan-review-mobile.png') });
    await approve.click();
    await expect.poll(async () => (await invoke(options, credentials, {
      tool: 'siftmark_get_plan', input: { planId: identity.planId }
    })).data.state).toBe('completed');
    const moved = await options.evaluate(ids => chrome.bookmarks.get(ids), seed.ids);
    expect(moved[0]?.parentId).toBe(moved[1]?.parentId);
    expect(moved[0]?.parentId).not.toBe(seed.folderId);
    await options.getByRole('button', { name: '撤销批次 整理开发资料' }).click();
    await expect.poll(async () => (await invoke(options, credentials, {
      tool: 'siftmark_get_plan', input: { planId: identity.planId }
    })).data.state).toBe('undone');
    expect(await options.evaluate(ids => chrome.bookmarks.get(ids), seed.ids))
      .toMatchObject([{ parentId: seed.folderId }, { parentId: seed.folderId }]);
  } finally {
    await context?.close();
    await rm(taskDirectory, { recursive: true, force: true });
  }
});
