import { useEffect, useState } from 'react';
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
  function setNotice(area: string, message: string) {
    showNotice({ area, message });
  }
  function status(area: string) {
    return notice?.area === area && <p className="note" role="status">{notice.message}</p>;
  }

  useEffect(() => {
    let alive = true;
    void getSettings()
      .then((settings) => {
        if (!alive) return;
        setHistoryEnabled(settings.historyEnabled);
        setSummaryEnabled(settings.summary.enabled);
        setExcluded(settings.summary.excludedDomains.join('\n'));
        setModel(settings.model);
      })
      .catch(() => setNotice('history', '读取设置失败'));
    return () => {
      alive = false;
    };
  }, []);

  async function toggleHistory(enabled: boolean) {
    try {
      const granted = await setHistory(enabled);
      setHistoryEnabled(granted);
      if (!granted) setSummaryEnabled(false);
      setNotice('history',
        granted === enabled
          ? enabled
            ? '已授权读取浏览历史'
            : '已收回浏览历史授权'
          : granted ? '未能收回授权，仍会搜索浏览历史' : '未获得授权，仍只搜书签和已开标签'
      );
    } catch {
      setNotice('history', '无法更改历史授权');
    }
  }

  async function saveSummarySettings(enabled: boolean) {
    const next: SummarySettings = { enabled, excludedDomains: parseDomains(excluded) };
    try {
      // 开启时会在这次点击里申请权限，等待其他操作会失去用户手势。
      await saveSummary(next);
      setSummaryEnabled(enabled);
      if (enabled) setHistoryEnabled(true);
      setNotice('summary', enabled === summaryEnabled ? '已保存排除网站' : enabled ? '已开启本机简述' : '已关闭并清除本机简述');
    } catch (error) {
      setNotice('summary', error instanceof Error ? error.message : '保存简述设置失败');
    }
  }

  async function clearAll() {
    if (!window.confirm('清除全部本机简述？清除后无法恢复。')) return;
    try {
      await clearSummaries();
      setNotice('summary', '已清除全部本机简述');
    } catch {
      setNotice('summary', '清除简述失败');
    }
  }

  async function saveModelSettings(next: ModelSettings) {
    const trimmed: ModelSettings = {
      endpoint: next.endpoint.trim(),
      model: next.model.trim(),
      apiKey: next.apiKey.trim()
    };
    try {
      await saveModel(trimmed);
      setModel(trimmed);
      setNotice('model', trimmed.endpoint || trimmed.model || trimmed.apiKey ? '已保存模型配置' : '已删除模型配置');
    } catch (error) {
      setNotice('model', error instanceof Error ? error.message : '保存模型配置失败');
    }
  }

  return (
    <main className="page">
      <h1>Siftmark 2.0 设置</h1>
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
        <h2>模型补搜</h2>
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
