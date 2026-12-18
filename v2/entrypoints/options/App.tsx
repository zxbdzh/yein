import { useEffect, useRef, useState } from 'react';
import {
  clearSummaries,
  getSettings,
  openShortcuts,
  saveModel,
  saveSummary,
  setHistory
} from '../../../src/recall/client';
import type { ModelSettings, SummarySettings } from '../../../src/recall/types';

function parseDomains(value: string): string[] {
  return value.split(/[\s,，]+/).filter(Boolean);
}

export default function App() {
  const [historyEnabled, setHistoryEnabled] = useState(false);
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [excluded, setExcluded] = useState('');
  const [model, setModel] = useState<ModelSettings>({ endpoint: '', model: '', apiKey: '' });
  const [notice, showNotice] = useState<{ area: string; message: string }>();
  const shown = useRef({ history: false, summary: false });
  const mounted = useRef(true);
  // 自己操作起止和每次同步都推进序号，在途的过期同步结果直接丢弃；操作进行中同步不落地。
  const busy = useRef(0);
  const version = useRef(0);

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
        setModel(settings.model);
        // 开关只在自己操作之前可信，避免覆盖更新的结果。
        if (mine === version.current) show(settings.historyEnabled, settings.summary.enabled);
      })
      .catch(() => {
        if (mounted.current && mine === version.current) setNotice('history', '读取设置失败');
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

  async function saveModelSettings(next: ModelSettings) {
    const trimmed: ModelSettings = {
      endpoint: next.endpoint.trim(),
      model: next.model.trim(),
      apiKey: next.apiKey.trim()
    };
    // 关掉时省略属性，后台按未开启处理。
    if (next.classify) trimmed.classify = true;
    try {
      await saveModel(trimmed);
      if (!mounted.current) return;
      setModel(trimmed);
      setNotice('model', trimmed.endpoint || trimmed.model || trimmed.apiKey ? '已保存模型配置' : '已删除模型配置');
    } catch (error) {
      if (mounted.current) setNotice('model', error instanceof Error ? error.message : '保存模型配置失败');
    }
  }

  return (
    <main className="page">
      <h1>Siftmark 设置</h1>
      <p className="lead">默认搜索书签和已打开的标签页。收藏和目录仍由浏览器管理。</p>

      <section>
        <h2>浏览历史</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={historyEnabled}
            onChange={(event) => void toggleHistory(event.target.checked)}
          />
          也搜浏览历史
        </label>
        <p className="hint">读取本机访问时间、标题、网址和来路。收回后，仅来自历史的命中和线索立即消失。</p>
        {status('history')}
      </section>

      <section>
        <h2>本机简述</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={summaryEnabled}
            onChange={(event) => void saveSummarySettings(event.target.checked)}
          />
          为看满 10 秒的普通页面保留短简介
        </label>
        <label className="field">
          <span>排除的网站（每行一个域名）</span>
          <textarea value={excluded} onChange={(event) => setExcluded(event.target.value)} />
        </label>
        <div className="actions">
          <button type="button" onClick={() => void saveSummarySettings(summaryEnabled)}>
            保存排除网站
          </button>
          <button type="button" onClick={() => void clearAll()}>
            清除全部简述
          </button>
        </div>
        {status('summary')}
        <p className="hint">开启需要浏览历史和网站访问权限。仅在前台停留满 10 秒后保存主标题和短简介，最长 30 天。关闭或撤权会清除已保存的简述。</p>
      </section>

      <section>
        <h2>模型补搜与收藏推荐</h2>
        <label className="field">
          <span>接口地址</span>
          <input
            type="text"
            value={model.endpoint}
            onChange={(event) => setModel({ ...model, endpoint: event.target.value })}
          />
        </label>
        <label className="field">
          <span>模型名称</span>
          <input
            type="text"
            value={model.model}
            onChange={(event) => setModel({ ...model, model: event.target.value })}
          />
        </label>
        <label className="field">
          <span>密钥</span>
          <input
            type="password"
            value={model.apiKey}
            onChange={(event) => setModel({ ...model, apiKey: event.target.value })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={model.classify === true}
            onChange={(event) => setModel({ ...model, classify: event.target.checked })}
          />
          收藏时让 AI 推荐目录
        </label>
        <p className="hint">
          开启后，从插件收藏或点「已收藏」，会向模型发送标题、域名和候选目录路径。标题不清时可附网页简介。追问会带上最近六轮对话。手写用途留在本机，点「移到」才移动书签。
        </p>
        <div className="actions">
          <button type="button" className="primary" onClick={() => void saveModelSettings(model)}>
            保存配置
          </button>
          <button
            type="button"
            onClick={() => void saveModelSettings({ endpoint: '', model: '', apiKey: '' })}
          >
            删除配置
          </button>
        </div>
        {status('model')}
        <p className="hint">
          使用兼容 OpenAI 的地址，完整路径以 /chat/completions 结尾。仅主动确认补搜时发送当次搜索词。密钥仅存本机，未额外加密。
        </p>
      </section>

      <section>
        <h2>快捷键</h2>
        <div className="actions">
          <button type="button" onClick={() => void openShortcuts()}>
            打开浏览器快捷键设置
          </button>
        </div>
        <p className="hint">把唤起搜索的按键设为 Ctrl+Shift+K。已有的绑定不会被改动。</p>
      </section>

    </main>
  );
}
