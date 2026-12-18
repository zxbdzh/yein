import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedBookmark } from '../../src/recall/save-types';
import { SaveEditor } from '../../v2/components/SaveEditor';

const base: SavedBookmark = {
  id: '7',
  url: 'https://example.com/a',
  title: '示例链接',
  parentId: '2',
  folder: '工具',
  purpose: '',
  created: true
};

function renderEditor(overrides: Partial<SavedBookmark> = {}) {
  const onEdit = vi.fn();
  const onClose = vi.fn();
  render(<SaveEditor saved={{ ...base, ...overrides }} onEdit={onEdit} onClose={onClose} />);
  return { onEdit, onClose };
}

function composingKey(key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'isComposing', { value: true });
  return event;
}

describe('收藏编辑器', () => {
  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'referrer', { value: '', configurable: true });
  });

  it('显示收藏状态、当前文件夹和目标标题，初始不抢焦点', () => {
    const { onEdit } = renderEditor();
    expect(screen.getByText('已收藏')).toBeVisible();
    expect(screen.getByText('工具')).toBeVisible();
    expect(screen.getByText('示例链接')).toBeVisible();
    expect(screen.getByRole('button', { name: '补用途' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^移到/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('早已存在的书签显示已在，收藏的就是宿主网页时不显示标题', () => {
    Object.defineProperty(document, 'referrer', { value: base.url, configurable: true });
    renderEditor({ created: false });
    expect(screen.getByText('已在')).toBeVisible();
    expect(screen.queryByText('示例链接')).not.toBeInTheDocument();
  });

  it('补用途后回车保存，并显示返回的最新用途', async () => {
    const { onEdit } = renderEditor();
    onEdit.mockResolvedValue({ ...base, purpose: '离线抠图' });
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    const input = screen.getByRole('textbox', { name: '用途' });
    fireEvent.change(input, { target: { value: ' 离线抠图 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ purpose: '离线抠图' }));
    expect(await screen.findByText('离线抠图')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: '用途' })).not.toBeInTheDocument();
  });

  it('输入法组字中的回车和 Esc 不动作，Esc 平时关闭编辑器', () => {
    const { onEdit, onClose } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    const input = screen.getByRole('textbox', { name: '用途' });
    fireEvent(input, composingKey('Enter'));
    fireEvent(input, composingKey('Escape'));
    expect(onEdit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('清空已写用途', async () => {
    const { onEdit } = renderEditor({ purpose: '在线抠图' });
    onEdit.mockResolvedValue({ ...base, purpose: '' });
    fireEvent.click(screen.getByRole('button', { name: '清空' }));

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ purpose: '' }));
    expect(await screen.findByRole('button', { name: '补用途' })).toBeVisible();
  });

  it('只有点击按钮才移动文件夹，移动后草稿仍在', async () => {
    const { onEdit } = renderEditor({ suggested: { id: '9', path: '工具/图片' } });
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByRole('textbox', { name: '用途' }), { target: { value: '草稿' } });
    expect(onEdit).not.toHaveBeenCalled();

    onEdit.mockResolvedValue({ ...base, parentId: '9', folder: '工具/图片' });
    fireEvent.click(screen.getByRole('button', { name: '移到 工具/图片' }));

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9' }));
    expect(await screen.findByText('工具/图片')).toBeVisible();
    expect(screen.getByRole('textbox', { name: '用途' })).toHaveValue('草稿');
  });

  it('保存失败时显示原因并保留草稿', async () => {
    const { onEdit } = renderEditor();
    onEdit.mockRejectedValue(new Error('书签已不存在'));
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByRole('textbox', { name: '用途' }), { target: { value: '草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('书签已不存在');
    expect(screen.getByRole('textbox', { name: '用途' })).toHaveValue('草稿');
  });
});
