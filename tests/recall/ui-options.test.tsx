import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/recall/client';
import App from '../../v2/entrypoints/options/App';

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

function settings() {
  return {
    historyEnabled: true,
    summary: { enabled: false, excludedDomains: ['example.com'] },
    model: { endpoint: '', model: '', apiKey: '' }
  };
}

function revoked() {
  return {
    historyEnabled: false,
    summary: { enabled: false, excludedDomains: ['example.com'] },
    model: { endpoint: '', model: '', apiKey: '' }
  };
}

function permissionEvent() {
  const listeners: ((grant: unknown) => void)[] = [];
  return {
    addListener: (fn: (grant: unknown) => void) => {
      listeners.push(fn);
    },
    removeListener: (fn: (grant: unknown) => void) => {
      const index = listeners.indexOf(fn);
      if (index >= 0) listeners.splice(index, 1);
    },
    fire: (grant: unknown = {}) => listeners.forEach(fn => fn(grant)),
    size: () => listeners.length
  };
}

describe('2.0 设置页', () => {
  let permissions: { onAdded: ReturnType<typeof permissionEvent>; onRemoved: ReturnType<typeof permissionEvent> };

  beforeEach(() => {
    permissions = { onAdded: permissionEvent(), onRemoved: permissionEvent() };
    vi.stubGlobal('chrome', { permissions });
    vi.mocked(client.getSettings).mockResolvedValue(settings());
    vi.mocked(client.setHistory).mockResolvedValue(true);
    vi.mocked(client.saveSummary).mockResolvedValue(undefined);
    vi.mocked(client.clearSummaries).mockResolvedValue(undefined);
    vi.mocked(client.saveModel).mockResolvedValue(undefined);
    vi.mocked(client.openShortcuts).mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('读取设置并保存模型配置', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.change(screen.getByLabelText('接口地址'), { target: { value: ' https://api.example.com/v1 ' } });
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'gpt-x' } });
    fireEvent.change(screen.getByLabelText('密钥'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(client.saveModel).toHaveBeenCalledWith({
        endpoint: 'https://api.example.com/v1',
        model: 'gpt-x',
        apiKey: 'secret'
      })
    );
    await screen.findByText('已保存模型配置');
  });

  it('三项留空即删除模型配置', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '删除配置' }));
    await waitFor(() =>
      expect(client.saveModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '' })
    );
    await screen.findByText('已删除模型配置');
  });

  it('开启本机简述被拒绝时保持原状态并显示原因', async () => {
    vi.mocked(client.saveSummary).mockRejectedValue(new Error('未获准读取历史和网页，无法开启本机简述。'));
    render(<App />);
    const checkbox = await screen.findByRole('checkbox', { name: '为看满 10 秒的普通页面保留短简介' });

    fireEvent.click(checkbox);
    await screen.findByText('未获准读取历史和网页，无法开启本机简述。');
    expect(checkbox).not.toBeChecked();
    expect(client.saveSummary).toHaveBeenCalledWith({ enabled: true, excludedDomains: ['example.com'] });
  });

  it('清除简述前需要确认', async () => {
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '清除全部简述' }));
    expect(client.clearSummaries).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '清除全部简述' }));
    await waitFor(() => expect(client.clearSummaries).toHaveBeenCalledTimes(1));
  });

  it('收回历史授权被拒绝时保持原状', async () => {
    vi.mocked(client.setHistory).mockResolvedValue(true);
    render(<App />);
    const history = await screen.findByRole('checkbox', { name: '也搜浏览历史' });
    expect(history).toBeChecked();

    fireEvent.click(history);
    await screen.findByText('未能收回授权，仍会搜索浏览历史');
    expect(client.setHistory).toHaveBeenCalledWith(false);
    expect(history).toBeChecked();
  });

  it('打开浏览器快捷键设置', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '打开浏览器快捷键设置' }));
    expect(client.openShortcuts).toHaveBeenCalled();
  });

  it('外部撤权后两个开关按实际更新并清掉旧的开启提示', async () => {
    render(<App />);
    const history = await screen.findByRole('checkbox', { name: '也搜浏览历史' });
    const summary = await screen.findByRole('checkbox', { name: '为看满 10 秒的普通页面保留短简介' });
    fireEvent.change(screen.getByLabelText('排除的网站（每行一个域名）'), { target: { value: 'draft.com' } });
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'draft-model' } });

    fireEvent.click(summary);
    await screen.findByText('已开启本机简述');
    expect(summary).toBeChecked();

    vi.mocked(client.getSettings).mockResolvedValue(revoked());
    act(() => permissions.onRemoved.fire({ permissions: ['history'] }));

    await waitFor(() => expect(history).not.toBeChecked());
    expect(summary).not.toBeChecked();
    expect(screen.queryByText('已开启本机简述')).not.toBeInTheDocument();
    expect(screen.getByLabelText('排除的网站（每行一个域名）')).toHaveValue('draft.com');
    expect(screen.getByLabelText('模型名称')).toHaveValue('draft-model');
  });

  it('切回设置页时按实际权限同步', async () => {
    render(<App />);
    const history = await screen.findByRole('checkbox', { name: '也搜浏览历史' });
    expect(history).toBeChecked();

    vi.mocked(client.getSettings).mockResolvedValue(revoked());
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(history).not.toBeChecked());
  });

  it('自己操作期间的权限事件不覆盖结果和提示', async () => {
    let releaseOwn!: (granted: boolean) => void;
    vi.mocked(client.setHistory).mockReturnValue(new Promise<boolean>(resolve => {
      releaseOwn = resolve;
    }));
    let releaseSync!: (value: ReturnType<typeof settings>) => void;
    vi.mocked(client.getSettings)
      .mockResolvedValueOnce(settings())
      .mockReturnValueOnce(new Promise(resolve => {
        releaseSync = resolve;
      }));
    render(<App />);
    const history = await screen.findByRole('checkbox', { name: '也搜浏览历史' });

    fireEvent.click(history);
    act(() => permissions.onRemoved.fire({ permissions: ['history'] }));
    await act(async () => {
      releaseOwn(false);
    });
    expect(history).not.toBeChecked();
    await act(async () => {
      releaseSync(settings());
    });

    expect(history).not.toBeChecked();
    expect(screen.getByText('已收回浏览历史授权')).toBeInTheDocument();
  });

  it('卸载后不再同步', async () => {
    const { unmount } = render(<App />);
    await screen.findByDisplayValue('example.com');
    unmount();

    expect(permissions.onAdded.size()).toBe(0);
    expect(permissions.onRemoved.size()).toBe(0);
    const calls = vi.mocked(client.getSettings).mock.calls.length;
    act(() => {
      permissions.onRemoved.fire({ permissions: ['history'] });
      window.dispatchEvent(new Event('focus'));
    });
    expect(vi.mocked(client.getSettings).mock.calls.length).toBe(calls);
  });

  it('勾选收藏 AI 推荐才随配置提交，关掉时省略属性', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    const classify = screen.getByRole('checkbox', { name: '收藏时让 AI 推荐目录' });
    expect(screen.getByText(/从插件收藏或点「已收藏」/)).toBeVisible();
    expect(classify).not.toBeChecked();

    fireEvent.click(classify);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() =>
      expect(client.saveModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '', classify: true })
    );

    fireEvent.click(classify);
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() =>
      expect(client.saveModel).toHaveBeenLastCalledWith({ endpoint: '', model: '', apiKey: '' })
    );
  });

  it('已开启的收藏推荐在设置页显示为勾选', async () => {
    vi.mocked(client.getSettings).mockResolvedValue({
      ...settings(),
      model: { endpoint: '', model: '', apiKey: '', classify: true }
    });
    render(<App />);

    expect(await screen.findByRole('checkbox', { name: '收藏时让 AI 推荐目录' })).toBeChecked();
  });

  it('标题不再带过时的 2.0', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent('2.0');
  });
});
