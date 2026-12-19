import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { privateValues } from '../../src/recall/private-store';
import { expandModel, getSettings, saveModel, saveSummary, setHistory, watchPopup } from '../../src/recall/client';
import { saveSummarySettings } from '../../src/recall/summaries';
import { watchLibrary } from '../../src/recall/library';
import type { PopupState } from '../../src/recall/types';

vi.mock('../../src/recall/library', () => ({ watchLibrary: vi.fn(), openPage: vi.fn() }));
vi.mock('../../src/recall/summaries', () => ({
  getSummaries: () => privateValues.get('test-summary'),
  getSummarySettings: async () => ({ enabled: true, excludedDomains: ['skip.test'] }),
  clearSummaries: vi.fn(), saveSummarySettings: vi.fn()
}));

const permissions = { contains: vi.fn(), getAll: vi.fn(), request: vi.fn(), remove: vi.fn() };
const model = { endpoint: 'https://text.example.test/v1/chat/completions', model: 'test', apiKey: '' };
beforeEach(() => {
  vi.stubGlobal('chrome', {
    permissions,
    commands: { getAll: async () => [
      { name: 'save-current-page', shortcut: 'Ctrl+Shift+S' },
      { name: '_execute_action', shortcut: 'Alt+P' }
    ] }
  });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  await privateValues.clear();
});

it('shows the effective command and removes private descriptions on revocation even for a surviving bookmark', async () => {
  const url = 'https://example.test/tool';
  vi.mocked(watchLibrary).mockReturnValue(vi.fn());
  await privateValues.put({ [url]: '仅来自简述' }, 'test-summary');
  const page = { url, title: 'Demo', history: true, bookmarked: true };
  const states: PopupState[] = [];
  const stop = watchPopup(s => states.push(s));
  try {
    const update = vi.mocked(watchLibrary).mock.calls[0]![0];
    update({ historyEnabled: true, pages: [page] });
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject({
      shortcut: 'Alt+P', saveShortcut: 'Ctrl+Shift+S', pages: [{ description: '仅来自简述' }]
    }));
    update({ historyEnabled: false, pages: [{ ...page, history: false }] });
    expect(states.at(-1)?.pages).toEqual([{ ...page, history: false }]);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it('requests only the model origin on save and blocks a revoked or rejected endpoint', async () => {
  permissions.request.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await saveModel(model);
  expect(permissions.request).toHaveBeenCalledWith({ origins: ['https://text.example.test/*'] });
  await expect(saveModel({ ...model, endpoint: 'https://another.test/chat/completions' })).rejects.toThrow();
  permissions.contains.mockResolvedValue(false);
  expect(await getSettings()).toMatchObject({ model, modelAuthorized: false });
  await expect(expandModel('抠图')).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await saveModel({ endpoint: '', model: '', apiKey: '' });
  expect((await getSettings()).model.endpoint).toBe('');
});

it('模型返回前撤回站点授权，不采用本轮补搜词', async () => {
  permissions.request.mockResolvedValueOnce(true);
  await saveModel(model);
  permissions.contains.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  vi.mocked(fetch).mockResolvedValue(Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ' ["去背景"] ' } }] }));
  await expect(expandModel('抠图')).rejects.toMatchObject({ name: 'NotAllowedError' });
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps history separate from page access and retires summaries before reporting revocation', async () => {
  permissions.request.mockResolvedValue(false);
  expect(await setHistory(true)).toBe(false);
  expect(permissions.request).toHaveBeenCalledWith({ permissions: ['history'] });
  await expect(saveSummary({ enabled: true, excludedDomains: [] })).rejects.toThrow();
  expect(saveSummarySettings).not.toHaveBeenCalled();
  permissions.getAll.mockResolvedValue({ origins: ['http://*/*', 'https://*/*'] });
  expect(await setHistory(false)).toBe(false);
  expect(saveSummarySettings).toHaveBeenCalledWith({ enabled: false, excludedDomains: ['skip.test'] });
  expect(permissions.remove).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] });
});
