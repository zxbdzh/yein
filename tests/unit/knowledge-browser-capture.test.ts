import { describe, expect, it, vi } from 'vitest';
import { captureKnowledgePage } from '../../src/knowledge/browser-capture';

describe('knowledge browser capture', () => {
  it('uses an existing matching tab and never closes a user tab', async () => {
    const page = {
      title: '资料', canonicalUrl: 'https://example.com/guide', text: '正文',
      description: '', keywords: [], language: 'zh', truncated: false,
      policy: { body: 'allowed', screenshot: 'allowed' }
    };
    const tabs = {
      query: vi.fn().mockResolvedValue([{ id: 3, url: page.canonicalUrl, status: 'complete' }]),
      get: vi.fn().mockResolvedValue({ id: 3, url: page.canonicalUrl, status: 'complete' }),
      create: vi.fn(),
      remove: vi.fn(),
      sendMessage: vi.fn().mockResolvedValue(page)
    };

    expect(await captureKnowledgePage(tabs, { id: 'bookmark', url: page.canonicalUrl }, new AbortController().signal))
      .toEqual(page);
    expect(tabs.sendMessage).toHaveBeenCalledWith(3, { type: 'capture-knowledge-page' });
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.remove).not.toHaveBeenCalled();
  });

  it('rejects a redirected page and closes only the temporary tab it created', async () => {
    const tabs = {
      query: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 7 }),
      get: vi.fn().mockResolvedValue({ id: 7, url: 'https://example.com/login', status: 'complete' }),
      remove: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn()
    };

    await expect(captureKnowledgePage(tabs, { id: 'bookmark', url: 'https://example.com/guide' },
      new AbortController().signal)).rejects.toThrow();
    expect(tabs.remove).toHaveBeenCalledWith(7);
    expect(tabs.sendMessage).not.toHaveBeenCalled();
  });
});
