import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalPlansSection } from '../../../src/ui/options/ExternalPlansSection';
import type { ExternalManagementResponse, ExternalPlanReview } from '../../../src/external/management-service';

let sendMessage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sendMessage = vi.fn();
  vi.stubGlobal('browser', { runtime: { sendMessage } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('external batch plan review', () => {
  it('shows the submitted snapshots, reasons, client, version and expiry without internal working data', () => {
    const plan = makePlan();
    const internalPlan = {
      ...plan,
      approval: { version: 1, contentHash: plan.contentHash, expiresAt: plan.expiresAt, authorizationKey: 'secret-key' },
      items: plan.items.map(item => ({
        ...item, requestId: 'internal-request', working: { input: { title: 'internal-working-title' } }
      }))
    };
    render(<ExternalPlansSection plans={[internalPlan]} onChange={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '整理收藏' })).toBeVisible();
    expect(screen.getByText('客户端：研究助手')).toBeVisible();
    expect(screen.getByText('版本：1')).toBeVisible();
    const expiry = screen.getByText(new Date(plan.expiresAt).toLocaleString('zh-CN'));
    expect(expiry).toHaveAttribute('dateTime', new Date(plan.expiresAt).toISOString());
    expect(screen.getByText('待审核')).toBeVisible();
    fireEvent.click(screen.getByText('查看全部 4 项改动'));
    const rename = screen.getByRole('listitem', { name: '重命名文章' });
    expect(within(rename).getByText('原因：便于识别文章')).toBeVisible();
    expect(within(rename).getByLabelText('修改前快照')).toHaveTextContent('"title": "原标题"');
    expect(within(rename).getByLabelText('目标修改')).toHaveTextContent('"title": "新标题"');
    const tags = screen.getByRole('listitem', { name: '更新标签' });
    expect(within(tags).getByLabelText('修改前快照')).toHaveTextContent('旧标签');
    expect(within(tags).getByLabelText('目标修改')).toHaveTextContent('新标签');
    const folder = screen.getByRole('listitem', { name: '创建主题目录' });
    expect(within(folder).getByLabelText('目标修改')).toHaveTextContent('"title": "主题目录"');
    const move = screen.getByRole('listitem', { name: '移动文章' });
    expect(within(move).getByLabelText('目标修改')).toHaveTextContent('"parentId": "$folder"');
    expect(within(move).getByText(/引用本方案创建的目录.*folder/)).toBeVisible();
    for (const secret of ['secret-key', 'internal-request', 'internal-working-title', 'authorizationKey', 'token']) {
      expect(document.body).not.toHaveTextContent(secret);
    }
  });

  it.each(['pending', 'approved'] as const)('approves then executes the displayed %s version, serializing duplicate clicks', async state => {
    const plan = makePlan({ state, version: 7, contentHash: 'c'.repeat(64) });
    let finishApproval!: (value: ExternalManagementResponse) => void;
    sendMessage.mockImplementationOnce(() => new Promise<ExternalManagementResponse>(resolve => {
      finishApproval = resolve;
    }));
    const queued = response([{ ...plan, state: 'queued' }]);
    sendMessage.mockResolvedValueOnce(queued);
    const onChange = vi.fn();
    render(<ExternalPlansSection plans={[plan]} onChange={onChange} />);
    const execute = screen.getByRole('button', { name: '批准并执行 整理收藏' });
    fireEvent.click(execute);
    fireEvent.click(execute);
    expect(execute).toBeDisabled();
    expect(screen.getByRole('button', { name: '拒绝 整理收藏' })).toBeDisabled();
    const identity = { planId: plan.id, version: 7, contentHash: plan.contentHash };
    expect(sendMessage.mock.calls).toEqual([[{ type: 'external-access', input: { action: 'approve-plan', ...identity } }]]);
    finishApproval(response([{ ...plan, state: 'approved' }]));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'external-access', input: { action: 'execute-plan', ...identity }
    });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(queued));
    await waitFor(() => expect(execute).toBeEnabled());
  });

  it.each(['queued', 'running'] as const)('cancels a %s plan using only its plan ID', async state => {
    const plan = makePlan({ state });
    const cancelled = response([{ ...plan, state: 'cancelled' }]);
    sendMessage.mockResolvedValueOnce(cancelled);
    const onChange = vi.fn();
    render(<ExternalPlansSection plans={[plan]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '取消 整理收藏' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(cancelled));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'external-access', input: { action: 'cancel-plan', planId: plan.id }
    });
    expect(screen.queryByRole('button', { name: /批准并执行|拒绝/ })).not.toBeInTheDocument();
  });

  it.each(['completed', 'partial', 'cancelled', 'interrupted', 'undo_partial'] as const)(
    'offers undo for successful items in a terminal %s plan and shows per-item outcomes', async state => {
      const source = makePlan().items[1]!;
      const plan = makePlan({ state, items: [
        { ...source, state: 'succeeded', undoState: 'conflict' },
        { ...source, id: 'failed', label: '失败项', state: 'failed', code: 'conflict' }
      ] });
      sendMessage.mockResolvedValueOnce(response([{ ...plan, state: 'undo_queued' }]));
      render(<ExternalPlansSection plans={[plan]} onChange={vi.fn()} />);
      fireEvent.click(screen.getByText('查看全部 2 项改动'));
      expect(screen.getByText('撤销状态：冲突')).toBeVisible();
      expect(screen.getByText('状态说明：conflict')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '撤销批次 整理收藏' }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({
        type: 'external-access', input: { action: 'undo-plan', planId: plan.id }
      }));
      expect(screen.queryByRole('button', { name: /批准并执行|拒绝|取消 / })).not.toBeInTheDocument();
    }
  );

  it('disables approval after the displayed deadline while still allowing rejection', () => {
    render(<ExternalPlansSection plans={[makePlan({ expiresAt: Date.now() - 1 })]} onChange={vi.fn()} />);
    expect(screen.getByText('方案已过期，请由客户端重新提交')).toBeVisible();
    expect(screen.getByRole('button', { name: '批准并执行 整理收藏' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '拒绝 整理收藏' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '批准并执行 整理收藏' }));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(['approve-plan', 'execute-plan'] as const)('keeps %s conflicts visible and never retries with another version', async failedAction => {
    const plan = makePlan();
    const conflict = { ok: false, error: '方案已变化或失效，请刷新后重新审核' };
    if (failedAction === 'execute-plan') sendMessage.mockResolvedValueOnce(response([{ ...plan, state: 'approved' }]));
    sendMessage.mockResolvedValueOnce(conflict);
    const onChange = vi.fn();
    const view = render(<ExternalPlansSection plans={[plan]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '批准并执行 整理收藏' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(conflict.error);
    view.rerender(<ExternalPlansSection plans={[{ ...plan, version: 2, contentHash: 'b'.repeat(64) }]} onChange={onChange} />);
    expect(screen.getByRole('alert')).toHaveTextContent(conflict.error);
    expect(sendMessage).toHaveBeenCalledTimes(failedAction === 'approve-plan' ? 1 : 2);
    for (const [message] of sendMessage.mock.calls) {
      expect(message.input).toMatchObject({ planId: plan.id, version: 1, contentHash: plan.contentHash });
    }
    expect(onChange).toHaveBeenCalledTimes(failedAction === 'approve-plan' ? 0 : 1);
  });

  it('holds the displayed identity when a refresh arrives while approval is pending', async () => {
    const plan = makePlan();
    let resolveApproval!: (value: ExternalManagementResponse) => void;
    sendMessage.mockImplementationOnce(() => new Promise<ExternalManagementResponse>(resolve => {
      resolveApproval = resolve;
    }));
    sendMessage.mockResolvedValueOnce({ ok: false, error: '方案已变化或失效，请刷新后重新审核' });
    const onChange = vi.fn();
    const view = render(<ExternalPlansSection plans={[plan]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '批准并执行 整理收藏' }));
    const newer = { ...plan, version: 2, contentHash: 'b'.repeat(64) };
    view.rerender(<ExternalPlansSection plans={[newer]} onChange={onChange} />);
    resolveApproval(response([{ ...plan, state: 'approved' }]));
    await screen.findByRole('alert');
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'external-access', input: { action: 'execute-plan', planId: plan.id, version: 1, contentHash: plan.contentHash }
    });
  });

  it.each(['pending', 'approved'] as const)('rejects the exact reviewed %s plan without approving or executing it', async state => {
    const plan = makePlan({ state });
    const rejected = response([{ ...plan, state: 'cancelled' }]);
    sendMessage.mockResolvedValueOnce(rejected);
    const onChange = vi.fn();
    render(<ExternalPlansSection plans={[plan]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '拒绝 整理收藏' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(rejected));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'external-access', input: { action: 'reject-plan', planId: plan.id, version: plan.version, contentHash: plan.contentHash }
    });
  });

  it('reports transport failures safely and re-enables the reviewed action', async () => {
    sendMessage.mockRejectedValueOnce(new Error('secret-token-and-internal-request'));
    const onChange = vi.fn();
    render(<ExternalPlansSection plans={[makePlan()]} onChange={onChange} />);
    const execute = screen.getByRole('button', { name: '批准并执行 整理收藏' });
    fireEvent.click(execute);
    expect(await screen.findByRole('alert')).toHaveTextContent('方案操作未完成，请刷新后核对状态再重试');
    expect(document.body).not.toHaveTextContent('secret-token');
    expect(onChange).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(execute).toBeEnabled());
  });

  it.each(['completed', 'cancelled', 'undo_queued', 'undo_running', 'undone'] as const)(
    'does not offer duplicate undo or review actions in %s without an eligible successful item', state => {
      const source = makePlan().items[1]!;
      const plan = makePlan({ state, items: [{
        ...source, state: state === 'completed' ? 'failed' : state === 'cancelled' ? 'cancelled' : 'succeeded',
        undoState: 'succeeded'
      }] });
      render(<ExternalPlansSection plans={[plan]} onChange={vi.fn()} />);
      expect(screen.queryByRole('button', { name: /撤销批次|批准并执行|拒绝|取消 / })).not.toBeInTheDocument();
    }
  );

  it('shows an empty plan list and honors parent busy state for every action', () => {
    const view = render(<ExternalPlansSection plans={[]} onChange={vi.fn()} />);
    expect(screen.getByText('暂无批量方案')).toBeVisible();
    view.rerender(<ExternalPlansSection plans={[makePlan()]} onChange={vi.fn()} disabled />);
    expect(screen.getByRole('button', { name: '批准并执行 整理收藏' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '拒绝 整理收藏' })).toBeDisabled();
  });
});

function makePlan(overrides: Partial<ExternalPlanReview> = {}): ExternalPlanReview {
  const expected = { parentId: 'work', index: 0, title: '原标题', url: 'https://example.com/article' };
  return {
    id: 'a1111111-1111-4111-8111-111111111111', clientId: 'b1111111-1111-4111-8111-111111111111',
    clientName: '研究助手', title: '整理收藏', version: 1, contentHash: 'a'.repeat(64), state: 'pending',
    createdAt: Date.now(), updatedAt: Date.now(), expiresAt: Date.now() + 60_000,
    items: [
      { id: 'folder', label: '创建主题目录', state: 'not_started', action: {
        id: 'folder', tool: 'siftmark_create_folder', input: { parentId: 'work', title: '主题目录', index: 1 }
      } },
      { id: 'rename', label: '重命名文章', state: 'not_started', action: {
        id: 'rename', reason: '便于识别文章', tool: 'siftmark_rename_bookmark',
        input: { id: 'article', title: '新标题', expected }
      } },
      { id: 'tags', label: '更新标签', state: 'not_started', action: {
        id: 'tags', tool: 'siftmark_set_tags',
        input: { id: 'article', tags: ['新标签'], expectedTags: ['旧标签'], expected }
      } },
      { id: 'move', label: '移动文章', state: 'not_started', action: {
        id: 'move', tool: 'siftmark_move_bookmark', input: { id: 'article', parentId: '$folder', expected }
      } }
    ],
    ...overrides
  };
}

function response(plans: ExternalPlanReview[] = [makePlan()]): ExternalManagementResponse {
  return {
    ok: true,
    status: { enabled: true, instanceId: 'instance', profileName: '浏览器', clients: [] },
    connection: { state: 'connected', message: '本机组件已连接' }, folders: [], audit: [], plans
  };
}
