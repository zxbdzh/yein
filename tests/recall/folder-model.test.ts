// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestFolder } from '../../src/recall/model';
import type { FolderQuery } from '../../src/recall/folder-query';
import type { ModelSettings } from '../../src/recall/types';

const settings: ModelSettings = {
  endpoint: 'https://api.example.test/v1/chat/completions', model: 'test-model', apiKey: 'secret-key'
};
const input: FolderQuery = {
  title: '论坛远程控制方案', domain: 'forum.example.test', description: '使用本地工具远程控制电脑',
  folders: ['工具/远程控制', '资讯/社区'], turns: [], question: ''
};
const reply = (content: unknown, message: Record<string, unknown> = {}, finishReason = 'stop') => new Response(JSON.stringify({
  choices: [{ finish_reason: finishReason, message: { role: 'assistant', content: JSON.stringify(content), ...message } }]
}), { headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('recall requestFolder', () => {
  it('sends only allowlisted projected context and fixed instructions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ index: 0, reply: '网页讨论的是远程控制工具，适合这个目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    const inputWithPrivateFields = Object.assign({}, input, {
      url: 'https://forum.example.test/private?token=abc', purpose: '手写用途', history: ['past page'], note: 'private note'
    }) as FolderQuery;
    expect(await requestFolder(settings, inputWithPrivateFields)).toEqual({ index: 0, reply: '网页讨论的是远程控制工具，适合这个目录。' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(settings.endpoint);
    expect(init).toMatchObject({
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' }
    });
    const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[0]?.content).toContain('远程控制');
    expect(body.messages[1]).toEqual({ role: 'user', content: JSON.stringify({
      title: input.title, domain: input.domain, description: input.description,
      folders: input.folders, turns: [], question: ''
    }) });
    for (const secret of ['forum.example.test/private', 'token=abc', '手写用途', 'past page', 'private note']) {
      expect(String(init?.body)).not.toContain(secret);
    }
    expect(init?.signal?.aborted).toBe(true);
  });

  it('includes only the recent-turn whitelist and omits absent descriptions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ index: null, reply: '没有足够依据，可以告诉我您希望如何归档吗？' }));
    vi.stubGlobal('fetch', fetchMock);
    const query = Object.assign({
      title: '无标题', domain: '', folders: ['待整理'],
      turns: [{ question: '用途？', answer: '远程连接', folder: '待整理' }], question: '为什么？'
    }, { url: 'https://private.example/secret', history: ['private history'] }) as FolderQuery;
    expect(await requestFolder({ ...settings, apiKey: '' }, query)).toMatchObject({ index: null });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ messages: [{ role: 'system' }, {
      role: 'user', content: JSON.stringify({
        title: '无标题', domain: '', folders: ['待整理'],
        turns: [{ question: '用途？', answer: '远程连接', folder: '待整理' }], question: '为什么？'
      })
    }] });
    expect(String(init?.body)).not.toContain('private history');
    expect(String(init?.body)).not.toContain('private.example');
  });

  it('rejects invalid input bounds before network access', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const invalid = [
      { ...input, title: '界'.repeat(241) },
      { ...input, domain: 'https://evil.test/path' }, { ...input, domain: 'bad host' },
      { ...input, description: '简'.repeat(241) }, { ...input, folders: Array(65).fill('folder') },
      { ...input, folders: ['目'.repeat(181)] }, { ...input, turns: Array(7).fill({ question: '', answer: '', folder: null }) },
      { ...input, turns: [{ question: '问'.repeat(301), answer: '', folder: null }] },
      { ...input, turns: [{ question: '', answer: '答'.repeat(301), folder: null }] },
      { ...input, turns: [{ question: '', answer: '', folder: '目'.repeat(181) }] },
      { ...input, question: '问'.repeat(301) }
    ];
    for (const query of invalid) await expect(requestFolder(settings, query)).rejects.toThrow('收藏推荐输入无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts every documented input limit', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ index: 0, reply: '适合工具目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    const boundaryInput: FolderQuery = {
      title: '题'.repeat(240), domain: `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`,
      description: '简'.repeat(240), folders: Array(64).fill('目'.repeat(180)),
      turns: Array(6).fill({ question: '问'.repeat(300), answer: '答'.repeat(300), folder: '目'.repeat(180) }),
      question: '追'.repeat(300)
    };
    await expect(requestFolder(settings, boundaryInput)).resolves.toMatchObject({ index: 0 });
  });

  it.each([
    '这篇文章介绍了移动开发，建议放到「工具」。',
    '推荐理由是 "开发: 移动端"，按你说的放到工具更合适。',
    '已知你打算做移动开发，建议选「工具」。'
  ])('接受带引号、冒号或讨论移动开发的正常建议 %s', async answer => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply({ index: 0, reply: answer })));
    await expect(requestFolder(settings, input)).resolves.toEqual({ index: 0, reply: answer });
  });
  it.each([
    [{ index: 2, reply: '选择目录。' }], [{ index: -1, reply: '选择目录。' }],
    [{ index: 0.5, reply: '选择目录。' }], [{ index: '0', reply: '选择目录。' }],
    [{ index: null, reply: '' }], [{ index: null, reply: '好'.repeat(301) }],
    [{ index: null, reply: 'Hello there.' }], [{ index: null, reply: '看 https://evil.test 。' }],
    [{ index: null, reply: '已移动到目录。' }], [{ index: 0, reply: '已经为你移动好了。' }],
    [{ index: 0, reply: '已帮你保存了。' }], [{ index: 0, reply: '我帮你把页面移到工具目录了。' }],
    [{ index: 0, reply: '已经放到工具目录了。' }], [{ index: 0, reply: '已将它归类到工具里。' }],
    [{ index: 0, reply: 'This page was saved.' }],
    [{ index: 0, reply: '**适合工具目录。**' }], [{ index: 0, reply: '<b>适合工具目录。</b>' }],
    [{ index: 0, reply: '可以\n归入工具目录。' }], [{ index: null, reply: '可以归档。', extra: 'unexpected' }]
  ])('rejects invalid advice %j', async (advice) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply(advice)));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it.each([
    [{ index: 0, reply: '适合工具目录。' }, { tool_calls: [{ type: 'function' }] }, 'stop'],
    [{ index: 0, reply: '适合工具目录。' }, { refusal: 'cannot comply' }, 'stop'],
    [{ index: 0, reply: '适合工具目录。' }, {}, 'length'],
    [{ index: 0, reply: '适合工具目录。' }, { content: '```json\n{}\n```' }, 'stop']
  ] as const)('rejects malformed completion envelope %j %j %s', async (advice, message, finishReason) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply(advice, message, finishReason)));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it('rejects duplicate JSON response keys', async () => {
    const content = JSON.stringify({ choices: [{ finish_reason: 'stop', message: {
      role: 'assistant', content: '{"index":0,"index":1,"reply":"适合工具目录。"}'
    } }] });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(content, {
      headers: { 'content-type': 'application/json' }
    })));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it('keeps the 15-second timeout for folder advice', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    const result = expect(requestFolder(settings, input)).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves safe request behavior and generic transport errors', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ index: 0, reply: '适合工具目录。' }))
      .mockRejectedValueOnce(new Error('leaked secret-key and private url'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestFolder(settings, input)).resolves.toEqual({ index: 0, reply: '适合工具目录。' });
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败，请检查设置或稍后重试');
  });
});