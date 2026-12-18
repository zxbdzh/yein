import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('2.0 设置页', () => {
  beforeEach(() => {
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
    await screen.findByText('未获得授权，仍只搜书签和已开标签');
    expect(client.setHistory).toHaveBeenCalledWith(false);
    expect(history).toBeChecked();
  });

  it('打开浏览器快捷键设置', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '打开浏览器快捷键设置' }));
    expect(client.openShortcuts).toHaveBeenCalled();
  });
});
