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
  const [notice, setNotice] = useState('');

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
      .catch(() => setNotice('读取设置失败'));
    return () => {
      alive = false;
    };
  }, []);

  async function toggleHistory(enabled: boolean) {
    try {
      const granted = await setHistory(enabled);
      setHistoryEnabled(granted);
      setNotice(
        granted === enabled
          ? enabled
            ? '已授权读取浏览历史'
            : '已收回浏览历史授权'
          : '未获得授权，仍只搜书签和已开标签'
      );
    } catch {
      setNotice('无法更改历史授权');
    }
  }

  async function saveSummarySettings(enabled: boolean) {
    const next: SummarySettings = { enabled, excludedDomains: parseDomains(excluded) };
    try {
      // 开启时会在这次点击里申请权限，等待其他操作会失去用户手势。
      await saveSummary(next);
      setSummaryEnabled(enabled);
      setNotice(enabled ? '已开启本机简述' : '已保存简述设置');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '保存简述设置失败');
    }
  }

  async function clearAll() {
    if (!window.confirm('清除全部本机简述？清除后无法恢复。')) return;
    try {
      await clearSummaries();
      setNotice('已清除全部本机简述');
    } catch {
      setNotice('清除简述失败');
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
      setNotice(trimmed.endpoint || trimmed.model || trimmed.apiKey ? '已保存模型配置' : '已删除模型配置');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '保存模型配置失败');
    }
  }

  return (
    <main className="page">
      <h1>Siftmark 2.0 设置</h1>
      <p className="lead">只影响「凭用途找回网页」。浏览器继续负责收藏和目录。</p>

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
        <p className="hint">只保留短文字，最长 30 天；不保存正文、输入内容或截图，也不外发。</p>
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
        <p className="hint">
          只有点击弹窗里的「用模型补搜」时，才会把当次搜索词发给这个地址。三项留空保存即删除配置。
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

      {notice && (
        <p className="note" role="status" aria-live="polite">
          {notice}
        </p>
      )}
    </main>
  );
}
