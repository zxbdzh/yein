import { useEffect, useRef, useState } from 'react';
import { BookOpenText, Bot, CheckCircle2, ChevronDown, History, Keyboard, Monitor, Moon, Palette, Sun, Trash2 } from 'lucide-react';
import type { ThemePreference } from '../../../src/ui/theme/theme-store';
import { saveTheme, themeNames, watchTheme } from '../../theme';
import {
  clearSummaries,
  getSettings,
  loadCatalog,
  matchCatalogModel,
  openShortcuts,
  probeModel,
  readShortcuts,
  releaseUnusedModelOrigins,
  saveModel,
  saveSummary,
  setHistory
} from '../../../src/recall/client';
import type { ModelProbe, ModelSettings, SummarySettings } from '../../../src/recall/types';
import { modelOrigin, outputTokens } from '../../../src/recall/model';
import ModelPicker, { readChoices } from './ModelPicker';
import type { PickerRequest } from './ModelPicker';

const SECTIONS = [
  { id: 'model', label: '模型', icon: Bot },
  { id: 'history', label: '浏览历史', icon: History },
  { id: 'summary', label: '本机简述', icon: BookOpenText },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'appearance', label: '外观', icon: Palette }
] as const;
type SectionId = typeof SECTIONS[number]['id'];
const themes = ['system', 'light', 'dark'] as const;
const icons = { system: Monitor, light: Sun, dark: Moon };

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
  const [modelAuthorized, setModelAuthorized] = useState(false);
  const [shortcuts, setShortcuts] = useState({ popup: '', save: '' });
  const [theme, setTheme] = useState<ThemePreference>('system');
  const [picker, setPicker] = useState<PickerRequest>();
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [probe, setProbe] = useState<{ testing: boolean; result?: ModelProbe }>();
  const [notice, showNotice] = useState<{ area: string; message: string }>();
  const shown = useRef({ history: false, summary: false });
  const mounted = useRef(true);
  const excludedEdited = useRef(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const pickerToggle = useRef<HTMLButtonElement>(null);
  const manualToggle = useRef<HTMLButtonElement>(null);
  const probeTicket = useRef<{ origin: string }>();
  const draftVersion = useRef(0);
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

  useEffect(() => watchTheme(setTheme), []);

  useEffect(() => {
    mounted.current = true;
    const mine = ++version.current;
    void getSettings()
      .then((settings) => {
        if (!mounted.current) return;
        if (!excludedEdited.current) setExcluded(settings.summary.excludedDomains.join('\n'));
        setSavedExcluded(settings.summary.excludedDomains.length);
        if (!draftVersion.current) setModel(settings.model);
        // 开关和模型授权只在自己操作之前可信，避免覆盖更新的结果。
        if (mine === version.current) {
          setSavedModel(settings.model);
          setModelAuthorized(settings.modelAuthorized);
          show(settings.historyEnabled, settings.summary.enabled);
        }
      })
      .catch(() => {
        if (mounted.current && mine === version.current) setNotice('model', '读取设置失败');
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

    // 只同步授权和实际配置，不改正在编辑的域名或模型。
    async function syncSwitches() {
      const started = ++version.current;
      try {
        const settings = await getSettings();
        if (!mounted.current || busy.current || started !== version.current) return;
        setSavedModel(settings.model);
        setModelAuthorized(settings.modelAuthorized);
        // 外部改了权限后旧的“已开启”提示会误导，只在开关真的变了时清掉。
        if (show(settings.historyEnabled, settings.summary.enabled)) showNotice(undefined);
      } catch {
        // 读不到就保持现状，避免把真实权限显示错。
      }
    }
    function onRemoved({ origins }: chrome.permissions.Permissions) {
      // 测试的可能是未保存的另一台服务器，不能只看生效配置，也不能被无关站点的清理误伤。
      const origin = probeTicket.current?.origin;
      if (origin && origins?.some(site => site === origin || site === '<all_urls>' || site === '*://*/*'
        || site === origin.split('://')[0] + '://*/*')) {
        probeTicket.current = undefined;
        setProbe(undefined);
      }
      void syncSwitches();
    }
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void syncSwitches();
    };
    chrome.permissions.onAdded.addListener(syncSwitches);
    chrome.permissions.onRemoved.addListener(onRemoved);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      mounted.current = false;
      // 当前 @types/chrome 对这两个标准事件只声明了 addListener。
      type PermissionEvent = chrome.events.Event<typeof onRemoved>;
      (chrome.permissions.onAdded as PermissionEvent).removeListener(syncSwitches);
      (chrome.permissions.onRemoved as PermissionEvent).removeListener(onRemoved);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  useEffect(() => {
    if (!confirmDelete && !picker) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (picker) {
        setPicker(undefined);
        (picker.manual ? manualToggle : pickerToggle).current?.focus();
      } else setConfirmDelete(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDelete, picker]);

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
    if (saving) return;
    // 只看三个输入框，勾着收藏推荐也不能跳过删除确认。
    const deleted = !trimmed.endpoint && !trimmed.model && !trimmed.apiKey;
    if (configured && deleted && !confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setPicker(undefined);
    const ticket = ++draftVersion.current;
    setSaving(true);
    try {
      await saveModel(trimmed);
      if (!mounted.current) return;
      version.current++;
      setModelAuthorized(!!trimmed.endpoint);
      setSavedModel(trimmed);
      // 浏览器授权弹窗可能等很久，不用刚保存的旧值盖掉后来输入的内容。
      if (ticket !== draftVersion.current) return;
      setModel(trimmed);
      setMatching(false);
      setMatchError(false);
      setConfirmDelete(false);
      if (deleted) {
        probeTicket.current = undefined;
        setProbe(undefined);
      }
      setNotice('model', deleted ? '已删除模型配置' : '已保存模型配置');
      // 保存后立刻清掉测试连接留下的模型网站授权。
      void releaseUnusedModelOrigins().catch(() => {
        // 清理失败不影响已保存的配置。
      });
    } catch (error) {
      if (mounted.current && ticket === draftVersion.current) setNotice('model', error instanceof Error ? error.message : '保存模型配置失败');
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  function testConnection() {
    const input = trimmedModel(model);
    const ticket = { origin: '' };
    try { ticket.origin = modelOrigin(input); } catch { /* 交由 probeModel 显示具体的输入错误。 */ }
    probeTicket.current = ticket;
    setProbe({ testing: true });
    // 必须在点击事件里同步调用：后台要在这一个手势里申请网站授权。
    void probeModel(input).then((result) => {
      // 草稿在测试期间被改过，就不再显示这次结果。
      if (mounted.current && ticket === probeTicket.current) setProbe({ testing: false, result });
    });
  }

  // 用编辑序号而非名称判定：同名模型切换接口、手动换资料或恢复原值都使旧匹配失效。
  function editModel(next: ModelSettings) {
    draftVersion.current++;
    probeTicket.current = undefined;
    setModel(next);
    setPicker(undefined);
    setMatching(false);
    setMatchError(false);
    setConfirmDelete(false);
    setProbe(undefined);
    showNotice(current => current?.area === 'model' ? undefined : current);
  }

  function pickModel({ name, match }: { name: string; match?: ModelSettings['catalog'] }) {
    editModel({ ...model, model: match ? model.model.trim() || name : name, catalog: match });
    modelInput.current?.focus();
    if (match) return;
    const ticket = draftVersion.current;
    setMatching(true);
    void loadCatalog().then(providers => {
      if (!mounted.current || ticket !== draftVersion.current) return;
      const catalog = matchCatalogModel(name, providers, model.endpoint.trim());
      setModel(current => ({ ...current, catalog }));
      setMatching(false);
    }).catch(() => {
      if (!mounted.current || ticket !== draftVersion.current) return;
      setMatching(false);
      setMatchError(true);
    });
  }

  const configured = Boolean(savedModel.endpoint && savedModel.model);
  const needsPermission = configured && !modelAuthorized;
  const modelHost = hostOf(savedModel.endpoint);
  const dirty =
    model.endpoint.trim() !== savedModel.endpoint ||
    model.model.trim() !== savedModel.model ||
    model.apiKey.trim() !== savedModel.apiKey
    || (model.classify === true) !== (savedModel.classify === true)
    || JSON.stringify(model.catalog ?? null) !== JSON.stringify(savedModel.catalog ?? null);
  const entry = model.catalog;
  const stateWords: Record<SectionId, string> = {
    history: historyEnabled ? '已授权' : '未开启',
    summary: summaryEnabled ? '已开启' : '未开启',
    model: dirty ? '未保存' : needsPermission ? '待授权' : configured ? '已配置' : '未配置',
    shortcuts: shortcuts.popup || shortcuts.save ? '已设置' : '未设置',
    appearance: themeNames[theme]
  };
  const shortcutLine =
    shortcuts.popup || shortcuts.save
      ? `唤起搜索 ${shortcuts.popup || '未设置'} · 收藏当前页 ${shortcuts.save || '未设置'}`
      : '未设置';

  function openPicker(manual: boolean) {
    setConfirmDelete(false);
    if (!manual && !model.endpoint.trim()) {
      setNotice('model', '先填写接口地址，再读取接口实际提供的模型');
      document.getElementById('endpoint')?.focus();
      return;
    }
    setPicker(readChoices(model, manual));
  }

  function closePicker() {
    setPicker(undefined);
    (picker?.manual ? manualToggle : pickerToggle).current?.focus();
  }

  return (
    <main className="page">
      <header className="hd">
        <img src="/icons/siftmark-48.png" width="28" height="28" alt="" />
        <h1>页引 · PageCue 设置</h1>
        <span className="ver">{appVersion}</span>
      </header>

      <div className="shell">
        <nav className="nav" aria-label="设置分区">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id}
              onClick={() => { setSection(item.id); setPicker(undefined); setConfirmDelete(false); }}
            >
              <item.icon aria-hidden="true" />
              <span>{item.label}</span>
              <span className={item.id === 'model' && dirty ? 'st dirty' : 'st'}>{stateWords[item.id]}</span>
            </button>
          ))}
        </nav>

        <div className="content">
          <section hidden={section !== 'history'}>
            <h2>浏览历史</h2>
            <p className="state">
              {historyEnabled ? '已授权，搜索时包含本机历史' : '未授权，只搜书签和已开标签'}
            </p>
            <label className="switch">
              <input id="history" type="checkbox" checked={historyEnabled}
                onChange={event => void toggleHistory(event.target.checked)} />
              也搜浏览历史
            </label>
            <p className="hint">读取本机访问时间、标题、网址和来路。收回后，仅来自历史的命中和线索立即消失。</p>
            {status('history')}
          </section>

          <section hidden={section !== 'summary'}>
            <h2>本机简述</h2>
            <p className="state">
              {summaryEnabled ? `已开启 · 排除 ${savedExcluded} 个网站` : '未开启'}
            </p>
            <label className="switch">
              <input id="summary" type="checkbox" checked={summaryEnabled}
                onChange={event => void saveSummarySettings(event.target.checked)} />
              为看满 10 秒的普通页面保留短简介
            </label>
            <label className="exclude-label" htmlFor="excluded">排除的网站（每行一个域名）</label>
            <textarea id="excluded" value={excluded} onChange={event => {
              excludedEdited.current = true;
              setExcluded(event.target.value);
            }} />
            <div className="actions">
              <button type="button" className="primary" onClick={() => void saveSummarySettings(summaryEnabled)}>
                保存排除网站
              </button>
              {status('summary')}
            </div>
            <p className="hint">开启需要浏览历史和网站访问权限。只在前台停留满 10 秒后保存主标题和短简介，最多保留 30 天。关闭或撤权会清除已保存的简述。</p>
            <div className="remove">
              <button type="button" className="danger" onClick={() => void clearAll()}>
                <Trash2 aria-hidden="true" />清除全部简述
              </button>
            </div>
          </section>

          <section hidden={section !== 'model'}>
            <h2>模型</h2>
            <div className="current">
              <span>{needsPermission ? '暂不可用' : '当前生效'}</span>
              {configured ? <div><b>{savedModel.model}</b> <span>{modelHost}</span>
                {needsPermission ? <span className="bad">站点授权已失效，请重新保存配置并授权</span>
                  : <span>收藏推荐{savedModel.classify ? '已开启' : '未开启'}</span>}</div>
                : <span>未配置，补搜和收藏推荐都不可用</span>}
            </div>
            <div className="draft-title"><h3>{dirty ? '正在编辑' : '接口配置'}</h3>
              {dirty && <span className="dirty">有未保存的修改</span>}
            </div>
            <div className="row">
              <label htmlFor="endpoint">接口地址</label>
              <div className="ctl">
                <input
                  id="endpoint"
                  type="text"
                  value={model.endpoint}
                  autoComplete="off" spellCheck={false} placeholder="兼容 OpenAI 的接口，填到 /v1"
                  onChange={(event) => editModel({ ...model, endpoint: event.target.value, catalog: undefined })}
                />
              </div>
            </div>
            <div className="row">
              <label htmlFor="api-key">密钥</label>
              <div className="ctl">
                <input
                  id="api-key"
                  type="password"
                  autoComplete="off" placeholder="可选，仅保存在本机"
                  value={model.apiKey}
                  onChange={(event) => editModel({ ...model, apiKey: event.target.value })}
                />
              </div>
            </div>
            <div className="row">
              <label htmlFor="model-name">模型名称</label>
              <div className="stack">
                <div className="ctl">
                  <input id="model-name" ref={modelInput} type="text" value={model.model} autoComplete="off"
                    spellCheck={false} placeholder="手动填写，或从接口读取"
                    onChange={event => editModel({ ...model, model: event.target.value, catalog: undefined })} />
                  <button type="button" ref={pickerToggle} aria-expanded={picker?.manual === false}
                    disabled={saving} onClick={() => picker && !picker.manual ? closePicker() : openPicker(false)}>读取模型 <ChevronDown aria-hidden="true" /></button>
                </div>
                {picker && !picker.manual && <ModelPicker request={picker} model={model.model} onPick={pickModel}
                  onRetry={() => openPicker(false)} onClose={closePicker} />}
              </div>
            </div>
            <div className="row">
              <span>模型资料</span>
              <div className="stack">
                <div className="ctl">
                  <span className="match" role="status">{matching ? '正在匹配…' : matchError ? '目录暂不可用，可继续使用接口模型'
                    : entry ? <>已匹配 <b>{entry.name}</b> · {entry.provider}</>
                    : model.model.trim() ? '未匹配条目' : '选定后自动匹配 models.dev'}</span>
                  <button type="button" className="link" ref={manualToggle} disabled={saving} aria-expanded={picker?.manual === true}
                    onClick={() => picker?.manual ? closePicker() : openPicker(true)}>手动匹配</button>
                </div>
                {picker?.manual && <ModelPicker request={picker} model={model.model} onPick={pickModel}
                  onRetry={() => openPicker(true)} onClose={closePicker} />}
                {model.model.trim() && !matching && <details>
                  <summary>查看详情</summary>
                  {entry && <div>models.dev · {entry.provider} / {entry.id}</div>}
                  {entry?.context && <div>上下文 {entry.context.toLocaleString('zh-CN')} token</div>}
                  {entry && (entry.inputCost !== undefined || entry.outputCost !== undefined) &&
                    <div>每百万 token（美元） · 输入 {entry.inputCost ?? '未知'} · 输出 {entry.outputCost ?? '未知'}</div>}
                  <div>本次请求最多 {outputTokens(model)} token</div>
                </details>}
              </div>
            </div>
            <div className="row">
              <span>连接状态</span>
              <div className="ctl">
                <div className="probe" role="status">
                  {probe?.testing ? '正在测试当前输入…' : probe?.result ? <>
                    <span>{model.model.trim()}{probe.result.servedModel && probe.result.servedModel !== model.model.trim()
                      ? ' · 接口返回 ' + probe.result.servedModel : ''}</span>
                    <span className={probe.result.ok ? 'result' : 'result bad'}>{probe.result.message}</span>
                  </> : '未测试'}
                </div>
                <button type="button" onClick={testConnection} disabled={probe?.testing || saving}>
                  {probe?.testing ? '测试中…' : '测试连接'}
                </button>
              </div>
            </div>
            <div className="recommend">
              <label><input type="checkbox" checked={model.classify === true}
                onChange={event => {
                  // 开关不改变接口或模型资料，只有在保存尚未结束时才要作废旧回填。
                  if (saving) draftVersion.current++;
                  setModel({ ...model, classify: event.target.checked });
                  setConfirmDelete(false);
                  showNotice(undefined);
                }} />收藏时让 AI 推荐目录</label>
              <p className="hint">开启后，从插件收藏或点「已收藏」，会发送标题、域名、候选目录、网页简介（标题说不清用途时才取）和网页正文开头 2000 字。追问附最近六轮对话，不再重发正文。手写用途留在本机，点「移到」才移动。</p>
            </div>
            <div className="actions">
              <button type="button" className="primary" disabled={saving || matching || confirmDelete} onClick={() => void saveModelSettings(model)}>
                {saving ? '保存中…' : '保存配置'}
              </button>
              {dirty && <button type="button" disabled={saving} onClick={() => editModel(savedModel)}>恢复已保存值</button>}
              {status('model')}
            </div>
            <p className="hint">仅在你确认补搜后发送当次搜索词。密钥保存在本机，未额外加密。</p>
            <div className="remove">
              {confirmDelete ? (
                <div className="confirm">
                  <span>删除后补搜和收藏推荐都会停用，书签不受影响</span>
                  <button type="button" disabled={saving} onClick={() => setConfirmDelete(false)}>取消</button>
                  <button type="button" disabled={saving} className="danger" onClick={() => void saveModelSettings(EMPTY_MODEL)}>
                    确认删除
                  </button>
                </div>
              ) : (
                <button type="button" disabled={saving} className="danger" onClick={() => { setPicker(undefined); setConfirmDelete(true); }}>
                  <Trash2 aria-hidden="true" />删除配置
                </button>
              )}
            </div>
          </section>

          <section hidden={section !== 'shortcuts'}>
            <h2>快捷键</h2>
            <p className="state">{shortcutLine}</p>
            <div className="actions">
              <button type="button" onClick={() => void openShortcuts()}>
                打开浏览器快捷键设置
              </button>
            </div>
            <p className="hint">在「唤起搜索」一栏设按键。若原按键还绑在「激活扩展程序」，先解除旧绑定。</p>
          </section>

          <section hidden={section !== 'appearance'}>
            <h2>外观</h2>
            <p className="state">搜索、收藏提示和设置页会同时切换。</p>
            <div role="group" aria-label="主题" className="themes">
              {themes.map(item => {
                const Icon = icons[item];
                return <button key={item} type="button" aria-pressed={theme === item} onClick={() => {
                  showNotice(undefined);
                  void saveTheme(item).catch(() => setNotice('appearance', '外观保存失败，请重试'));
                }}>
                  <Icon aria-hidden="true" />{themeNames[item]}
                  {theme === item && <CheckCircle2 aria-hidden="true" />}
                </button>;
              })}
            </div>
            {status('appearance')}
          </section>
        </div>
      </div>
    </main>
  );
}
