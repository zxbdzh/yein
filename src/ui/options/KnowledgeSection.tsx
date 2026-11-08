import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { DEFAULT_KNOWLEDGE_SETTINGS, type KnowledgeSettings } from '../../knowledge/settings';
import type { KnowledgeBackup, KnowledgeStatus } from '../../knowledge/service';
import type { KnowledgeManagementResponse } from '../../knowledge/management';

const MIB = 1024 * 1024;
const JOB_STATES: Record<string, string> = {
  queued: '等待中', running: '执行中', paused: '已暂停', succeeded: '已完成',
  failed: '失败', unknown: '状态待确认', cancelled: '已取消'
};
type Removal = { action: 'remove' | 'clear-index' | 'clear'; bookmarkId?: string; label: string };
type SuccessResponse = Extract<KnowledgeManagementResponse, { ok: true }>;
type Command = Record<string, unknown>;

async function request(input: Record<string, unknown>): Promise<KnowledgeManagementResponse> {
  return browser.runtime.sendMessage({ type: 'knowledge-management', input });
}

function downloadBackup(backup: KnowledgeBackup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `siftmark-knowledge-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}

export function KnowledgeSection() {
  const [status, setStatus] = useState<KnowledgeStatus | null>(null);
  const [settings, setSettings] = useState<KnowledgeSettings>({ ...DEFAULT_KNOWLEDGE_SETTINGS, folderIds: [] });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const generation = useRef(0);
  const refreshing = useRef(false);

  const refresh = useCallback(async (initial = false) => {
    if (!initial && (busyRef.current || refreshing.current)) return;
    refreshing.current = true;
    const current = ++generation.current;
    try {
      const response = await request({ action: 'status' });
      if (!mounted.current || current !== generation.current) return;
      if (!response.ok) { setError(response.error); return; }
      setStatus(response.status);
      // 轮询只更新已保存状态，避免覆盖用户尚未保存的范围和正文授权。
      if (initial) setSettings(response.status.settings);
    } catch {
      if (mounted.current && current === generation.current) setError('知识库操作失败，请稍后重试');
    } finally {
      refreshing.current = false;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh(true);
    return () => { mounted.current = false; generation.current += 1; };
  }, [refresh]);

  const shouldPoll = !!status && (status.settings.enabled || status.jobs.some(job => ['queued', 'running'].includes(job.state)));
  useEffect(() => {
    if (!shouldPoll) return;
    const interval = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(interval);
  }, [shouldPoll, refresh]);

  async function perform(
    input: Command | (() => Promise<Command | null>),
    message: string | ((response: SuccessResponse) => string),
    onSuccess?: (response: SuccessResponse) => void
  ) {
    if (busyRef.current) return;
    busyRef.current = true;
    // 写操作使之前发出的状态请求失效，禁止慢响应把清理或停用结果反跳回去。
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const command = typeof input === 'function' ? await input() : input;
      if (!command || !mounted.current || current !== generation.current) return;
      const response = await request(command);
      if (!mounted.current || current !== generation.current) return;
      if (!response.ok) { setError(response.error); return; }
      setStatus(response.status);
      if (command.action === 'configure') setSettings(response.status.settings);
      onSuccess?.(response);
      setNotice(typeof message === 'function' ? message(response) : message);
    } catch {
      if (mounted.current && current === generation.current) setError('知识库操作失败，请稍后重试');
    } finally {
      busyRef.current = false;
      if (mounted.current && current === generation.current) setBusy(false);
    }
  }

  function changeSettings(patch: Partial<KnowledgeSettings>) {
    setSettings(previous => ({ ...previous, ...patch }));
    setNotice('');
  }

  function importBackup(file: File | undefined) {
    if (!file || busyRef.current) return;
    if (file.size > 16 * MIB) {
      setNotice('');
      setError('备份文件不能超过 16 MiB');
      return;
    }
    void perform(async () => {
      const text = await file.text();
      try {
        // 客户端仅限制大小和 JSON 语法，校验和及授权 URL 由可信服务复核。
        return { action: 'restore', backup: JSON.parse(text) as unknown };
      } catch {
        if (mounted.current) setError('备份文件不是有效的 JSON');
        return null;
      }
    }, response => `备份恢复完成：已恢复 ${response.restored ?? 0}，跳过 ${response.skipped ?? 0}`);
  }

  const capacity = settings.maxBytes / MIB;
  const invalidSettings = !Number.isInteger(capacity) || capacity < 1 || capacity > 512 ||
    settings.profileId.length > 256 || (settings.enabled && settings.folderIds.length === 0);
  const dirty = status !== null && JSON.stringify(settings) !== JSON.stringify(status.settings);
  const canCapture = !!status?.settings.enabled && !busy && !dirty;

  return (
    <section className="knowledge-section" aria-label="正文知识库">
      <div className="section-heading">
        <h2><BookOpen size={19} /> 正文知识库</h2>
        <p>仅在授权目录内保存正文；书签保持独立。</p>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <fieldset className="form-fieldset" disabled={!status || busy}>
        <legend>知识库设置</legend>
        <label><input type="checkbox" checked={settings.enabled} onChange={event => changeSettings({ enabled: event.target.checked })} />开启正文知识库</label>
        <label><input type="checkbox" checked={settings.autoCapture} onChange={event => changeSettings({ autoCapture: event.target.checked })} />自动采集新收藏正文</label>
        <label><input type="checkbox" checked={settings.allowModelContent} onChange={event => changeSettings({ allowModelContent: event.target.checked })} />允许将正文片段发送到嵌入模型</label>
        <label><input type="checkbox" checked={settings.allowRerankContent} onChange={event => changeSettings({ allowRerankContent: event.target.checked })} />允许将正文片段发送到重排模型</label>
        <p>正文重排授权独立于元数据重排授权，默认均不发送正文。</p>
        <label className="knowledge-setting-value">容量上限（MiB）<input type="number" min="1" max="512" step="1" value={capacity || ''} onChange={event => changeSettings({ maxBytes: Number(event.target.value) * MIB })} /></label>
        <label className="knowledge-setting-value">嵌入模型档案 ID<input maxLength={256} value={settings.profileId} onChange={event => changeSettings({ profileId: event.target.value })} /></label>
        <p>留空使用现有 embedding 分配；仅填写档案 ID。</p>
      </fieldset>
      <fieldset className="form-fieldset knowledge-folders" disabled={!status || busy}>
        <legend>知识库范围</legend>
        {status?.folders.map(folder => (
          <label key={folder.id}>
            <input type="checkbox" checked={settings.folderIds.includes(folder.id)} onChange={event => changeSettings({
              folderIds: event.target.checked ? [...settings.folderIds, folder.id] : settings.folderIds.filter(id => id !== folder.id)
            })} />
            {folder.path}
          </label>
        ))}
        {status?.folders.length === 0 && <p>暂无可授权目录。</p>}
      </fieldset>
      {settings.enabled && settings.folderIds.length === 0 && <p>开启前请至少选择一个目录。</p>}
      <div className="knowledge-actions">
        <button type="button" disabled={!status || busy || invalidSettings || !dirty} onClick={() => void perform({ action: 'configure', settings }, '知识库设置已保存')}>保存知识库设置</button>
      </div>
      {dirty && <p>修改后请保存设置，再执行采集或索引。</p>}
      <p>实际占用：{((status?.bytes ?? 0) / MIB).toFixed(2)} MiB</p>
      <p>这里统计正文 UTF-8 文本容量；片段、向量和数据库日志会另外占用磁盘。</p>
      {status?.embedding ? (
        <dl className="knowledge-embedding">
          <dt>已分配档案</dt><dd>{status.embedding.profileId}</dd>
          <dt>模型</dt><dd>{status.embedding.model}</dd>
          <dt>端点</dt><dd>{status.embedding.endpoint}</dd>
          <dt>向量空间</dt><dd>{status.embedding.spaceKey}</dd>
        </dl>
      ) : <p>尚未分配嵌入模型；保存正文后仍可使用关键词检索。</p>}
      <div className="knowledge-actions">
        <button type="button" disabled={!canCapture} onClick={() => void perform({ action: 'capture-scope' }, '已将所选目录正文加入采集队列')}>采集所选目录正文</button>
        <button type="button" disabled={!canCapture || !status?.settings.allowModelContent} onClick={() => void perform({ action: 'index' }, '已加入向量索引队列')}>重建向量索引</button>
      </div>
      <p>每次目录采集至多 200 个收藏，超出会明确报错；重建索引需要嵌入模型正文授权。</p>
      <div className="knowledge-table-scroll" role="region" aria-label="正文列表，可横向滚动" tabIndex={0}>
        <table aria-label="已保存正文">
          <thead><tr><th scope="col">正文快照</th><th scope="col">采集时间</th><th scope="col">片段与向量</th><th scope="col">索引状态</th><th scope="col">操作</th></tr></thead>
          <tbody>
            {status?.documents.map(document => (
              <tr key={document.bookmarkId}>
                <td><strong>{document.title}</strong><span className="knowledge-url">{document.url}</span>{document.truncated && <span className="knowledge-badge">已截断</span>}</td>
                <td>{new Date(document.capturedAt).toLocaleString('zh-CN')}</td>
                <td>{document.chunks} 片段 / {document.vectors} 向量</td>
                <td>{({ keyword: '仅关键词', indexed: '已索引', stale: '索引待更新' })[document.indexState]}</td>
                <td>
                  <div className="knowledge-row-actions">
                    <button type="button" disabled={!canCapture} aria-label={`刷新正文 ${document.title}`} onClick={() => void perform({ action: 'capture', bookmarkIds: [document.bookmarkId] }, '已加入正文刷新队列')}>刷新正文</button>
                    <button type="button" disabled={busy} aria-label={`删除正文 ${document.title}`} onClick={() => setRemoval({ action: 'remove', bookmarkId: document.bookmarkId, label: `删除正文 ${document.title}` })}>删除正文</button>
                  </div>
                </td>
              </tr>
            ))}
            {status?.documents.length === 0 && <tr><td colSpan={5}>暂无正文，请先选择目录并保存设置。</td></tr>}
          </tbody>
        </table>
      </div>
      <h3>任务队列</h3>
      {status?.jobs.length === 0 && <p>暂无任务。</p>}
      <ul className="knowledge-jobs">
        {status?.jobs.map(job => (
          <li key={job.id}>
            <div>
              <strong>{job.type === 'knowledge-capture' ? '正文采集' : job.type === 'knowledge-embed' ? '向量索引' : '知识库任务'}</strong>
              <span className="knowledge-badge">{JOB_STATES[job.state] ?? job.state}</span>
              <p>已完成 {job.completed}，失败 {job.failed}</p>
              {job.errorCode && <p>失败代码：{job.errorCode}</p>}
            </div>
            {['queued', 'running'].includes(job.state) && (
              <button type="button" disabled={busy} aria-label={`暂停任务 ${job.id}`} onClick={() => void perform({ action: 'pause', taskId: job.id }, '任务已暂停')}>暂停任务</button>
            )}
            {job.state === 'paused' && (
              <button type="button" disabled={busy} aria-label={`恢复任务 ${job.id}`} onClick={() => void perform({ action: 'resume', taskId: job.id }, '任务已恢复')}>恢复任务</button>
            )}
            {['queued', 'running', 'paused', 'unknown'].includes(job.state) && (
              <button type="button" disabled={busy} aria-label={`取消任务 ${job.id}`} onClick={() => void perform({ action: 'cancel', taskId: job.id }, '已请求取消任务')}>取消任务</button>
            )}
          </li>
        ))}
      </ul>
      <p>正文备份不含向量和密钥。恢复仅匹配现有授权 URL，不创建书签。</p>
      <div className="knowledge-actions knowledge-backup">
        <button type="button" disabled={!status || busy} onClick={() => void perform({ action: 'export' }, '正文备份已导出', response => {
          if (!response.backup) throw new Error('missing_backup');
          downloadBackup(response.backup);
        })}>导出正文备份</button>
        <label>导入正文备份<input type="file" accept="application/json,.json" disabled={!status || busy} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          importBackup(file);
        }} /></label>
      </div>
      <p>仅接受不超过 16 MiB 的 JSON 正文备份。</p>
      <div className="knowledge-actions">
        <button type="button" disabled={!status || busy} onClick={() => setRemoval({ action: 'clear-index', label: '清除向量索引' })}>清除向量索引（保留正文和书签）</button>
        <button type="button" disabled={!status || busy} onClick={() => setRemoval({ action: 'clear', label: '清空正文知识库' })}>清空正文知识库（保留书签）</button>
      </div>
      {removal && (
        <div className="knowledge-confirm" role="dialog" aria-label={removal.label} onKeyDown={event => { if (event.key === 'Escape') setRemoval(null); }}>
          <h3>{removal.label}</h3>
          <p>{removal.action === 'clear-index' ? '仅清除向量索引，保留正文，不会删除任何书签。' : '仅删除对应知识库正文及其索引，不会删除任何书签。'}</p>
          <div className="knowledge-actions">
            <button type="button" autoFocus onClick={() => setRemoval(null)}>取消</button>
            <button type="button" onClick={() => {
              const { label, ...input } = removal;
              setRemoval(null);
              void perform(input, `${label}已完成`);
            }}>确认操作</button>
          </div>
        </div>
      )}
    </section>
  );
}
