import type { ExternalManagementResponse, ExternalPlanReview } from '../../external/management-service';

interface ExternalPlansSectionProps {
  plans: ExternalPlanReview[];
  onChange: (response: Extract<ExternalManagementResponse, { ok: true }>) => void;
  disabled?: boolean;
}

const stateLabels: Record<string, string> = {
  pending: '待审核', approved: '已批准', queued: '等待执行', running: '执行中',
  completed: '已完成', partial: '部分完成', cancelled: '已取消', interrupted: '执行中断',
  undo_queued: '等待撤销', undo_running: '撤销中', undone: '已撤销', undo_partial: '部分撤销',
  not_started: '尚未开始', succeeded: '成功', conflict: '冲突', failed: '失败', outcome_unknown: '结果未知'
};

const toolLabels: Record<string, string> = {
  siftmark_save_bookmark: '保存收藏', siftmark_create_folder: '创建目录', siftmark_move_bookmark: '移动收藏',
  siftmark_rename_bookmark: '重命名收藏', siftmark_set_tags: '修改标签'
};

export function ExternalPlansSection({ plans, onChange, disabled = false }: ExternalPlansSectionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const act = async (
    plan: ExternalPlanReview, action: 'approve-plan' | 'reject-plan' | 'cancel-plan' | 'undo-plan'
  ) => {
    if (pending.current || disabled) return;
    if (action === 'approve-plan' && plan.expiresAt <= Date.now()) {
      setError('方案已过期，请由客户端重新提交');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    // 捕获用户看到的版本；批准期间即使列表刷新，也不能替换成未审核的新版本再执行。
    const identity = action === 'cancel-plan' || action === 'undo-plan'
      ? { planId: plan.id } : { planId: plan.id, version: plan.version, contentHash: plan.contentHash };
    const send = (nextAction: string): Promise<ExternalManagementResponse> =>
      browser.runtime.sendMessage({ type: 'external-access', input: { action: nextAction, ...identity } });
    try {
      const result = await send(action);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onChange(result);
      if (action === 'approve-plan') {
        const executed = await send('execute-plan');
        if (!executed.ok) setError(executed.error);
        else onChange(executed);
      }
    } catch {
      setError('方案操作未完成，请刷新后核对状态再重试');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <section aria-labelledby="external-plans-title">
    <h3 id="external-plans-title">批量方案审核</h3>
    <p>核对每项改动的原始快照与目标内容；批准仅适用于当前展示的版本。</p>
    {error && <p role="alert">{error}</p>}
    {plans.length === 0 ? <p>暂无批量方案</p> : <ul>
      {plans.map(plan => <li key={plan.id}>
        <article aria-label={plan.title}>
          <h4>{plan.title}</h4>
          <p>客户端：{plan.clientName}</p>
          <p>版本：{plan.version}</p>
          <p>截止时间：<time dateTime={new Date(plan.expiresAt).toISOString()}>
            {new Date(plan.expiresAt).toLocaleString('zh-CN')}
          </time></p>
          <p>{stateLabels[plan.state] ?? plan.state}</p>
          {['pending', 'approved'].includes(plan.state) && plan.expiresAt <= Date.now()
            && <p>方案已过期，请由客户端重新提交</p>}
          <details>
            <summary>查看全部 {plan.items.length} 项改动</summary>
            <ol>
              {plan.items.map(item => {
                const input = item.action.input;
                const expected = {
                  ...('expected' in input ? input.expected : {}),
                  ...('expectedTags' in input ? { tags: input.expectedTags } : {})
                };
                const target = Object.fromEntries(Object.entries(input)
                  .filter(([key]) => ['id', 'parentId', 'index', 'title', 'url', 'tags'].includes(key)));
                const reference = 'parentId' in input && input.parentId.startsWith('$')
                  ? input.parentId.slice(1) : undefined;
                return <li key={item.id} aria-label={item.label}>
                  <strong>{item.label}</strong>
                  <p>{toolLabels[item.action.tool] ?? item.action.tool}</p>
                  <p>{stateLabels[item.state] ?? item.state}</p>
                  {item.action.reason && <p>原因：{item.action.reason}</p>}
                  <p>修改前快照</p>
                  <pre aria-label="修改前快照">{Object.keys(expected).length
                    ? JSON.stringify(expected, null, 2) : '新建项目，无现有快照'}</pre>
                  <p>目标修改</p>
                  <pre aria-label="目标修改">{JSON.stringify(target, null, 2)}</pre>
                  {reference && <p>parentId「${reference}」引用本方案创建的目录「{reference}」，成功创建后才会执行此项。</p>}
                  {item.code && <p>状态说明：{item.code}</p>}
                  {item.undoState && <p>撤销状态：{stateLabels[item.undoState] ?? item.undoState}</p>}
                </li>;
              })}
            </ol>
          </details>
          {['pending', 'approved'].includes(plan.state) && <div className="inline-control">
            <button type="button" disabled={busy || disabled || plan.expiresAt <= Date.now()}
              onClick={() => void act(plan, 'approve-plan')}>批准并执行 {plan.title}</button>
            <button type="button" disabled={busy || disabled}
              onClick={() => void act(plan, 'reject-plan')}>拒绝 {plan.title}</button>
          </div>}
          {['queued', 'running'].includes(plan.state) && <button type="button" disabled={busy || disabled}
            onClick={() => void act(plan, 'cancel-plan')}>取消 {plan.title}</button>}
          {['completed', 'partial', 'cancelled', 'interrupted', 'undo_partial'].includes(plan.state)
            && plan.items.some(item => item.state === 'succeeded' && item.undoState !== 'succeeded')
            && <button type="button" disabled={busy || disabled}
              onClick={() => void act(plan, 'undo-plan')}>撤销批次 {plan.title}</button>}
        </article>
      </li>)}
    </ul>}
  </section>;
}
import { useRef, useState } from 'react';
