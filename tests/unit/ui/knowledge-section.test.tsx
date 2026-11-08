import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeSection } from '../../../src/ui/options/KnowledgeSection';
import { DEFAULT_KNOWLEDGE_SETTINGS } from '../../../src/knowledge/settings';
import type { KnowledgeBackup, KnowledgeStatus } from '../../../src/knowledge/service';
import type { KnowledgeManagementResponse } from '../../../src/knowledge/management';

let current: KnowledgeStatus;
const sendMessage = vi.fn();

beforeEach(() => {
  current = makeStatus();
  sendMessage.mockReset();
  sendMessage.mockImplementation(async () => ({ ok: true, status: current }));
  vi.stubGlobal('browser', { runtime: { sendMessage } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('knowledge settings section', () => {
  it('loads through the management channel and defaults to independent opt-in body permissions', async () => {
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'knowledge-management', input: { action: 'status' }
    });
    expect(screen.getByLabelText('开启正文知识库')).not.toBeChecked();
    expect(screen.getByLabelText('自动采集新收藏正文')).not.toBeChecked();
    expect(screen.getByLabelText('允许将正文片段发送到嵌入模型')).not.toBeChecked();
    expect(screen.getByLabelText('允许将正文片段发送到重排模型')).not.toBeChecked();
    expect(screen.getByLabelText('容量上限（MiB）')).toHaveValue(64);
    expect(screen.getByLabelText('嵌入模型档案 ID')).toHaveValue('');
    expect(screen.getByText(/留空使用现有 embedding 分配/)).toBeVisible();
    expect(screen.getByText(/尚未分配嵌入模型/)).toBeVisible();
    expect(screen.getByText(/恢复仅匹配现有授权 URL，不创建书签/)).toBeVisible();
    expect(screen.getByText(/不含向量和密钥/)).toBeVisible();
    expect(screen.getByRole('group', { name: '知识库范围' })).toHaveClass('form-fieldset');
  });

  it('saves complete settings only after explicit scope selection and keeps rerank consent independent', async () => {
    sendMessage.mockImplementation(async message => {
      if (message.input.action === 'configure') current.settings = message.input.settings;
      return reply();
    });
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.click(screen.getByLabelText('开启正文知识库'));
    expect(screen.getByRole('button', { name: '保存知识库设置' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('资料 / 已授权目录'));
    fireEvent.click(screen.getByLabelText('允许将正文片段发送到重排模型'));
    fireEvent.change(screen.getByLabelText('容量上限（MiB）'), { target: { value: '32' } });
    fireEvent.change(screen.getByLabelText('嵌入模型档案 ID'), { target: { value: 'local-embedding' } });
    fireEvent.click(screen.getByRole('button', { name: '保存知识库设置' }));
    await screen.findByText('知识库设置已保存');
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'knowledge-management',
      input: { action: 'configure', settings: {
        enabled: true, folderIds: ['folder'], autoCapture: false, allowModelContent: false,
        allowRerankContent: true, maxBytes: 32 * 1024 * 1024, profileId: 'local-embedding'
      } }
    });
    expect(screen.getByLabelText('允许将正文片段发送到嵌入模型')).not.toBeChecked();
    expect(sendMessage.mock.calls.every(([message]) => ['status', 'configure'].includes(message.input.action))).toBe(true);
  });

  it.each(['0', '513', '1.5', ''])('rejects an invalid MiB capacity locally: %s', async value => {
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.change(screen.getByLabelText('容量上限（MiB）'), { target: { value } });
    expect(screen.getByRole('button', { name: '保存知识库设置' })).toBeDisabled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('renders current embedding and escaped snapshot text in a contained table', async () => {
    current = enabledStatus();
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    expect(screen.getByText('已分配档案')).toBeVisible();
    expect(screen.getByText('embed-profile')).toBeVisible();
    expect(screen.getByText('embed-model')).toBeVisible();
    expect(screen.getByText('https://embedding.example/v1')).toBeVisible();
    expect(screen.getByText('space-key')).toBeVisible();
    const table = screen.getByRole('table', { name: '已保存正文' });
    expect(table.parentElement).toHaveClass('knowledge-table-scroll');
    expect(within(table).getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(within(table).getByText('https://example.com/<script>')).toBeVisible();
    expect(table.querySelector('img, script')).toBeNull();
    expect(within(table).getByText('已截断')).toBeVisible();
    expect(within(table).getByText('已索引')).toBeVisible();
    expect(within(table).getByText('3 片段 / 3 向量')).toBeVisible();
    expect(within(table).getByText(new Date(1735689600000).toLocaleString('zh-CN'))).toBeVisible();
    expect(screen.getByText('实际占用：1.00 MiB')).toBeVisible();
  });

  it.each([
    ['采集所选目录正文', { action: 'capture-scope' }, '已将所选目录正文加入采集队列'],
    ['重建向量索引', { action: 'index' }, '已加入向量索引队列'],
    ['刷新正文 <img src=x onerror=alert(1)>', { action: 'capture', bookmarkIds: ['article'] }, '已加入正文刷新队列']
  ])('queues an explicit action once without extra confirmation: %s', async (label, input, message) => {
    current = enabledStatus();
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.click(screen.getByRole('button', { name: label }));
    await screen.findByText(message);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: 'knowledge-management', input });
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['删除正文 <img src=x onerror=alert(1)>', { action: 'remove', bookmarkId: 'article' }],
    ['清除向量索引（保留正文和书签）', { action: 'clear-index' }],
    ['清空正文知识库（保留书签）', { action: 'clear' }]
  ])('confirms only knowledge data removal, with cancellation supported: %s', async (label, input) => {
    current = enabledStatus();
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.click(screen.getByRole('button', { name: label }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/不会删除任何书签/)).toBeVisible();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认操作' }));
    await waitFor(() => expect(sendMessage).toHaveBeenLastCalledWith({ type: 'knowledge-management', input }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows queue failures and cancels the selected running task', async () => {
    current = enabledStatus();
    const id = '6a58d22a-f258-4e6e-8cb4-a5734017abbc';
    current.jobs = [
      { id, type: 'knowledge-capture', state: 'running', completed: 2, failed: 1 },
      { id: 'failed-job', type: 'knowledge-embed', state: 'failed', completed: 0, failed: 1, errorCode: 'embedding_failed' }
    ];
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    expect(screen.getByText('已完成 2，失败 1')).toBeVisible();
    expect(screen.getByText('向量索引')).toBeVisible();
    expect(screen.getByText('失败代码：embedding_failed')).toBeVisible();
    expect(screen.getByText('失败')).toBeVisible();
    expect(screen.queryByRole('button', { name: '取消任务 failed-job' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `取消任务 ${id}` }));
    await screen.findByText('已请求取消任务');
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'knowledge-management', input: { action: 'cancel', taskId: id }
    });
  });

  it('displays scope-limit errors and hides raw transport errors', async () => {
    current = enabledStatus();
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    sendMessage.mockResolvedValueOnce({ ok: false, error: '所选目录超过 200 个收藏，请缩小范围' });
    fireEvent.click(screen.getByRole('button', { name: '采集所选目录正文' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('所选目录超过 200 个收藏，请缩小范围');
    sendMessage.mockRejectedValueOnce(new Error('Bearer secret-provider-key private-upstream'));
    fireEvent.click(screen.getByRole('button', { name: '重建向量索引' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('知识库操作失败，请稍后重试');
    expect(screen.queryByText(/secret-provider-key/)).not.toBeInTheDocument();
  });

  it('does not poll a disabled idle knowledge base', async () => {
    vi.useFakeTimers();
    render(<KnowledgeSection />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('polls status every two seconds when enabled without overwriting unsaved settings, and cleans up', async () => {
    vi.useFakeTimers();
    current = enabledStatus();
    const { unmount } = render(<KnowledgeSection />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(screen.getByLabelText('容量上限（MiB）'), { target: { value: '32' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(4);
    expect(sendMessage.mock.calls.every(([message]) => message.input.action === 'status')).toBe(true);
    expect(screen.getByLabelText('容量上限（MiB）')).toHaveValue(32);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls running jobs even when disabled and stops when jobs finish', async () => {
    vi.useFakeTimers();
    current.jobs = [{ id: crypto.randomUUID(), type: 'knowledge-capture', state: 'running', completed: 0, failed: 0 }];
    render(<KnowledgeSection />);
    await act(async () => { await Promise.resolve(); });
    current = { ...current, jobs: [] };
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('ignores an older polling response after disabling, without overlapping polls or reversing state', async () => {
    vi.useFakeTimers();
    current = enabledStatus();
    const oldStatus = current;
    let resolvePoll: (response: KnowledgeManagementResponse) => void = () => {};
    sendMessage.mockImplementation(async message => {
      if (message.input.action === 'configure') {
        current = { ...current, settings: message.input.settings, bytes: 0 };
        return reply();
      }
      if (sendMessage.mock.calls.length === 2) {
        return new Promise<KnowledgeManagementResponse>(resolve => { resolvePoll = resolve; });
      }
      return reply();
    });
    render(<KnowledgeSection />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByLabelText('开启正文知识库'));
    fireEvent.click(screen.getByRole('button', { name: '保存知识库设置' }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { resolvePoll(reply(oldStatus)); });
    expect(screen.getByLabelText('开启正文知识库')).not.toBeChecked();
    expect(screen.getByText('实际占用：0.00 MiB')).toBeVisible();
    expect(screen.getByRole('button', { name: '采集所选目录正文' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });

  it('exports only the returned body backup through a Blob download and releases the URL', async () => {
    const backup = makeBackup();
    sendMessage.mockImplementation(async message => message.input.action === 'export'
      ? { ...reply(), backup } : reply());
    const createObjectURL = vi.fn().mockReturnValue('blob:knowledge-backup');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    let download = '';
    let href = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      download = this.download;
      href = this.href;
    });
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.click(screen.getByRole('button', { name: '导出正文备份' }));
    await screen.findByText('正文备份已导出');
    expect(sendMessage).toHaveBeenLastCalledWith({ type: 'knowledge-management', input: { action: 'export' } });
    const blob: Blob = createObjectURL.mock.calls[0]![0];
    expect(blob.type).toBe('application/json');
    expect(JSON.parse(await readBlob(blob))).toEqual(backup);
    expect(download).toMatch(/^siftmark-knowledge-\d{4}-\d{2}-\d{2}\.json$/);
    expect(href).toBe('blob:knowledge-backup');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:knowledge-backup');
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('imports JSON at the 16 MiB boundary, reports restored and skipped counts, and resets the input', async () => {
    const backup = makeBackup();
    sendMessage.mockImplementation(async message => message.input.action === 'restore'
      ? { ...reply(), restored: 2, skipped: 1 } : reply());
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    const input = screen.getByLabelText('导入正文备份');
    expect(input).toHaveAttribute('accept', 'application/json,.json');
    const file = backupFile(JSON.stringify(backup), 16 * 1024 * 1024);
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText('备份恢复完成：已恢复 2，跳过 1');
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'knowledge-management', input: { action: 'restore', backup }
    });
    expect(input).toHaveValue('');
  });

  it('rejects files larger than 16 MiB before reading or messaging', async () => {
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    const file = backupFile('{}', 16 * 1024 * 1024 + 1);
    fireEvent.change(screen.getByLabelText('导入正文备份'), { target: { files: [file] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('备份文件不能超过 16 MiB');
    expect(file.text).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid JSON without calling restore', async () => {
    render(<KnowledgeSection />);
    await screen.findByText('资料 / 已授权目录');
    fireEvent.change(screen.getByLabelText('导入正文备份'), {
      target: { files: [backupFile('not JSON')] }
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('备份文件不是有效的 JSON');
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('locally overrides the fieldset grid trap and contains horizontal table scrolling', async () => {
    current = enabledStatus();
    const optionsCss = readFileSync('entrypoints/options/options.css', 'utf8');
    render(<><style>{optionsCss}</style><KnowledgeSection /></>);
    await screen.findByText('资料 / 已授权目录');
    const scope = screen.getByRole('group', { name: '知识库范围' });
    expect(getComputedStyle(scope).gridColumn).toBe('auto');
    expect(getComputedStyle(scope).minWidth).toBe('0');
    const section = screen.getByRole('region', { name: '正文知识库' });
    expect(getComputedStyle(section).maxWidth).toBe('100%');
    expect(getComputedStyle(section).minWidth).toBe('0');
    const scroll = screen.getByRole('region', { name: '正文列表，可横向滚动' });
    expect(getComputedStyle(scroll).overflowX).toBe('auto');
    expect(getComputedStyle(scroll).maxWidth).toBe('100%');
  });
});

function makeStatus(): KnowledgeStatus {
  return {
    settings: { ...DEFAULT_KNOWLEDGE_SETTINGS, folderIds: [] },
    folders: [{ id: 'folder', path: '资料 / 已授权目录' }],
    bookmarks: [{ id: 'article', title: '现有收藏', folderId: 'folder' }],
    documents: [], jobs: [], bytes: 0, embedding: null
  };
}

function reply(status = current): KnowledgeManagementResponse {
  return { ok: true, status };
}

function enabledStatus(): KnowledgeStatus {
  return {
    ...makeStatus(),
    settings: {
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['folder'], allowModelContent: true
    },
    documents: [{
      bookmarkId: 'article', title: '<img src=x onerror=alert(1)>',
      url: 'https://example.com/<script>', capturedAt: 1735689600000,
      bytes: 1048576, version: 'v1', truncated: true, chunks: 3, vectors: 3, indexState: 'indexed'
    }],
    bytes: 1048576,
    embedding: {
      profileId: 'embed-profile', model: 'embed-model', endpoint: 'https://embedding.example/v1',
      spaceKey: 'space-key'
    }
  };
}

function makeBackup(): KnowledgeBackup {
  return {
    format: 'siftmark-knowledge', version: 1, exportedAt: '2026-11-08T00:00:00.000Z',
    documents: [{ url: 'https://example.com', title: '快照标题', text: '正文内容', capturedAt: 1735689600000, truncated: false }],
    checksum: 'verified-by-service'
  };
}

function backupFile(text: string, size?: number): File {
  const file = new File([text], 'knowledge.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(text) });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
}

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}
