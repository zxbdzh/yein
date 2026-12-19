import { useEffect, useRef, useState } from 'react';
import {
  clearSummaries,
  getSettings,
  openShortcuts,
  probeModel,
  readShortcuts,
  releaseUnusedModelOrigins,
  saveModel,
  saveSummary,
  setHistory
} from '../../../src/recall/client';
import type { ModelProbe, ModelSettings, SummarySettings } from '../../../src/recall/types';
import { outputTokens } from '../../../src/recall/model';
import ModelPicker, { tokenLabel } from './ModelPicker';

type SectionId = 'history' | 'summary' | 'model' | 'shortcuts';

const SECTIONS: { id: SectionId; label: string }[] = [
  { id: 'history', label: '浏览历史' },
  { id: 'summary', label: '本机简述' },
  { id: 'model', label: '模型' },
  { id: 'shortcuts', label: '快捷键' }
];

const EMPTY_MODEL: ModelSettings = { endpoint: '', model: '', apiKey: '' };

function parseDomains(value: string): string[] {
  return value.split(/[\s,，]+/).filter(Boolean);
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return '';
  }
}

export default function App() {
  const [section, setSection] = useState<SectionId>('model');
  const [historyEnabled, setHistoryEnabled] = useState(false);
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [excluded, setExcluded] = useState('');
  const [savedExcluded, setSavedExcluded] = useState(0);
  const [model, setModel] = useState<ModelSettings>(EMPTY_MODEL);
  const [savedModel, setSavedModel] = useState<ModelSettings>(EMPTY_MODEL);
  const [shortcuts, setShortcuts] = useState({ popup: '', save: '' });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'endpoint' | 'manual'>('endpoint');
  const [matching, setMatching] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [probe, setProbe] = useState<{ testing: boolean; result?: ModelProbe }>();
  const [notice, showNotice] = useState<{ area: string; message: string }>();
  const shown = useRef({ history: false, summary: false });
  const mounted = useRef(true);
  const modelInput = useRef<HTMLInputElement>(null);
  const pickerToggle = useRef<HTMLButtonElement>(null);
  const manualToggle = useRef<HTMLButtonElement>(null);
  const probeTicket = useRef(0);
  // 自己操作起止和每次同步都推进序号，在途的过期同步结果直接丢弃；操作进行中同步不落地。
  const busy = useRef(0);
  const version = useRef(0);

  const appVersion = chrome.runtime.getManifest().version;

  function setNotice(area: string, message: string) {
    showNotice({ area, message });
  }
  function status(area: string) {
    return notice?.area === area && <p className="note" role="status">{notice.message}</p>;
  }
  function show(history: boolean, summary: boolean) {
    const changed = shown.current.history !== history || shown.current.summary !== summary;
    shown.current = { history, summary };
    setHistoryEnabled(history);
    setSummaryEnabled(summary);
    return changed;
  }

  useEffect(() => {
    mounted.current = true;
    const mine = ++version.current;
    void getSettings()
      .then((settings) => {
        if (!mounted.current) return;
        setExcluded(settings.summary.excludedDomains.join('\n'));
        setSavedExcluded(settings.summary.excludedDomains.length);
        setModel(settings.model);
        setSavedModel(settings.model);
        // 开关只在自己操作之前可信，避免覆盖更新的结果。
        if (mine === version.current) show(settings.historyEnabled, settings.summary.enabled);
      })
      .catch(() => {
        if (mounted.current && mine === version.current) setNotice('history', '读取设置失败');
      });

    void readShortcuts()
      .then((keys) => {
        if (mounted.current) setShortcuts(keys);
      })
      .catch(() => {
        // 读不到按键就不显示状态词，不影响设置本身。
      });
    // 打开设置页时清掉测试连接可能留下的模型网站授权。
    void releaseUnusedModelOrigins().catch(() => {
      // 清理失败不影响设置页。
    });

    // 只同步两个开关：域名和模型输入可能是未保存的草稿，外部撤权不该清掉。
    async function syncSwitches() {
      const started = ++version.current;
      try {
        const settings = await getSettings();
        if (!mounted.current || busy.current || started !== version.current) return;
        // 外部改了权限后旧的“已开启”提示会误导，只在开关真的变了时清掉。
        if (show(settings.historyEnabled, settings.summary.enabled)) showNotice(undefined);
      } catch {
        // 读不到就保持现状，避免把真实权限显示错。
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void syncSwitches();
    };
    chrome.permissions.onAdded.addListener(syncSwitches);
    chrome.permissions.onRemoved.addListener(syncSwitches);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      mounted.current = false;
      // 当前 @types/chrome 对这两个标准事件只声明了 addListener。
      type PermissionEvent = chrome.events.Event<() => void>;
      (chrome.permissions.onAdded as PermissionEvent).removeListener(syncSwitches);
      (chrome.permissions.onRemoved as PermissionEvent).removeListener(syncSwitches);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  useEffect(() => {
    if (!confirmDelete) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmDelete(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDelete]);

  async function toggleHistory(enabled: boolean) {
    version.current++;
    busy.current++;
    try {
      const granted = await setHistory(enabled);
      if (!mounted.current) return;
      show(granted, granted ? summaryEnabled : false);
      setNotice('history',
        granted === enabled
          ? enabled
            ? '已授权读取浏览历史'
            : '已收回浏览历史授权'
          : granted ? '未能收回授权，仍会搜索浏览历史' : '未获得授权，仍只搜书签和已开标签'
      );
    } catch {
      if (mounted.current) setNotice('history', '无法更改历史授权');
    } finally {
      busy.current--;
      version.current++;
    }
  }

  async function saveSummarySettings(enabled: boolean) {
    const next: SummarySettings = { enabled, excludedDomains: parseDomains(excluded) };
    version.current++;
    busy.current++;
    try {
      // 开启时会在这次点击里申请权限，等待其他操作会失去用户手势。
      await saveSummary(next);
      if (!mounted.current) return;
      show(enabled || historyEnabled, enabled);
      setSavedExcluded(next.excludedDomains.length);
      setNotice('summary', enabled === summaryEnabled ? '已保存排除网站' : enabled ? '已开启本机简述' : '已关闭并清除本机简述');
    } catch (error) {
      if (mounted.current) setNotice('summary', error instanceof Error ? error.message : '保存简述设置失败');
    } finally {
      busy.current--;
      version.current++;
    }
  }

  async function clearAll() {
    if (!window.confirm('清除全部本机简述？清除后无法恢复。')) return;
    try {
      await clearSummaries();
      if (mounted.current) setNotice('summary', '已清除全部本机简述');
    } catch {
      if (mounted.current) setNotice('summary', '清除简述失败');
    }
  }

  function trimmedModel(next: ModelSettings): ModelSettings {
    const trimmed: ModelSettings = {
      endpoint: next.endpoint.trim(),
      model: next.model.trim(),
      apiKey: next.apiKey.trim()
    };
    // 关掉时省略属性，后台按未开启处理。
    if (next.classify) trimmed.classify = true;
    if (next.catalog && trimmed.model) trimmed.catalog = next.catalog;
    return trimmed;
  }

  async function saveModelSettings(next: ModelSettings) {
    const trimmed = trimmedModel(next);
    try {
      await saveModel(trimmed);
      if (!mounted.current) return;
      setModel(trimmed);
      setSavedModel(trimmed);
      setProbe(undefined);
      setConfirmDelete(false);
      setNotice('model', trimmed.endpoint || trimmed.model || trimmed.apiKey ? '已保存模型配置' : '已删除模型配置');
      // 保存后立刻清掉测试连接留下的模型网站授权。
      void releaseUnusedModelOrigins().catch(() => {
        // 清理失败不影响已保存的配置。
      });
    } catch (error) {
      if (mounted.current) setNotice('model', error instanceof Error ? error.message : '保存模型配置失败');
    }
  }

  function testConnection() {
    const ticket = ++probeTicket.current;
    setProbe({ testing: true });
    // 必须在点击事件里同步调用：后台要在这一个手势里申请网站授权。
    void probeModel(trimmedModel(model)).then((result) => {
      // 草稿在测试期间被改过，就不再显示这次结果。
      if (mounted.current && ticket === probeTicket.current) setProbe({ testing: false, result });
    });
  }

  // 改了模型配置，之前的测试结果和保存提示都不再对应当前输入。
  function editModel(next: ModelSettings) {
    probeTicket.current += 1;
    // 换了模型名，之前的 models.dev 匹配不再对应当前模型。
    setModel(next.model === model.model ? next : { ...next, catalog: undefined });
    setMatching(false);
    setProbe(undefined);
    showNotice(current => (current?.area === 'model' ? undefined : current));
  }

  const configured = Boolean(savedModel.endpoint && savedModel.model);
  const modelHost = hostOf(savedModel.endpoint);
  const dirty =
    model.endpoint.trim() !== savedModel.endpoint ||
    model.model.trim() !== savedModel.model ||
    model.apiKey.trim() !== savedModel.apiKey
    || (model.classify === true) !== (savedModel.classify === true)
    || JSON.stringify(model.catalog ?? null) !== JSON.stringify(savedModel.catalog ?? null);
  const stateOn: Record<SectionId, boolean> = {
    history: historyEnabled,
    summary: summaryEnabled,
    model: configured,
    shortcuts: Boolean(shortcuts.popup || shortcuts.save)
  };
  const stateWords: Record<SectionId, string> = {
    history: historyEnabled ? '已授权' : '未开启',
    summary: summaryEnabled ? '已开启' : '未开启',
    model: configured ? '已配置' : '未配置',
    shortcuts: stateOn.shortcuts ? '已设置' : '未设置'
  };
  const shortcutLine =
    shortcuts.popup || shortcuts.save
      ? `唤起搜索 ${shortcuts.popup || '未设置'} · 收藏当前页 ${shortcuts.save || '未设置'}`
      : '未设置';

  function openPicker(mode: 'endpoint' | 'manual') {
    setPickerMode(mode);
    setPickerOpen(true);
  }

  function matchLine(): string {
    if (matching) return '正在匹配…';
    const request = `本次请求最多 ${outputTokens(model)} token`;
    const entry = model.catalog;
    if (!entry) return `未匹配条目 · ${request}`;
    const parts = [`${entry.name}（${entry.provider} / ${entry.id}）`];
    if (entry.reasoning) parts.push('推理');
    if (entry.context) parts.push(`${tokenLabel(entry.context)} 上下文`);
    if (entry.inputCost !== undefined) parts.push(`输入 $${entry.inputCost}`);
    if (entry.outputCost !== undefined) parts.push(`输出 $${entry.outputCost}`);
    return `已匹配 ${parts.join(' · ')} · ${request}`;
  }

  return (
    <main className="page">
      <header className="hd">
        <span className="mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            <path d="M15.6 6.4c-1-.8-2.3-1.2-3.8-1.2-2.6 0-4.5 1.3-4.5 3.3 0 4.5 8.4 2.2 8.4 6.9 0 2-1.9 3.5-4.6 3.5-1.8 0-3.4-.6-4.6-1.6" />
          </svg>
        </span>
        <h1>设置</h1>
        <span className="ver">{appVersion}</span>
      </header>

      <div className="shell">
        <nav className="nav" aria-label="设置分区">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id}
              onClick={() => setSection(item.id)}
            >
              <span className="dot" data-on={stateOn[item.id]} />
              <span>{item.label}</span>
              <span className="st">{stateWords[item.id]}</span>
            </button>
          ))}
        </nav>

        <div className="content">
          <section hidden={section !== 'history'}>
            <h2>浏览历史</h2>
            <p className="state">
              {historyEnabled ? '已授权，搜索时包含本机历史' : '未授权，只搜书签和已开标签'}
            </p>
            <div className="row">
              <label htmlFor="history">也搜浏览历史</label>
              <div className="ctl">
                <input
                  id="history"
                  type="checkbox"
                  checked={historyEnabled}
                  onChange={(event) => void toggleHistory(event.target.checked)}
                />
              </div>
            </div>
            <p className="hint">读取本机访问时间、标题、网址和来路。收回后，仅来自历史的命中和线索立即消失。</p>
            {status('history')}
          </section>

          <section hidden={section !== 'summary'}>
            <h2>本机简述</h2>
            <p className="state">
              {summaryEnabled ? `已开启 · 排除 ${savedExcluded} 个网站` : '未开启'}
            </p>
            <div className="row">
              <label htmlFor="summary">为看满 10 秒的普通页面保留短简介</label>
              <div className="ctl">
                <input
                  id="summary"
                  type="checkbox"
                  checked={summaryEnabled}
                  onChange={(event) => void saveSummarySettings(event.target.checked)}
                />
              </div>
            </div>
            <div className="row">
              <label htmlFor="excluded">排除的网站（每行一个域名）</label>
              <div className="ctl">
                <textarea
                  id="excluded"
                  value={excluded}
                  onChange={(event) => setExcluded(event.target.value)}
                />
              </div>
            </div>
            <div className="actions">
              <button type="button" onClick={() => void saveSummarySettings(summaryEnabled)}>
                保存排除网站
              </button>
              <button type="button" className="danger" onClick={() => void clearAll()}>
                清除全部简述
              </button>
            </div>
            {status('summary')}
            <p className="hint">开启需要浏览历史和网站访问权限。仅在前台停留满 10 秒后保存主标题和短简介，最长 30 天。关闭或撤权会清除已保存的简述。</p>
          </section>

          <section hidden={section !== 'model'}>
            <h2>模型</h2>
            <p className="state">
              {configured
                ? `已配置：${savedModel.model}${modelHost ? `（${modelHost}）` : ''} · 收藏推荐${savedModel.classify ? '已开启' : '未开启'}`
                : '未配置，补搜和收藏推荐都不可用'}
            </p>
            <div className="row">
              <label htmlFor="endpoint">接口地址</label>
              <div className="ctl">
                <input
                  id="endpoint"
                  type="text"
                  value={model.endpoint}
                  onChange={(event) => editModel({ ...model, endpoint: event.target.value })}
                />
              </div>
            </div>
            <div className="row">
              <label htmlFor="model-name">模型名称</label>
              <div className="ctl">
                <input
                  id="model-name"
                  ref={modelInput}
                  type="text"
                  value={model.model}
                  onChange={(event) => editModel({ ...model, model: event.target.value })}
                />
                <button type="button" ref={pickerToggle} onClick={() => openPicker('endpoint')}>识别模型</button>
              </div>
            </div>
            {model.model.trim() && (
              <div className="row">
                <span className="label">models.dev</span>
                <div className="ctl">
                  <span className="match">{matchLine()}</span>
                  <button type="button" ref={manualToggle} onClick={() => openPicker('manual')}>手动匹配</button>
                </div>
              </div>
            )}
            {pickerOpen && (
              <ModelPicker
                draft={model}
                manual={pickerMode === 'manual'}
                onPick={(name, pending) => {
                  editModel({ ...model, model: name });
                  setMatching(pending);
                  setPickerOpen(false);
                  modelInput.current?.focus();
                }}
                onMatch={(match, forModel) => {
                  // 迟到的匹配只对原来选中的模型名生效。
                  setModel(current => current.model === forModel ? { ...current, ...(match ? { catalog: match } : {}) } : current);
                  setMatching(false);
                }}
                onClose={() => {
                  setPickerOpen(false);
                  (pickerMode === 'manual' ? manualToggle.current : pickerToggle.current)?.focus();
                }}
              />
            )}
            <div className="row">
              <label htmlFor="api-key">密钥</label>
              <div className="ctl">
                <input
                  id="api-key"
                  type="password"
                  value={model.apiKey}
                  onChange={(event) => editModel({ ...model, apiKey: event.target.value })}
                />
              </div>
            </div>
            <div className="row">
              <label htmlFor="classify">收藏时让 AI 推荐目录</label>
              <div className="ctl">
                <input
                  id="classify"
                  type="checkbox"
                  checked={model.classify === true}
                  onChange={(event) => setModel({ ...model, classify: event.target.checked })}
                />
              </div>
            </div>
            <p className="hint">
              开启后，从插件收藏或点「已收藏」，会向模型发送标题、域名和候选目录路径。标题不清时可附网页简介。追问会带上最近六轮对话。手写用途留在本机，点「移到」才移动书签。
            </p>
            <div className="actions">
              <button type="button" onClick={testConnection} disabled={probe?.testing}>
                {probe?.testing ? '测试中…' : '测试连接'}
              </button>
              <button type="button" className="primary" onClick={() => void saveModelSettings(model)}>
                保存配置
              </button>
              {confirmDelete ? (
                <span className="confirm">
                  <span>删除后补搜和收藏推荐都会停用，书签不受影响</span>
                  <button type="button" className="danger" onClick={() => void saveModelSettings(EMPTY_MODEL)}>
                    确认删除
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)}>取消</button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmDelete(true)}>删除配置</button>
              )}
              {dirty && <span className="dirty">有未保存的修改</span>}
            </div>
            {probe?.result && (
              <p className={probe.result.ok ? 'result' : 'result bad'} role="status">
                {probe.result.message}
              </p>
            )}
            {status('model')}
            <p className="hint">
              使用兼容 OpenAI 的地址，填到 /v1 即可（自动补全 /chat/completions）。请求输出上限按匹配到的条目设置，最多 1024 token；未匹配条目时为 768 token。仅主动确认补搜时发送当次搜索词。密钥仅存本机，未额外加密。
            </p>
          </section>

          <section hidden={section !== 'shortcuts'}>
            <h2>快捷键</h2>
            <p className="state">{shortcutLine}</p>
            <div className="actions">
              <button type="button" onClick={() => void openShortcuts()}>
                打开浏览器快捷键设置
              </button>
            </div>
            <p className="hint">把唤起搜索的按键设为 Ctrl+Shift+K。已有的绑定不会被改动。</p>
          </section>
        </div>
      </div>
    </main>
  );
}
