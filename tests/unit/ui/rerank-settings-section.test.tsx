import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RerankSettingsSection } from '../../../src/ui/options/RerankSettingsSection';
import { ChromeRerankSettingsRepository } from '../../../src/search/reranking/settings';

describe('RerankSettingsSection', () => {
  afterEach(cleanup);

  it('requires explicit content permission before enabling reranking and keeps external queries opt-in', async () => {
    const values: Record<string, unknown> = {};
    const repository = new ChromeRerankSettingsRepository({
      get: async key => ({ [key]: values[key] }),
      set: async items => { Object.assign(values, items); }
    });
    render(<RerankSettingsSection repository={repository} />);
    const enabled = await screen.findByRole('checkbox', { name: '启用搜索重排' });
    await waitFor(() => expect(screen.getByRole('button', { name: '保存重排设置' })).toBeEnabled());
    expect(enabled).not.toBeChecked();
    expect(enabled).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: '重排端点' }), {
      target: { value: 'https://rank.example.com/v2/rerank' }
    });
    fireEvent.change(screen.getByRole('textbox', { name: '重排模型' }), { target: { value: 'test-rerank' } });
    fireEvent.change(screen.getByLabelText('重排 API Key'), { target: { value: 'test-only-key' } });
    expect(enabled).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '允许将查询和候选标题、标签、摘要发送到此端点' }));
    fireEvent.click(enabled);
    expect(screen.getByRole('checkbox', { name: '对 MCP 查询启用重排' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存重排设置' }));

    await waitFor(async () => expect(await repository.get()).toMatchObject({
      enabled: true, allowCandidateContent: true, externalQueries: false,
      endpoint: 'https://rank.example.com/v2/rerank', model: 'test-rerank', apiKey: 'test-only-key'
    }));
    expect(screen.queryByText('test-only-key')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '对 MCP 查询启用重排' }));
    fireEvent.click(screen.getByRole('button', { name: '保存重排设置' }));
    await waitFor(async () => expect((await repository.get()).externalQueries).toBe(true));
  });
});
