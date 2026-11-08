import { useEffect, useState } from 'react';
import { ListFilter } from 'lucide-react';
import {
  DEFAULT_RERANK_SETTINGS,
  type ChromeRerankSettingsRepository,
  type RerankSettings
} from '../../search/reranking/settings';

export function RerankSettingsSection({ repository }: { repository: ChromeRerankSettingsRepository }) {
  const [draft, setDraft] = useState<RerankSettings>({ ...DEFAULT_RERANK_SETTINGS });
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void repository.get().then(settings => {
      if (active) setDraft(settings);
    }).catch(() => {
      if (active) setMessage('无法读取重排配置，请重新打开设置页');
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [repository]);
  const update = (patch: Partial<RerankSettings>) => {
    setDraft(current => ({ ...current, ...patch }));
    setMessage('');
  };
  const save = async () => {
    setBusy(true);
    setMessage('');
    try {
      setDraft(await repository.save(draft));
      setMessage('重排设置已保存。搜索失败时会自动使用原排序。');
    } catch {
      setMessage('未保存，请检查完整端点、模型名称、内容授权及数值范围。');
    } finally {
      setBusy(false);
    }
  };
  const canEnable = Boolean(draft.endpoint.trim() && draft.model.trim() && draft.allowCandidateContent);
  return <section className="webdav-sync-section rerank-settings-section" aria-labelledby="rerank-settings-heading">
    <h2 id="rerank-settings-heading"><ListFilter size={20} />搜索重排模型</h2>
    <p>对召回的少量候选重新排序。支持 Cohere v2 Rerank 协议的完整端点，也可配置兼容的本地服务。</p>
    <fieldset disabled={busy}>
      <legend>模型与发送范围</legend>
      <label>重排端点
        <input type="url" value={draft.endpoint} placeholder="https://api.cohere.com/v2/rerank"
          onChange={event => update({ endpoint: event.target.value })} />
      </label>
      <label>重排模型
        <input value={draft.model} placeholder="填写端点实际支持的模型"
          onChange={event => update({ model: event.target.value })} />
      </label>
      <label>重排 API Key
        <input type="password" autoComplete="off" value={draft.apiKey}
          onChange={event => update({ apiKey: event.target.value })} />
      </label>
      <p>密钥留空可连接无需鉴权的本地服务。保存设置不会调用模型；实际搜索可能产生端点费用。</p>
      <label>候选数量上限
        <input type="number" min={2} max={40} value={draft.candidateLimit}
          onChange={event => update({ candidateLimit: Number(event.target.value) })} />
      </label>
      <label>超时（毫秒）
        <input type="number" min={500} max={8000} step={100} value={draft.timeoutMs}
          onChange={event => update({ timeoutMs: Number(event.target.value) })} />
      </label>
      <label className="inline-control">
        <input type="checkbox" checked={draft.allowCandidateContent}
          onChange={event => update({
            allowCandidateContent: event.target.checked,
            ...(!event.target.checked ? { enabled: false } : {})
          })} />
        允许将查询和候选标题、标签、摘要发送到此端点
      </label>
      <p>网址、目录和私人笔记不会作为候选内容发送。空查询或候选不足两项时不调用模型。</p>
      <label className="inline-control">
        <input type="checkbox" checked={draft.enabled} disabled={!canEnable}
          onChange={event => update({ enabled: event.target.checked })} />
        启用搜索重排
      </label>
      <label className="inline-control">
        <input type="checkbox" checked={draft.externalQueries}
          onChange={event => update({ externalQueries: event.target.checked })} />
        对 MCP 查询启用重排
      </label>
      <p>MCP 查询仍受客户端目录授权限制。关闭此选项时，只有管理页搜索会使用重排模型。</p>
    </fieldset>
    <button type="button" disabled={busy} onClick={() => void save()}>保存重排设置</button>
    <output role="status">{message}</output>
  </section>;
}
