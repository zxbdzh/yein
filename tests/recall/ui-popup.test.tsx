import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/recall/client';
import * as saveClient from '../../src/recall/save-client';
import type { SavedBookmark } from '../../src/recall/save-types';
import type { PopupState, RecallPage } from '../../src/recall/types';
import App from '../../v2/entrypoints/popup/App';

vi.mock('../../src/recall/client', () => ({
  watchPopup: vi.fn(),
  search: vi.fn(),
  expandLocal: vi.fn(),
  openPage: vi.fn(),
  openShortcuts: vi.fn(),
  openSettings: vi.fn(),
  setHistory: vi.fn(),
  expandModel: vi.fn(),
  getSettings: vi.fn(),
  saveSummary: vi.fn(),
  clearSummaries: vi.fn(),
  saveModel: vi.fn()
}));

vi.mock('../../src/recall/save-client', () => ({
  currentTarget: vi.fn(),
  pendingSave: vi.fn(),
  saveCurrent: vi.fn(),
  editBookmark: vi.fn()
}));

const now = Date.now();

const saved: SavedBookmark = {
  id: '7',
  url: 'https://github.com/danielgatis/rembg',
  title: 'danielgatis/rembg',
  parentId: '2',
  folder: '工具',
  purpose: '',
  created: true
};

const activeTab = { tabId: 11, url: saved.url, title: saved.title };

const pages: RecallPage[] = [
  {
    url: 'https://remove.bg/',
    title: 'Remove Background from Image',
    bookmarked: true,
    history: false,
    tabId: 11,
    windowId: 1,
    lastSeen: now,
    purpose: '在线抠图',
    hasSavedPurpose: true
  },
  {
    url: 'https://github.com/danielgatis/rembg',
    title: 'danielgatis/rembg',
    bookmarked: false,
    history: true,
    lastSeen: now - 86400000,
    description: '离线批量去背景'
  }
];

function popupState(overrides: Partial<PopupState> = {}): PopupState {
  return { pages, historyEnabled: false, shortcut: 'Ctrl+Shift+K', modelConfigured: false, ...overrides };
}

describe('2.0 搜索弹窗', () => {
  let emit: ((state: PopupState) => void) | undefined;

  beforeEach(() => {
    emit = undefined;
    vi.mocked(client.watchPopup).mockImplementation((next) => {
      emit = next;
      next(popupState());
      return () => {};
    });
    vi.mocked(client.search).mockImplementation((_state, query, _range, extra) => {
      if (!query) return pages.filter((page) => page.tabId !== undefined);
      return extra?.length ? pages : pages.slice(0, 1);
    });
    vi.mocked(client.expandLocal).mockReturnValue([]);
    vi.mocked(client.openPage).mockResolvedValue(undefined);
    vi.mocked(client.openShortcuts).mockResolvedValue(undefined);
    vi.mocked(client.openSettings).mockResolvedValue(undefined);
    vi.mocked(client.setHistory).mockResolvedValue(true);
    vi.mocked(client.expandModel).mockResolvedValue([]);
    vi.mocked(saveClient.currentTarget).mockResolvedValue(undefined);
    vi.mocked(saveClient.pendingSave).mockResolvedValue(undefined);
    vi.mocked(saveClient.saveCurrent).mockResolvedValue(saved);
    vi.mocked(saveClient.editBookmark).mockImplementation(async (_ref, change) =>
      'purpose' in change
        ? { ...saved, purpose: change.purpose }
        : 'moveTo' in change ? { ...saved, parentId: change.moveTo, folder: '工具/图片' } : saved
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function captureWorkers() {
    const workers: TestWorker[] = [];
    class TestWorker {
      postMessage = vi.fn();
      terminate = vi.fn();
      onmessage?: (event: { data: string[] }) => void;
      onerror?: () => void;
      constructor() { workers.push(this); }
      reply(...hits: RecallPage[]) {
        act(() => this.onmessage?.({ data: hits.map(hit => hit.url) }));
      }
    }
    vi.stubGlobal('Worker', TestWorker);
    return workers;
  }

  it('空结果改词时沿用已显示的高度，连续输入不收缩，收到新结果后恢复自适应', () => {
    const workers = captureWorkers();
    const { container } = render(<App />);
    const worker = workers[0]!;
    worker.reply();
    const input = screen.getByLabelText('搜索');
    fireEvent.change(input, { target: { value: 'ssssss' } });
    worker.reply();
    expect(screen.getByText(/没找到/)).toBeVisible();
    const body = container.querySelector<HTMLElement>('.body')!;
    Object.defineProperty(body, 'offsetHeight', { value: 109, configurable: true });
    fireEvent.change(input, { target: { value: 's' } });
    expect(body.style.height).toBe('109px');
    expect(screen.queryByText(/没找到/)).toBeNull();
    Object.defineProperty(body, 'offsetHeight', { value: 54 });
    fireEvent.change(input, { target: { value: 'ss' } });
    worker.reply(pages[1]!);
    expect(body.style.height).toBe('109px');
    expect(screen.queryByRole('listitem')).toBeNull();
    worker.reply(pages[0]!);
    expect(body.style.height).toBe('');
    expect(screen.getByRole('listitem')).toBeVisible();
  });

  it('检索未完成也立即回显，只派发最新输入；旧结果不可点、不可回车', () => {
    const workers = captureWorkers();
    const { unmount } = render(<App />);
    const worker = workers[0]!;
    worker.reply();
    const input = screen.getByLabelText('搜索');
    for (const value of ['t', 'te', 'tes', 'test']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveValue(value);
    }
    expect(screen.getByText('搜索中…')).toBeInTheDocument();
    expect(screen.queryByText(/没找到/)).toBeNull();
    worker.reply(pages[1]!);
    expect(worker.postMessage.mock.calls.map(([request]) => request.text)).toEqual(['', 't', 'test']);
    expect(worker.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ upsert: [], remove: [] }));
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).not.toHaveBeenCalled();
    worker.reply(pages[0]!);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenCalledWith(pages[0], false);
    fireEvent.change(input, { target: { value: 'testxxx' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    worker.reply(pages[1]!);
    expect(screen.getByText('最近切换过的标签')).toBeInTheDocument();
    expect(screen.queryByText(pages[1]!.title)).toBeNull();
    unmount();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('跨过积压的历史批次仍送齐差量，撤权后同址书签不再展示历史命中', () => {
    const workers = captureWorkers();
    render(<App />);
    const bookmark = pages[0]!;
    const merged = { ...bookmark, history: true, otherTitles: ['历史别名'] };
    const update = (rows: RecallPage[]) => act(() => emit?.(popupState({ pages: rows, historyEnabled: true })));
    update([merged]);
    const worker = workers.at(-1)!;
    worker.reply();
    const input = screen.getByLabelText('搜索');
    fireEvent.change(input, { target: { value: '历史别名' } });
    update([merged, pages[1]!]);
    const later = { ...pages[1]!, url: 'https://later.example/' };
    update([{ ...merged }, pages[1]!, later]);
    worker.reply(merged);
    expect(worker.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ upsert: [pages[1], later], remove: [] }));
    expect(screen.getByRole('listitem')).toBeVisible();
    const lateReply = worker.onmessage!;
    act(() => emit?.(popupState({ pages: [bookmark] })));
    expect(worker.terminate).toHaveBeenCalledOnce();
    act(() => lateReply({ data: [merged.url] }));
    expect(screen.queryByRole('listitem')).toBeNull();
    workers.at(-1)!.reply();
    expect(screen.getByText('没找到「历史别名」')).toBeVisible();
  });

  it('后台线程出错时回退到同一个本机搜索，不会一直等待', () => {
    const workers = captureWorkers();
    render(<App />);
    fireEvent.change(screen.getByLabelText('搜索'), { target: { value: '抠图' } });
    act(() => workers[0]!.onerror?.());
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'all', []);
    expect(screen.getByText('1 个网页')).toBeInTheDocument();
  });

  it('首屏只列最近标签，回车打开选中网页，Ctrl+回车强制新开', () => {
    render(<App />);
    expect(screen.getByText('最近切换过的标签')).toBeVisible();
    expect(screen.getByText('已打开')).toBeVisible();

    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'all', []);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenLastCalledWith(pages[0], false);

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(client.openPage).toHaveBeenLastCalledWith(pages[0], true);
  });

  it('能进入设置，选字或移动插入点时保留方向键', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(client.openSettings).toHaveBeenCalledOnce();
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '离线抠图' } });
    input.setSelectionRange(0, 2);
    expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(true);
    input.setSelectionRange(2, 2);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight' })).toBe(true);
    expect(screen.queryByText('来源')).not.toBeInTheDocument();
  });
  it('输入法组字时的回车不打开网页', () => {
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composing, 'isComposing', { value: true });
    fireEvent(input, composing);
    expect(client.openPage).not.toHaveBeenCalled();
  });

  it('换行收起旧详情；指针路过不会劫持回车，点击仍打开指向行', () => {
    vi.mocked(client.search).mockReturnValue(pages);
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.queryByText('来源')).not.toBeInTheDocument();
    const first = screen.getByText(pages[0]!.title);
    fireEvent.mouseMove(first);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenLastCalledWith(pages[1], false);
    fireEvent.click(first);
    expect(client.openPage).toHaveBeenLastCalledWith(pages[0], false);
  });

  it('相似网页优先展示手写用途和区分线索；结果充足时补搜收入更多', () => {
    vi.mocked(client.search).mockReturnValue([
      ...pages, { ...pages[1]!, title: '抠图', url: 'https://a.test', description: '给头像换白底' }
    ]);
    vi.mocked(client.expandLocal).mockReturnValue(['去背景']);
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual([
      expect.stringContaining('在线抠图'), expect.stringContaining('离线批量去背景'), expect.stringContaining('给头像换白底')
    ]);
    expect(screen.queryByText('换个说法搜')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.getByText('换个说法搜')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('抠图');
    expect(screen.queryByText('换个说法搜')).not.toBeInTheDocument();
  });

  it('结果充足时也直接给「用模型补搜」，更多菜单里不再重复', () => {
    vi.mocked(client.watchPopup).mockImplementation((next) => {
      next(popupState({ modelConfigured: true }));
      return () => {};
    });
    vi.mocked(client.search).mockReturnValue([
      ...pages, { ...pages[1]!, title: '抠图', url: 'https://a.test', description: '给头像换白底' }
    ]);
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('button', { name: '用模型补搜' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.getAllByRole('button', { name: '用模型补搜' })).toHaveLength(1);
  });

  it('旧版重复简介不冒充手写用途，优先给出命中的区分线索', () => {
    const summary = '移除图片背景';
    const legacy = { ...pages[1]!, description: summary, purpose: summary };
    vi.mocked(client.search).mockReturnValue([
      { ...pages[0]!, purpose: summary },
      { ...legacy, note: '教程。离线批量处理' },
      { ...legacy, url: 'https://other.test/', title: '在线工具' }
    ]);
    render(<App />);
    fireEvent.change(screen.getByLabelText('搜索'), { target: { value: '批量' } });
    expect(screen.getAllByLabelText('手写用途')).toHaveLength(1);
    expect(screen.getAllByText(summary)).toHaveLength(1);
    expect(screen.getByText('批量', { selector: 'mark' })).toBeVisible();
  });

  it('继续搜索不丢未保存用途，也不重复打开收藏', async () => {
    vi.mocked(saveClient.currentTarget).mockResolvedValue(activeTab);
    vi.mocked(saveClient.pendingSave).mockResolvedValue(saved);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByLabelText('用途'), { target: { value: '换白底' } });
    fireEvent.change(screen.getByLabelText('搜索'), { target: { value: '修图' } });
    expect(screen.queryByRole('textbox', { name: '用途' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /继续整理/ }));
    expect(screen.getByLabelText('用途')).toHaveValue('换白底');
    expect(saveClient.pendingSave).toHaveBeenCalledOnce();
  });

  it('方向键展开和收起当前行', () => {
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(screen.getByText('来源')).toBeVisible();
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(screen.queryByText('来源')).not.toBeInTheDocument();
  });

  it('Esc 清空输入、恢复最近标签并重置时间范围', () => {
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });
    fireEvent.change(screen.getByLabelText('时间范围'), { target: { value: 'today' } });
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'today', []);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByText('最近切换过的标签')).toBeVisible();
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '', 'all', []);
  });

  it('页内启动器在按钮上按 Esc 也先清词，打开网页成功后才收起', async () => {
    const close = vi.fn();
    render(<App onDismiss={close} />);
    const input = screen.getByLabelText('搜索');
    fireEvent.change(input, { target: { value: '抠图' } });
    expect(screen.queryByLabelText('关闭搜索')).toBeNull();
    expect(fireEvent.keyDown(screen.getByLabelText('更多操作'), { key: 'Escape' })).toBe(false);
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    vi.mocked(client.openPage).mockRejectedValueOnce(new Error('打开失败'));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('无法打开这个网页')).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it('空结果时不提示不可用的选择、详情和新开操作', () => {
    vi.mocked(client.search).mockReturnValue([]);
    render(<App />);
    const input = screen.getByLabelText('搜索');
    fireEvent.change(input, { target: { value: '没见过的词' } });
    expect(screen.queryByText('新开')).toBeNull();
    expect(screen.queryByText('详情')).toBeNull();
    expect(screen.getByText('Esc')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).not.toHaveBeenCalled();
  });

  it('本机换词可以撤销', () => {
    vi.mocked(client.expandLocal).mockReturnValue(['去背景']);
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });

    fireEvent.click(screen.getByRole('button', { name: '换个说法搜' }));
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'all', ['去背景']);

    fireEvent.click(screen.getByRole('button', { name: '撤销换词' }));
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'all', []);
  });

  it('模型站点授权被浏览器收回时，说明恢复办法且保留原有结果', async () => {
    vi.mocked(client.watchPopup).mockImplementation(next => {
      next(popupState({ modelConfigured: true }));
      return () => {};
    });
    vi.mocked(client.expandModel).mockRejectedValueOnce(new DOMException('授权已失效', 'NotAllowedError'));
    render(<App />);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '抠图' } });
    fireEvent.click(screen.getByRole('button', { name: '用模型补搜' }));
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/请到设置重新保存模型/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('模型补搜先说明再发送，忙碌时仍可回车，改词后丢弃迟到的结果', async () => {
    vi.mocked(client.watchPopup).mockImplementation((next) => {
      next(popupState({ modelConfigured: true }));
      return () => {};
    });
    let resolveTerms: (terms: string[]) => void = () => {};
    vi.mocked(client.expandModel).mockReturnValue(
      new Promise<string[]>((resolve) => {
        resolveTerms = resolve;
      })
    );
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });

    fireEvent.click(screen.getByRole('button', { name: '用模型补搜' }));
    expect(client.expandModel).not.toHaveBeenCalled();
    expect(screen.getByText(/原文发给已配置的模型/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(client.expandModel).toHaveBeenCalledTimes(1);
    expect(input).toHaveFocus();
    expect(screen.getByRole('button', { name: '取消' })).toBeVisible();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: '别的词' } });
    await act(async () => {
      resolveTerms(['去背景']);
    });
    expect(screen.queryByText(/已在本机加搜/)).not.toBeInTheDocument();
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '别的词', 'all', []);
  });

  it('拒绝历史授权后仍可继续搜索和打开', async () => {
    vi.mocked(client.setHistory).mockResolvedValue(false);
    render(<App />);
    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(input, { target: { value: '抠图' } });

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '也搜浏览历史' }));
    await screen.findByText('未获得历史授权，仍可搜书签和标签页');
    expect(client.setHistory).toHaveBeenCalledWith(true);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenCalled();
  });

  it('大列表先绘制一小批，键盘仍能走到全部；结果重排后选中行不变', () => {
    const many: RecallPage[] = Array.from({ length: 120 }, (_, index) => ({
      url: `https://example.com/${index}`,
      title: `页面 ${index}`,
      bookmarked: true,
      history: false,
      tabId: index + 1,
      lastSeen: now - index * 1000
    }));
    vi.mocked(client.search).mockImplementation(() => many);
    render(<App />);
    expect(screen.getAllByRole('listitem')).toHaveLength(40);

    const input = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getByText('页面 119')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(40);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenLastCalledWith(many[119], false);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    for (let step = 0; step < 45; step += 1) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('listitem')).toHaveLength(40);

    const chosen = many[45]!;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenLastCalledWith(chosen, false);

    // 历史分批加入后结果重排，选中行仍锁定同一网址，不会换成别页。
    const reordered = [...many.filter((page) => page.url !== chosen.url), chosen];
    vi.mocked(client.search).mockImplementation(() => reordered);
    act(() => {
      emit?.(popupState({ historyEnabled: true }));
    });
    expect(screen.getByText(chosen.title).closest('li')).toHaveAttribute('aria-posinset', '120');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.openPage).toHaveBeenLastCalledWith(chosen, false);
  });

  it('未搜索时收藏当前网页，收到回执后在同一处补用途', async () => {
    vi.mocked(saveClient.currentTarget).mockResolvedValue(activeTab);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '收藏此页' }));
    expect(await screen.findByText('工具')).toBeVisible();
    expect(saveClient.saveCurrent).toHaveBeenCalledWith(activeTab);

    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByRole('textbox', { name: '用途' }), { target: { value: '离线批量去背景' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: '用途' }), { key: 'Enter' });

    await waitFor(() =>
      expect(saveClient.editBookmark).toHaveBeenCalledWith(
        { id: '7', url: saved.url, parentId: '2' },
        { purpose: '离线批量去背景' }
      )
    );
    expect(await screen.findByText('离线批量去背景')).toBeVisible();
  });

  it('移动后在原编辑器保存用途时用新目录，关闭后焦点还给搜索框', async () => {
    vi.mocked(saveClient.currentTarget).mockResolvedValue(activeTab);
    vi.mocked(saveClient.pendingSave).mockResolvedValue({ ...saved, suggested: { id: '3', path: '工具/图片' } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '移到 工具/图片' }));
    await screen.findByText('工具/图片');
    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    fireEvent.change(screen.getByRole('textbox', { name: '用途' }), { target: { value: '给商品图换白底' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('给商品图换白底');
    expect(saveClient.editBookmark).toHaveBeenLastCalledWith(
      { id: saved.id, url: saved.url, parentId: '3' },
      { purpose: '给商品图换白底' }
    );
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(screen.getByRole('textbox', { name: '搜索' })).toHaveFocus();
  });

  it('相同网址已有书签时显示已收藏，点击仍取回执', async () => {
    const existing = { ...saved, url: pages[0]!.url, title: pages[0]!.title, created: false };
    vi.mocked(saveClient.currentTarget).mockResolvedValue({ tabId: 11, url: existing.url, title: existing.title });
    vi.mocked(saveClient.saveCurrent).mockResolvedValue(existing);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '已收藏' }));
    expect(await screen.findByText('已在')).toBeVisible();
    expect(saveClient.saveCurrent).toHaveBeenCalledOnce();
  });

  it('网页兜底回执只在首次打开时取一次', async () => {
    vi.mocked(saveClient.currentTarget).mockResolvedValue(activeTab);
    vi.mocked(saveClient.pendingSave).mockResolvedValue(saved);
    render(<App />);

    expect(await screen.findByText('工具')).toBeVisible();
    expect(saveClient.pendingSave).toHaveBeenCalledWith(11);
    expect(saveClient.pendingSave).toHaveBeenCalledOnce();
  });

  it('搜索时结果照常显示，用途输入不触发搜索按键，Esc 只关编辑器', async () => {
    vi.mocked(saveClient.currentTarget).mockResolvedValue(activeTab);
    vi.mocked(saveClient.pendingSave).mockResolvedValue(saved);
    render(<App />);
    await screen.findByText('工具');

    const search = screen.getByRole('textbox', { name: '搜索' });
    fireEvent.change(search, { target: { value: '抠图' } });
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /继续整理/ }));

    fireEvent.click(screen.getByRole('button', { name: '补用途' }));
    const purpose = screen.getByRole('textbox', { name: '用途' });
    fireEvent.change(purpose, { target: { value: '离线批量去背景' } });
    fireEvent.keyDown(purpose, { key: 'ArrowDown' });
    expect(client.search).toHaveBeenLastCalledWith(expect.anything(), '抠图', 'all', []);
    fireEvent.keyDown(purpose, { key: 'Enter' });
    await waitFor(() => expect(saveClient.editBookmark).toHaveBeenCalledOnce());
    expect(client.openPage).not.toHaveBeenCalled();
    expect(search).toHaveValue('抠图');

    fireEvent.click(screen.getByRole('button', { name: '改用途' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: '用途' }), { key: 'Escape' });
    expect(screen.queryByText('工具')).not.toBeInTheDocument();
    expect(search).toHaveValue('抠图');
  });

  it('滚远后带焦点的行被换出绘制范围时先移走焦点，留在范围内时不动', () => {
    const many: RecallPage[] = Array.from({ length: 120 }, (_, n) => ({
      url: `https://example.test/${n}`, title: `测试项 ${n}`, bookmarked: true, history: false, lastSeen: now - n
    }));
    vi.mocked(client.search).mockImplementation((_state, query) => (query ? many : pages.filter((page) => page.tabId !== undefined)));
    render(<App />);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '测试项' } });

    const expand = screen.getAllByRole('button', { name: '展开详情' })[39]!;
    const body = expand.closest('.body')!;
    const onBlur = vi.fn();
    expand.addEventListener('blur', onBlur);
    expand.focus();

    // 视口刚越过绘制范围下沿：焦点行还在新范围内。
    Object.defineProperty(body, 'scrollTop', { value: 40 * 54 + 10, configurable: true });
    fireEvent.scroll(body);
    expect(onBlur).not.toHaveBeenCalled();

    // 视口滚到很远：焦点行被换出，先移走焦点。
    Object.defineProperty(body, 'scrollTop', { value: 90 * 54 + 10, configurable: true });
    fireEvent.scroll(body);
    expect(onBlur).toHaveBeenCalledOnce();
  });
});
