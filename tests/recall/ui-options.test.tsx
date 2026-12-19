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
  saveModel: vi.fn(),
  probeModel: vi.fn(),
  loadCatalog: vi.fn(),
  matchProvider: vi.fn(),
  listEndpointModels: vi.fn(),
  releaseUnusedModelOrigins: vi.fn(),
  readShortcuts: vi.fn()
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

/** 四个分区都保持挂载，未选中的用 hidden 隐藏，角色查询要先切到对应分区。 */
function openSection(name: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
}

function model(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, name, reasoning: false, toolCall: false, ...extra };
}

function catalog() {
  return [
    {
      id: 'openai',
      name: 'OpenAI',
      api: 'https://api.openai.com/v1',
      models: [
        model('gpt-x', 'GPT X', { reasoning: true, toolCall: true, context: 128000, inputCost: 3, outputCost: 15 }),
        model('gpt-mini', 'GPT mini', { toolCall: true })
      ]
    },
    {
      id: 'anthropic',
      name: 'Anthropic',
      api: 'https://api.anthropic.com/v1',
      models: Array.from({ length: 13 }, (_, index) => model(`claude-${index + 1}`, `Claude ${index + 1}`))
    }
  ];
}

describe('2.0 设置页', () => {
  let permissions: { onAdded: ReturnType<typeof permissionEvent>; onRemoved: ReturnType<typeof permissionEvent> };

  beforeEach(() => {
    permissions = { onAdded: permissionEvent(), onRemoved: permissionEvent() };
    vi.stubGlobal('chrome', { permissions, runtime: { getManifest: () => ({ version: '9.9.9' }) } });
    vi.mocked(client.getSettings).mockResolvedValue(settings());
    vi.mocked(client.setHistory).mockResolvedValue(true);
    vi.mocked(client.saveSummary).mockResolvedValue(undefined);
    vi.mocked(client.clearSummaries).mockResolvedValue(undefined);
    vi.mocked(client.saveModel).mockResolvedValue(undefined);
    vi.mocked(client.openShortcuts).mockResolvedValue(undefined);
    vi.mocked(client.probeModel).mockResolvedValue({ ok: false, message: '未测试', ms: 0 });
    vi.mocked(client.loadCatalog).mockResolvedValue([]);
    vi.mocked(client.listEndpointModels).mockResolvedValue([]);
    vi.mocked(client.releaseUnusedModelOrigins).mockResolvedValue(undefined);
    vi.mocked(client.readShortcuts).mockResolvedValue({ popup: '', save: '' });
    // 目录匹配的最小替身：接口地址以服务商的 api 开头即算命中。
    vi.mocked(client.matchProvider).mockImplementation((endpoint, providers) =>
      providers.find(provider => provider.api && endpoint.startsWith(provider.api))
    );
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
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(client.saveModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '' })
    );
    await screen.findByText('已删除模型配置');
  });

  it('开启本机简述被拒绝时保持原状态并显示原因', async () => {
    vi.mocked(client.saveSummary).mockRejectedValue(new Error('未获准读取历史和网页，无法开启本机简述。'));
    render(<App />);
    openSection('本机简述');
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
    openSection('本机简述');

    fireEvent.click(screen.getByRole('button', { name: '清除全部简述' }));
    expect(client.clearSummaries).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '清除全部简述' }));
    await waitFor(() => expect(client.clearSummaries).toHaveBeenCalledTimes(1));
  });

  it('收回历史授权被拒绝时保持原状', async () => {
    vi.mocked(client.setHistory).mockResolvedValue(true);
    render(<App />);
    openSection('浏览历史');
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
    openSection('快捷键');

    fireEvent.click(screen.getByRole('button', { name: '打开浏览器快捷键设置' }));
    expect(client.openShortcuts).toHaveBeenCalled();
  });

  it('外部撤权后两个开关按实际更新并清掉旧的开启提示', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');
    openSection('本机简述');
    const history = screen.getByLabelText('也搜浏览历史') as HTMLInputElement;
    const summary = screen.getByRole('checkbox', { name: '为看满 10 秒的普通页面保留短简介' });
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
    openSection('浏览历史');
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
    openSection('浏览历史');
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

  it('切分区后草稿还在，导航状态词随已保存状态变化', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'draft-model' } });
    expect(screen.getByText('有未保存的修改')).toBeInTheDocument();
    openSection('本机简述');
    expect(screen.getByLabelText('模型名称')).toHaveValue('draft-model');
    expect(screen.getByRole('button', { name: /^浏览历史/ })).toHaveTextContent('已授权');
    expect(screen.getByRole('button', { name: /^本机简述/ })).toHaveTextContent('未开启');
    expect(screen.getByRole('button', { name: /^模型/ })).toHaveTextContent('未配置');

    vi.mocked(client.getSettings).mockResolvedValue(revoked());
    act(() => permissions.onRemoved.fire({ permissions: ['history'] }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^浏览历史/ })).toHaveTextContent('未开启')
    );
    expect(screen.getByLabelText('模型名称')).toHaveValue('draft-model');
  });

  it('测试连接成功时写明结果，进行中按钮禁用', async () => {
    let release!: (result: { ok: boolean; message: string; ms: number; servedModel?: string }) => void;
    vi.mocked(client.probeModel).mockReturnValue(new Promise(resolve => {
      release = resolve;
    }));
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    expect(screen.getByRole('button', { name: '测试中…' })).toBeDisabled();

    await act(async () => {
      release({ ok: true, message: '连接成功，用时 320 毫秒', ms: 320, servedModel: 'gpt-x' });
    });
    expect(screen.getByText('连接成功，用时 320 毫秒')).not.toHaveClass('bad');
    expect(client.probeModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '' });
  });

  it('测试连接失败时用警示色写明原因', async () => {
    vi.mocked(client.probeModel).mockResolvedValue({ ok: false, message: '密钥无效或没有权限', ms: 120 });
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));

    expect(await screen.findByText('密钥无效或没有权限')).toHaveClass('bad');
  });

  it('改了模型配置后，旧的测试结果不再显示，迟到的结果也不补上', async () => {
    let release!: (result: { ok: boolean; message: string; ms: number }) => void;
    vi.mocked(client.probeModel).mockReturnValue(new Promise(resolve => {
      release = resolve;
    }));
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'draft-model' } });
    expect(screen.getByRole('button', { name: '测试连接' })).toBeEnabled();

    await act(async () => {
      release({ ok: false, message: '密钥无效或没有权限', ms: 120 });
    });
    expect(screen.queryByText('密钥无效或没有权限')).toBeNull();
  });

  it('模型名为空时只提示先填模型名称，不发测试请求', async () => {
    vi.mocked(client.probeModel).mockResolvedValue({ ok: false, message: '请先填写或识别模型名称', ms: 0 });
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));

    expect(await screen.findByText('请先填写或识别模型名称')).toHaveClass('bad');
    expect(client.probeModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '' });
  });

  it('识别面板按接口地址命中服务商，点模型即填入并收起', async () => {
    vi.mocked(client.loadCatalog).mockResolvedValue(catalog());
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.change(screen.getByLabelText('接口地址'), {
      target: { value: 'https://api.openai.com/v1/chat/completions' }
    });
    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));

    expect(await screen.findByText('已按接口地址识别为 OpenAI')).toBeInTheDocument();
    expect(screen.getByText('128K 上下文')).toBeInTheDocument();
    expect(screen.getByText('输入 $3')).toBeInTheDocument();
    expect(screen.getByText('输出 $15')).toBeInTheDocument();
    expect(screen.queryByLabelText('搜索服务商')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /gpt-x/ }));
    expect(screen.getByLabelText('模型名称')).toHaveValue('gpt-x');
    expect(screen.queryByText('已按接口地址识别为 OpenAI')).not.toBeInTheDocument();
  });

  it('识别面板可搜索服务商并返回列表', async () => {
    vi.mocked(client.loadCatalog).mockResolvedValue(catalog());
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));
    const search = await screen.findByLabelText('搜索服务商');
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'ANTH' } });
    expect(screen.queryByText('OpenAI')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Anthropic/ }));

    expect(await screen.findByText('claude-1')).toBeInTheDocument();
    expect(screen.queryByLabelText('搜索服务商')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回服务商列表' }));
    expect(await screen.findByLabelText('搜索服务商')).toBeInTheDocument();
  });

  it('模型超过 12 个时可筛选，Esc 或收起关闭面板', async () => {
    vi.mocked(client.loadCatalog).mockResolvedValue(catalog());
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));
    fireEvent.click(await screen.findByRole('button', { name: /Anthropic/ }));

    const filter = await screen.findByLabelText('筛选模型');
    fireEvent.change(filter, { target: { value: 'claude-1' } });
    expect(screen.getByText('claude-1')).toBeInTheDocument();
    expect(screen.getByText('claude-13')).toBeInTheDocument();
    expect(screen.queryByText('claude-2')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('筛选模型')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));
    fireEvent.click(await screen.findByRole('button', { name: '收起' }));
    expect(screen.queryByRole('button', { name: '收起' })).not.toBeInTheDocument();
  });

  it('目录读取失败后可以重试', async () => {
    vi.mocked(client.loadCatalog)
      .mockRejectedValueOnce(new Error('读取目录失败：网络不可用'))
      .mockResolvedValue(catalog());
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));
    await screen.findByText('读取目录失败：网络不可用');
    expect(screen.queryByText('OpenAI')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('OpenAI')).toBeInTheDocument();
    expect(client.loadCatalog).toHaveBeenCalledTimes(2);
  });

  it('接口读取失败不影响目录', async () => {
    vi.mocked(client.getSettings).mockResolvedValue({
      ...settings(),
      model: { endpoint: 'https://api.example.com/v1/chat/completions', model: 'gpt-x', apiKey: 'secret' }
    });
    vi.mocked(client.loadCatalog).mockResolvedValue(catalog());
    vi.mocked(client.listEndpointModels).mockRejectedValue(new Error('接口不支持列出模型'));
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));
    fireEvent.click(await screen.findByRole('button', { name: '读取接口的模型' }));

    expect(await screen.findByText('接口不支持列出模型')).toBeInTheDocument();
    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.getByText('已配置：gpt-x（api.example.com） · 收藏推荐未开启')).toBeInTheDocument();
  });

  it('没有已保存配置时只提示先保存', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '识别模型' }));

    expect(await screen.findByText('保存配置后，可从这里读取接口实际提供的模型')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '读取接口的模型' })).not.toBeInTheDocument();
  });

  it('删除配置需要两步确认，取消或 Esc 恢复原状', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');

    fireEvent.click(screen.getByRole('button', { name: '删除配置' }));
    expect(client.saveModel).not.toHaveBeenCalled();
    await screen.findByText('删除后补搜和收藏推荐都会停用，书签不受影响');

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByText('删除后补搜和收藏推荐都会停用，书签不受影响')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除配置' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除配置' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '删除配置' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除配置' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(client.saveModel).toHaveBeenCalledWith({ endpoint: '', model: '', apiKey: '' })
    );
  });

  it('打开设置页和保存后都清理多余的模型网站授权', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');
    expect(client.releaseUnusedModelOrigins).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(client.releaseUnusedModelOrigins).toHaveBeenCalledTimes(2));
  });

  it('快捷键已绑定时写出实际按键', async () => {
    vi.mocked(client.readShortcuts).mockResolvedValue({ popup: 'Ctrl+Shift+K', save: 'Ctrl+Shift+S' });
    render(<App />);
    await screen.findByDisplayValue('example.com');
    openSection('快捷键');

    expect(await screen.findByText('唤起搜索 Ctrl+Shift+K · 收藏当前页 Ctrl+Shift+S')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^快捷键/ })).toHaveTextContent('已设置');
  });

  it('快捷键未绑定时显示未设置', async () => {
    render(<App />);
    await screen.findByDisplayValue('example.com');
    openSection('快捷键');

    expect(await screen.findByText('未设置', { selector: 'p.state' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^快捷键/ })).toHaveTextContent('未设置');
  });
});
