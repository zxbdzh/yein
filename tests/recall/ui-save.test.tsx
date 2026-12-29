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

  it('浮窗说明变高时不在尺寸通知内改动祖先高度，下一帧采用最新尺寸', async () => {
    let resize!: (height: number) => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(notify: (entries: { borderBoxSize: ResizeObserverSize[] }[]) => void) {
        resize = blockSize => notify([{ borderBoxSize: [{ inlineSize: 314, blockSize }] }]);
      }
      observe() {}
      disconnect() {}
    });
    const { container } = render(<SaveEditor toast saved={base} onEdit={vi.fn()} onClose={vi.fn()} />);
    const stage = container.querySelector<HTMLElement>('.se-stage')!;
    resize(35);
    await new Promise(requestAnimationFrame);
    expect(stage.style.height).toBe('35px');
    resize(36);
    resize(42);
    expect(stage.style.height).toBe('35px');
    await new Promise(requestAnimationFrame);
    expect(stage.style.height).toBe('42px');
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

  it('已有书签先显示所在目录的短名，仍能核对完整路径', () => {
    const folder = '其他书签 / 内容创作 / 设计配色';
    renderEditor({ created: false, folder, folderLabel: '设计配色' });
    expect(screen.getByText('设计配色')).toHaveAttribute('title', folder);
    expect(screen.getByText('示例链接')).toBeVisible();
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

  it('回车保存用途后焦点回到用途按钮，取消编辑也一样', async () => {
    const { onEdit } = renderEditor();
    onEdit.mockResolvedValue({ ...base, purpose: '写周报' });
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    const input = screen.getByRole('textbox', { name: '用途' });
    fireEvent.change(input, { target: { value: '写周报' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByRole('button', { name: '改用途' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '改用途' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('button', { name: '改用途' })).toHaveFocus();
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

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9', path: '工具/图片' }));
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

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9', path: '工具/图片' }));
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
    expect(screen.getByText('已收藏')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('AI 推荐中');
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      release({ ...base, ai: { ...ready, reply: '建议放工具/图片' }, suggested: { id: '9', path: '工具/图片' } });
    });

    expect(await screen.findByText('建议放工具/图片')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('新建方案可改名，输入框回车不会执行，点击确认才新建并移入', async () => {
    const proposal = { id: 'p1', name: 'UI 动效', parent: '收藏夹栏 / 设计与创作' };
    const onEdit = vi.fn()
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '没有匹配的目录。' } })
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '可以单独整理界面动效。', proposal } })
      .mockResolvedValueOnce({ ...base, parentId: '17', folder: '设计与创作 / 界面动效' });
    renderEditor({ ai: ready }, onEdit);
    await screen.findByText('没有匹配的目录。');
    fireEvent.click(screen.getByRole('button', { name: '聊一聊' }));
    fireEvent.change(screen.getByLabelText('问 AI'), { target: { value: '帮我新建一个' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const name = await screen.findByLabelText('新目录名');
    expect(screen.getByText('父目录：' + proposal.parent)).toBeVisible();
    expect(name).toHaveValue('UI 动效');
    fireEvent.change(name, { target: { value: '界面动效' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(onEdit).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '新建并移入' }));
    expect(onEdit).toHaveBeenLastCalledWith({ session: 's1', create: { proposal: 'p1', name: '界面动效' } });
    expect(await screen.findByText('设计与创作 / 界面动效')).toBeVisible();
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

    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9', path: '工具/图片' }));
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
  it.each(['悬停', '按住', '聚焦'])('%s本机建议时，AI 不能偷换按钮、来源或理由', async mode => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValueOnce(new Promise<SavedBookmark>(resolve => { release = resolve; }))
      .mockResolvedValueOnce({ ...base, parentId: '9', folder: '工具 / 图片' });
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具 / 图片' } }, onEdit);
    const button = screen.getByRole('button', { name: '移到 工具 / 图片' });
    expect(button).toBeEnabled();
    if (mode === '悬停') fireEvent.pointerEnter(button);
    if (mode === '聚焦') fireEvent.focus(button);
    if (mode === '按住') {
      fireEvent.pointerDown(button);
      fireEvent.pointerLeave(button);
    }
    await act(async () => release({ ...base, ai: { ...ready, reply: '更适合设计' }, suggested: { id: '10', path: '设计' } }));
    expect(screen.queryByText('更适合设计')).toBeNull();
    expect(button).toHaveTextContent('本机');
    expect(screen.getByText(/AI 已回复/)).toBeVisible();
    if (mode === '悬停') {
      fireEvent.pointerLeave(button);
      expect(await screen.findByRole('button', { name: '移到 设计' })).toHaveTextContent('AI');
    } else if (mode === '聚焦') {
      fireEvent.click(button);
      expect(onEdit).toHaveBeenLastCalledWith({ moveTo: '9', path: '工具 / 图片' });
      expect(await screen.findByText('已移到')).toBeVisible();
      expect(screen.queryByText('更适合设计')).toBeNull();
    } else {
      fireEvent.pointerUp(window);
      expect(await screen.findByText('更适合设计')).toBeVisible();
    }
  });

  it('鼠标停在旧建议上时用回车追问，旧按钮消失不再等待移出事件', async () => {
    const onEdit = vi.fn().mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '按论坛' }, suggested: { id: '7', path: '论坛' } })
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '按工具' }, suggested: { id: '8', path: '工具 / 远控' } });
    renderEditor({ ai: ready }, onEdit);
    await screen.findByText('按论坛');
    fireEvent.click(screen.getByText('聊一聊'));
    const input = screen.getByLabelText('问 AI');
    fireEvent.pointerEnter(screen.getByRole('button', { name: '移到 论坛' }));
    fireEvent.change(input, { target: { value: '这是远控工具' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByText('正在重新推荐')).toBeNull());
    expect(screen.getByRole('button', { name: '移到 工具 / 远控' })).toBeEnabled();
  });

  it('等待中按本机建议移动，晚到的 AI 不覆盖结果和未发送的草稿', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValueOnce(new Promise<SavedBookmark>(resolve => { release = resolve; }))
      .mockResolvedValueOnce({ ...base, parentId: '9', folder: '工具 / 图片' });
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具 / 图片' } }, onEdit);
    fireEvent.click(screen.getByText('聊一聊'));
    fireEvent.change(screen.getByLabelText('问 AI'), { target: { value: '别按论坛' } });
    fireEvent.click(screen.getByRole('button', { name: '移到 工具 / 图片' }));
    expect(await screen.findByText('已移到')).toBeVisible();
    await act(async () => release({ ...base, ai: { ...ready, reply: '改到设计' }, suggested: { id: '10', path: '设计' } }));
    expect(screen.queryByText('改到设计')).toBeNull();
    expect(screen.getByDisplayValue('别按论坛')).toBeVisible();
    expect(onEdit).toHaveBeenCalledTimes(2);
  });

  it('目录失效后仍能看到用途草稿，不改用刚收到的 AI 建议自动重试', async () => {
    let release!: (value: SavedBookmark) => void;
    const onEdit = vi.fn().mockReturnValueOnce(new Promise<SavedBookmark>(resolve => { release = resolve; }))
      .mockRejectedValueOnce(new Error('推荐目录已失效，请重新查看'));
    renderEditor({ ai: ready, suggested: { id: '9', path: '工具 / 图片' } }, onEdit);
    fireEvent.click(screen.getByText('补用途'));
    fireEvent.change(screen.getByLabelText('用途'), { target: { value: '给商品图换白底' } });
    const move = screen.getByRole('button', { name: '移到 工具 / 图片' });
    fireEvent.pointerEnter(move);
    await act(async () => release({ ...base, ai: { ...ready, reply: '按设计分' }, suggested: { id: '10', path: '设计' } }));
    fireEvent.click(move);
    expect(await screen.findByRole('alert')).toHaveTextContent('推荐目录已失效');
    expect(screen.getByLabelText('用途')).toHaveValue('给商品图换白底');
    expect(screen.queryByText('已移到')).toBeNull();
    expect(screen.queryByRole('button', { name: /^移到/ })).toBeNull();
    expect(onEdit).toHaveBeenCalledTimes(2);
    expect(onEdit).toHaveBeenLastCalledWith({ moveTo: '9', path: '工具 / 图片' });
  });

  it('主动纠正时暂停旧建议，失败后不可复用，重试换目录才说改荐', async () => {
    let reject!: (cause: Error) => void;
    const onEdit = vi.fn().mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '按论坛' }, suggested: { id: '7', path: '论坛' } })
      .mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
      .mockResolvedValueOnce({ ...base, ai: { ...ready, reply: '按工具' }, suggested: { id: '8', path: '工具 / 远控' } });
    renderEditor({ ai: ready }, onEdit);
    await screen.findByText('按论坛');
    fireEvent.click(screen.getByText('聊一聊'));
    fireEvent.change(screen.getByLabelText('问 AI'), { target: { value: '是远控' } });
    fireEvent.click(screen.getByText('发送'));
    expect(screen.getByText('按论坛')).toBeVisible();
    expect(screen.getByRole('button', { name: '正在重新推荐' })).toBeDisabled();
    await act(async () => reject(new Error('模型收藏推荐失败，请检查模型设置')));
    expect(screen.queryByText(/请检查模型设置/)).toBeNull();
    expect(screen.queryByRole('button', { name: '移到 论坛' })).toBeNull();
    fireEvent.click(screen.getByText('重试'));
    expect(await screen.findByText(/改荐/)).toBeVisible();
  });

  it('模型没接受请求时指向设置，不给无用的重试', async () => {
    const onEdit = vi.fn().mockRejectedValue(new Error('模型收藏推荐失败，模型没有接受请求，请检查设置'));
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByRole('alert')).toHaveTextContent('没能连上模型，请到设置里检查接口地址、密钥和模型名。');
    expect(screen.getByRole('button', { name: '去设置' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
  });

  it('页面被拦下时写明原因，不给无用的重试', async () => {
    const onEdit = vi.fn().mockRejectedValue(new Error('这个页面不使用 AI 推荐：页面上有密码框、验证码框或信用卡输入框。'));
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByRole('alert')).toHaveTextContent('页面上有密码框、验证码框或信用卡输入框');
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    expect(screen.queryByRole('button', { name: '去设置' })).toBeNull();
  });

  it('模型服务暂时不可用时只提示稍后重试', async () => {
    const onEdit = vi.fn().mockRejectedValue(new Error('模型收藏推荐失败，模型服务暂时不可用'));
    renderEditor({ ai: ready }, onEdit);
    expect(await screen.findByRole('alert')).toHaveTextContent('模型服务暂时没有响应，可稍后重试。');
    expect(screen.getByRole('button', { name: '重试' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '去设置' })).toBeNull();
  });
  it('角落提示不再自动关闭，鼠标进出和长时间停留都不关，Esc 才关', async () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      let release!: (value: SavedBookmark) => void;
      const onEdit = vi.fn().mockReturnValueOnce(new Promise<SavedBookmark>(resolve => { release = resolve; }));
      render(<SaveEditor toast saved={{ ...base, ai: ready }} onEdit={onEdit} onClose={onClose} />);
      act(() => vi.advanceTimersByTime(15_000));
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => release({ ...base, ai: { ...ready, reply: '按用途' } }));
      const root = screen.getByText('按用途').closest('.se')!;
      fireEvent.pointerEnter(root);
      act(() => vi.advanceTimersByTime(12_000));
      fireEvent.pointerLeave(root);
      act(() => vi.advanceTimersByTime(60_000));
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(root, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('悬停查看和编辑是两种行为，开始补用途后离开也不自动收起', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      render(<SaveEditor toast saved={base} onEdit={vi.fn()} onClose={onClose} />);
      fireEvent.click(screen.getByText('补用途'));
      fireEvent.change(screen.getByLabelText('用途'), { target: { value: '草稿' } });
      act(() => vi.advanceTimersByTime(20_000));
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByLabelText('用途')).toHaveValue('草稿');
    } finally { vi.useRealTimers(); }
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
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith({ moveTo: '9', path: '工具/图片' }));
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
