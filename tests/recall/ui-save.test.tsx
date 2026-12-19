import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { questionLimit } from '../../src/recall/save-types';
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

const ready = { status: 'ready', session: 's1' } as const;

function renderEditor(overrides: Partial<SavedBookmark> = {}, onEdit = vi.fn()) {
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
    vi.unstubAllGlobals();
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
    fireEvent.click(screen.getByRole('button', { name: /移到 工具\/图片/ }));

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

  it('没有 AI 状态时保持旧体验：本机推荐标明本机，不自动提问', () => {
    const { onEdit } = renderEditor({ suggested: { id: '9', path: '工具/图片' } });
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /移到 工具\/图片/ })).toHaveTextContent('本机');
    expect(screen.queryByRole('button', { name: '聊一聊' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '去设置' })).not.toBeInTheDocument();
  });

  it('未开启时只给设置入口，点它打开设置页', () => {
    const openOptionsPage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { openOptionsPage } });
    const { onEdit } = renderEditor({ ai: { status: 'off' } });

    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '去设置' }));
    expect(openOptionsPage).toHaveBeenCalled();
  });

  it('被拦截时显示原因并保留手动本机推荐', async () => {
    const onEdit = vi.fn().mockResolvedValue({ ...base, parentId: '9', folder: '工具/图片' });
    renderEditor({ ai: { status: 'blocked', reply: '模型未配置' }, suggested: { id: '9', path: '工具/图片' } }, onEdit);

    expect(screen.getByText('模型未配置')).toBeVisible();
    expect(screen.getByRole('button', { name: /移到 工具\/图片/ })).toHaveTextContent('本机');
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /移到 工具\/图片/ }));

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9' }));
    expect(await screen.findByText('工具/图片')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^移到/ })).not.toBeInTheDocument();
  });

  it('挂载后自动请求一次推荐，等待期间提示已收藏且不抢焦点', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValue(new Promise<SavedBookmark>(resolve => {
      release = resolve;
    }));
    renderEditor({ ai: ready }, onEdit);

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith({ ask: '', session: 's1' });
    expect(screen.getByRole('status')).toHaveTextContent('已收藏，AI 推荐中');
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      release({ ...base, ai: { ...ready, reply: '建议放工具/图片' }, suggested: { id: '9', path: '工具/图片' } });
    });

    expect(await screen.findByText('建议放工具/图片')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('聊一聊可多轮修正并保留上下文，只把最新推荐用于移动', async () => {
    const onEdit = vi.fn()
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '先放工具' }, suggested: { id: '9', path: '工具/图片' } })
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '改放设计' }, suggested: { id: '10', path: '设计/灵感' } })
      .mockResolvedValueOnce({ ...base, parentId: '10', folder: '设计/灵感' });
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByText('先放工具')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '聊一聊' }));
    const input = screen.getByRole('textbox', { name: '问 AI' });
    expect(input).toHaveAttribute('maxlength', String(questionLimit));
    fireEvent.change(input, { target: { value: ' 能不能放设计？ ' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ ask: '能不能放设计？', session: 's1' }));
    expect(await screen.findByText('改放设计')).toBeVisible();
    expect(screen.getByText('先放工具')).toBeVisible();
    expect(screen.getByText('能不能放设计？')).toBeVisible();
    expect(screen.queryByRole('button', { name: /移到 工具\/图片/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /移到 设计\/灵感/ }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '10', session: 's1' }));
    expect(await screen.findByText('设计/灵感')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^移到/ })).not.toBeInTheDocument();
  });

  it('纠正用途时请求失败，保留用户的问题并撤下先前的 AI 推荐', async () => {
    const onEdit = vi.fn()
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '先放工具' }, suggested: { id: '9', path: '工具/图片' } })
      .mockRejectedValueOnce(new Error('模型超时'));
    renderEditor({ ai: ready }, onEdit);
    await screen.findByText('先放工具');
    fireEvent.click(screen.getByRole('button', { name: '聊一聊' }));
    const input = screen.getByRole('textbox', { name: '问 AI' });
    fireEvent.change(input, { target: { value: '我想按串流分' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: /^移到/ })).not.toBeInTheDocument();
    expect(screen.getByText('我想按串流分')).toBeVisible();
  });
  it('对话输入里组字中的回车不发送，普通回车才发送', async () => {
    const onEdit = vi.fn().mockResolvedValue({ ...base, ai: { ...ready, reply: '好的' } });
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByText('好的')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '聊一聊' }));
    const input = screen.getByRole('textbox', { name: '问 AI' });
    fireEvent.change(input, { target: { value: '换个目录' } });
    fireEvent(input, composingKey('Enter'));
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2));
    expect(onEdit).toHaveBeenLastCalledWith({ ask: '换个目录', session: 's1' });
  });

  it('AI 未成功时说明原因并可重试，不自动重发', async () => {
    const onEdit = vi.fn()
      .mockRejectedValueOnce(new Error('模型超时'))
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '放工具/图片' }, suggested: { id: '9', path: '工具/图片' } });
    renderEditor({ ai: ready }, onEdit);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型超时');
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('放工具/图片')).toBeVisible();
    expect(onEdit).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('AI 未成功时本机推荐仍标明本机且移动不带会话', async () => {
    const onEdit = vi.fn()
      .mockRejectedValueOnce(new Error('模型超时'))
      .mockResolvedValueOnce({ ...base, parentId: '9', folder: '工具/图片' });
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具/图片' } }, onEdit);
    await screen.findByRole('alert');

    const move = screen.getByRole('button', { name: /移到 工具\/图片/ });
    expect(move).toHaveTextContent('本机');
    fireEvent.click(move);

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9' }));
  });

  it('保存用途后仍保留 AI 会话和推荐', async () => {
    const onEdit = vi.fn()
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '放工具/图片' }, suggested: { id: '9', path: '工具/图片' } })
      .mockResolvedValueOnce({ ...base, purpose: '离线抠图', suggested: { id: '10', path: '本机目录' } });
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByText('放工具/图片')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByRole('textbox', { name: '用途' }), { target: { value: '离线抠图' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('离线抠图')).toBeVisible();
    expect(screen.getByRole('button', { name: '聊一聊' })).toBeVisible();
    expect(screen.getByRole('button', { name: /移到 工具\/图片/ })).toHaveTextContent('AI');
    expect(screen.getByText('放工具/图片')).toBeVisible();
  });

  it('AI 推荐中不妨碍填写和保存用途', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValue(new Promise<SavedBookmark>(resolve => {
      release = resolve;
    }));
    renderEditor({ ai: ready }, onEdit);

    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    const input = screen.getByRole('textbox', { name: '用途' });
    expect(input).not.toHaveAttribute('readonly');
    fireEvent.change(input, { target: { value: '草稿' } });
    expect(input).toHaveValue('草稿');
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();

    await act(async () => {
      release({ ...base, ai: { ...ready, reply: '放工具/图片' }, suggested: { id: '9', path: '工具/图片' } });
    });
    expect(await screen.findByText('放工具/图片')).toBeVisible();
    expect(screen.getByRole('textbox', { name: '用途' })).toHaveValue('草稿');
  });

  it('推荐等待期间可保存用途，回车不会吞掉下一条追问', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn()
      .mockReturnValueOnce(new Promise<SavedBookmark>(resolve => { release = resolve; }))
      .mockResolvedValueOnce({ ...base, purpose: '本地用途' });
    renderEditor({ ai: ready }, onEdit);
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByLabelText('用途'), { target: { value: '本地用途' } });
    fireEvent.keyDown(screen.getByLabelText('用途'), { key: 'Enter' });
    await screen.findByText('本地用途');
    fireEvent.click(screen.getByRole('button', { name: '聊一聊' }));
    const question = screen.getByLabelText('问 AI');
    fireEvent.change(question, { target: { value: '我要按主题分' } });
    fireEvent.keyDown(question, { key: 'Enter' });
    expect(question).toHaveValue('我要按主题分');
    await act(async () => { release({ ...base, ai: { ...ready, reply: '想收在哪？' } }); });
    expect(screen.getByText('本地用途')).toBeVisible();
    expect(screen.getByText('想收在哪？')).toBeVisible();
    expect(onEdit).toHaveBeenCalledTimes(2);
  });
  it('AI 推荐等待期间先显示本机推荐，AI 答复后换成 AI 推荐', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValue(new Promise<SavedBookmark>(resolve => {
      release = resolve;
    }));
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具/图片' } }, onEdit);

    expect(screen.getByRole('button', { name: /移到 工具\/图片/ })).toHaveTextContent('本机');

    await act(async () => {
      release({ ...base, ai: { ...ready, reply: '建议放设计/灵感' }, suggested: { id: '10', path: '设计/灵感' } });
    });

    expect(await screen.findByText('建议放设计/灵感')).toBeVisible();
    expect(screen.getByRole('button', { name: /移到 设计\/灵感/ })).toHaveTextContent('AI');
    expect(screen.queryByRole('button', { name: /移到 工具\/图片/ })).not.toBeInTheDocument();
  });

  it('首次 AI 推荐超时时说明原因，本机推荐仍可点', async () => {
    const onEdit = vi.fn()
      .mockRejectedValueOnce(new Error('模型请求超时'))
      .mockResolvedValueOnce({ ...base, parentId: '9', folder: '工具/图片' });
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具/图片' } }, onEdit);

    expect(await screen.findByRole('alert')).toHaveTextContent('模型响应超时');

    fireEvent.click(screen.getByRole('button', { name: /移到 工具\/图片/ }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9' }));
  });

  it('重试成功后换回 AI 推荐', async () => {
    const onEdit = vi.fn()
      .mockRejectedValueOnce(new Error('模型超时'))
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '放工具/图片' }, suggested: { id: '9', path: '工具/图片' } });
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具/图片' } }, onEdit);
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('放工具/图片')).toBeVisible();
    expect(screen.getByRole('button', { name: /移到 工具\/图片/ })).toHaveTextContent('AI');
  });

  it('先读推荐理由，再依次访问补用途、聊一聊和移到', async () => {
    const onEdit = vi.fn().mockResolvedValue({
      ...base, ai: { ...ready, reply: '建议放工具/图片' }, suggested: { id: '9', path: '工具/图片' }
    });
    renderEditor({ ai: ready }, onEdit);

    const reply = await screen.findByText('建议放工具/图片');
    const purpose = screen.getByRole('button', { name: '补用途' });
    const chat = screen.getByRole('button', { name: '聊一聊' });
    expect(reply).toAppearBefore(purpose);
    expect(purpose).toAppearBefore(chat);
    expect(chat).toAppearBefore(screen.getByRole('button', { name: '移到 工具/图片' }));
  });
});
