import { useEffect, useState } from 'react';
import { Cable, RefreshCw } from 'lucide-react';
import type { ExternalCredentials } from '../../external/contracts';
import type { ExternalManagementResponse } from '../../external/management-service';
import { ExternalPlansSection } from './ExternalPlansSection';

async function request(input: Record<string, unknown>): Promise<ExternalManagementResponse> {
  return browser.runtime.sendMessage({ type: 'external-access', input });
}

const writeToolLabels: Record<string, string> = {
  siftmark_save_bookmark: '保存收藏',
  siftmark_create_folder: '新建目录',
  siftmark_move_bookmark: '移动收藏',
  siftmark_rename_bookmark: '重命名收藏',
  siftmark_set_tags: '修改标签',
  siftmark_undo_operation: '撤销操作'
};

const writeStateLabels = {
  pending: '处理中',
  succeeded: '成功',
  failed: '失败',
  outcome_unknown: '结果未知'
};

export function ExternalAccessSection() {
  const [view, setView] = useState<Extract<ExternalManagementResponse, { ok: true }>>();
  const [profileName, setProfileName] = useState('当前浏览器');
  const [name, setName] = useState('');
  const [serverPath, setServerPath] = useState('');
  const [folderIds, setFolderIds] = useState<string[]>([]);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [allowWrites, setAllowWrites] = useState(false);
  const [allowBatchWrites, setAllowBatchWrites] = useState(false);
  const [credentials, setCredentials] = useState<ExternalCredentials>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void request({ action: 'status' }).then(response => {
      if (!alive) return;
      if (!response.ok) { setError(response.error); return; }
      setView(response);
      setProfileName(response.status.profileName);
    }).catch(() => { if (alive) setError('无法读取连接状态，请重新打开设置页'); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, []);

  const enabled = view?.status.enabled ?? false;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const timer = window.setInterval(() => {
      // Native Messaging 的断开与握手异步到达，只读取状态，避免状态检查触发重连。
      void request({ action: 'status' }).then(response => {
        if (alive && response.ok) setView(response);
      }).catch(() => undefined);
    }, 1500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [enabled]);

  const act = async (input: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    const previousView = view;
    const configuring = input.action === 'configure' && typeof input.enabled === 'boolean';
    if (configuring && view) {
      // 立即反馈开关动作；后台保存失败时恢复，避免受控控件在等待期间反跳。
      setView({ ...view, status: { ...view.status, enabled: input.enabled as boolean } });
    }
    try {
      const response = await request(input);
      if (!response.ok) {
        if (configuring) setView(previousView);
        setError(response.error);
        return;
      }
      setView(response);
      setCredentials(current => response.credentials ?? (
        response.status.enabled && response.status.clients.some(client => client.id === current?.clientId)
          ? current : undefined
      ));
    } catch {
      if (configuring) setView(previousView);
      setError('连接操作未完成，请检查扩展和本机组件后重试');
    } finally {
      setBusy(false);
    }
  };

  const config = credentials ? JSON.stringify({
    mcpServers: {
      siftmark: {
        command: 'node',
        args: [serverPath.trim()],
        env: {
          SIFTMARK_INSTANCE_ID: credentials.instanceId,
          SIFTMARK_CLIENT_ID: credentials.clientId,
          SIFTMARK_TOKEN: credentials.token
        }
      }
    }
  }, null, 2) : '';

  return <section className="webdav-sync-section external-access-section" aria-labelledby="external-access-heading">
    <h2 id="external-access-heading"><Cable size={20} />外部 AI 连接</h2>
    <p>通过 MCP 让 AI 搜索收藏、读取详情和浏览授权目录。浏览器需要保持运行；当前提供标题、标签和摘要检索。</p>
    <label className="inline-control">
      <input
        type="checkbox"
        checked={view?.status.enabled ?? false}
        disabled={busy || !view}
        onChange={event => void act({ action: 'configure', enabled: event.target.checked, profileName })}
      />
      开启外部 AI 连接
    </label>
    <div className="form-fieldset">
      <label>浏览器名称
        <input value={profileName} maxLength={80} onChange={event => setProfileName(event.target.value)} />
      </label>
      <button type="button" disabled={busy || !view || !profileName.trim()} onClick={() => void act({
        action: 'configure', enabled: view?.status.enabled ?? false, profileName
      })}>保存浏览器名称</button>
    </div>
    <div className="form-actions">
      <a href={browser.runtime.getURL('/siftmark-windows-mcp.zip')} download>下载 Windows MCP 组件</a>
      <button type="button" disabled={busy} onClick={() => void act({ action: 'retry' })}>
        <RefreshCw size={16} />检查连接
      </button>
    </div>
    <output role="status">{error || (busy ? '正在处理…' : view?.connection.message ?? '正在读取连接状态')}</output>

    <details>
      <summary>首次安装本机组件</summary>
      <p>下载与扩展版本匹配的 Windows MCP 组件包，解压后在该目录运行安装脚本。无需管理员权限；安装只影响当前用户。</p>
      <code className="update-install-command">powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -ExtensionId {browser.runtime.id}</code>
      <p>安装程序会显示 MCP 服务文件路径。将它填入下方，再创建客户端配对配置；开发版的构建方式见项目 MCP 使用说明。</p>
    </details>

    <fieldset disabled={busy || !view?.status.enabled} className="external-pairing">
      <legend>配对新客户端</legend>
      <div className="form-fieldset">
        <label>客户端名称
          <input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder="例如：桌面助手" />
        </label>
        <label>MCP 服务文件
          <input
            value={serverPath} disabled={Boolean(credentials)}
            onChange={event => setServerPath(event.target.value)}
            placeholder="粘贴安装程序显示的 server.cjs 完整路径"
          />
        </label>
      </div>
      <fieldset className="external-folder-options">
        <legend>允许访问的目录</legend>
        {view?.folders.map(folder => <label className="inline-control" key={folder.id}>
          <input type="checkbox" checked={folderIds.includes(folder.id)} onChange={event => setFolderIds(current =>
            event.target.checked ? [...current, folder.id] : current.filter(id => id !== folder.id)
          )} />
          {folder.path}
        </label>)}
        {view?.folders.length === 0 ? <p>暂无可授权的目录，请先创建收藏夹。</p> : null}
      </fieldset>
      <label className="inline-control">
        <input type="checkbox" checked={includeNotes} onChange={event => setIncludeNotes(event.target.checked)} />
        允许读取私人笔记
      </label>
      <label className="inline-control">
        <input type="checkbox" checked={allowWrites} aria-describedby="external-write-help"
          onChange={event => {
            setAllowWrites(event.target.checked);
            if (!event.target.checked) setAllowBatchWrites(false);
          }} />
        允许单条收藏写入
      </label>
      <p id="external-write-help">仅允许在授权范围内保存、建目录、移动、改名、修改标签及撤销。</p>
      <label className="inline-control">
        <input type="checkbox" checked={allowBatchWrites} disabled={!allowWrites}
          aria-describedby="external-batch-help"
          onChange={event => setAllowBatchWrites(event.target.checked)} />
        允许批量执行（需设置页审核）
      </label>
      <p id="external-batch-help">需先允许单条写入；批量方案必须在本设置页核对具体改动后批准。</p>
      <p>勾选目录也会授权其子目录。AI 客户端取得的内容可能由该客户端继续处理，请按需要选择范围。</p>
      <button
        type="button"
        disabled={!name.trim() || folderIds.length === 0 || !/^[a-z]:[\\/].+\.cjs$/i.test(serverPath.trim())}
        onClick={() => void act({ action: 'pair', name, folderIds, includeNotes, allowWrites, allowBatchWrites })}
      >创建配对配置</button>
    </fieldset>

    {credentials ? <div className="external-client-config">
      <p>此配置包含访问凭据，仅本次展示。复制到 AI 客户端的 MCP 配置中；如遗失，可撤销后重新配对。</p>
      <label>MCP 客户端配置<textarea readOnly rows={16} value={config} spellCheck={false} /></label>
      <button type="button" onClick={() => setCredentials(undefined)}>隐藏配对配置</button>
    </div> : null}

    <h3>已授权客户端</h3>
    {view?.status.clients.length ? <ul className="external-client-list">
      {view.status.clients.map(client => <li key={client.id}>
        <span>{client.name} · {client.allowWrites ? '可写' : '只读'} · {client.folderIds.length} 个授权目录{client.includeNotes ? ' · 含私人笔记' : ''}</span>
        <button type="button" disabled={busy}
          aria-label={client.allowWrites ? `关闭 ${client.name} 的写入权限` : `允许 ${client.name} 写入`}
          onClick={() => void act({
            action: 'set-write-access', clientId: client.id, allowWrites: !client.allowWrites
          })}>{client.allowWrites ? '关闭写入' : '允许写入'}</button>
        <button type="button" disabled={busy || (!client.allowWrites && !client.allowBatchWrites)}
          aria-label={client.allowBatchWrites ? `关闭 ${client.name} 的批量权限` : `允许 ${client.name} 批量执行`}
          onClick={() => void act({
            action: 'set-batch-access', clientId: client.id, allowBatchWrites: !client.allowBatchWrites
          })}>{client.allowBatchWrites ? '关闭批量权限' : '允许批量执行'}</button>
        <button type="button" disabled={busy} aria-label={`撤销 ${client.name} 的授权`}
          onClick={() => void act({ action: 'revoke', clientId: client.id })}>撤销授权</button>
      </li>)}
    </ul> : <p>尚未配对客户端。</p>}
    {view && <ExternalPlansSection plans={view.plans} disabled={busy} onChange={setView} />}
    {view && <section aria-labelledby="external-write-audit-heading">
      <h3 id="external-write-audit-heading">最近外部写入请求</h3>
      {view.audit.length === 0 && <p>暂无外部写入记录</p>}
      {view.audit.length > 0 && <ul className="external-client-list">
        {view.audit.map(request => <li key={request.id}>
          <div>
            <span>{request.clientName} · {writeToolLabels[request.tool] ?? '外部写入请求'} · {writeStateLabels[request.state]}</span>
            {' · '}<time dateTime={new Date(request.createdAt).toISOString()}>
              {new Date(request.createdAt).toLocaleString('zh-CN')}
            </time>
            {request.operationId && <details>
              <summary>操作 ID</summary>
              <code>{request.operationId}</code>
            </details>}
          </div>
        </li>)}
      </ul>}
    </section>}
  </section>;
}
