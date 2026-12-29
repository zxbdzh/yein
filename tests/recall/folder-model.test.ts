// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endpointFor, outputTokens, requestFolder, requestTerms } from '../../src/recall/model';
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
const bodyOf = (fetchMock: ReturnType<typeof vi.fn<typeof fetch>>) =>
  JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { max_tokens: number; messages: { role: string; content: string }[] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('recall endpointFor', () => {
  it('completes a base address and keeps a full one', () => {
    expect(endpointFor({ ...settings, endpoint: 'https://api.example.test/v1' }).href).toBe('https://api.example.test/v1/chat/completions');
    expect(endpointFor({ ...settings, endpoint: 'https://api.example.test/v1/' }).href).toBe('https://api.example.test/v1/chat/completions');
    expect(endpointFor({ ...settings, endpoint: 'https://api.example.test' }).href).toBe('https://api.example.test/chat/completions');
    expect(endpointFor({ ...settings, endpoint: 'https://api.example.test/' }).href).toBe('https://api.example.test/chat/completions');
    expect(endpointFor({ ...settings, endpoint: 'http://127.0.0.1:3425/v1' }).href).toBe('http://127.0.0.1:3425/v1/chat/completions');
    expect(endpointFor(settings).href).toBe(settings.endpoint);
  });

  it.each([
    'http://api.example.test/v1', 'ftp://api.example.test/v1', 'https://api.example.test/v1?key=x', 'https://api.example.test/v1#x',
    'https://user@api.example.test/v1', 'https://api.example.test/v1/%2f..', 'api.example.test/v1', 'https://api.example.test /v1'
  ])('still rejects %s', endpoint => {
    expect(() => endpointFor({ ...settings, endpoint })).toThrow('模型地址无效');
  });
});

describe('recall outputTokens', () => {
  it('uses the matched entry limit capped at 1024, otherwise 768', () => {
    const entry = { provider: 'p', id: 'm', name: 'M', reasoning: false, toolCall: false };
    expect(outputTokens(settings)).toBe(768);
    expect(outputTokens({ ...settings, catalog: { ...entry, output: 393_216 } })).toBe(1024);
    expect(outputTokens({ ...settings, catalog: { ...entry, output: 512 } })).toBe(512);
    expect(outputTokens({ ...settings, catalog: { ...entry, output: 0 } })).toBe(768);
    expect(outputTokens({ ...settings, catalog: { ...entry, output: Number.NaN } })).toBe(768);
  });
});

describe('recall requestFolder', () => {
  it('只有新建请求才接受单层目录草案，父目录必须可核对', async () => {
    const advice = { folder: '工具/远程控制', name: '串流', reply: '可以把串流工具单独分出来。' };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(advice)).mockResolvedValueOnce(reply(advice));
    vi.stubGlobal('fetch', fetchMock);
    const query = { ...input, creating: true, question: '那就建一个吧' };
    await expect(requestFolder(settings, query)).resolves.toEqual(advice);
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
    for (const patch of [{ name: '上级/下级' }, { name: ' ' }, { folder: '未提供' }, { folder: '错误上级/远程控制' }, { reply: '已经创建好目录' }]) {
      fetchMock.mockResolvedValueOnce(reply({ ...advice, ...patch }));
      await expect(requestFolder(settings, query)).rejects.toThrow('模型收藏推荐失败');
    }
  });
  it('sends only allowlisted projected context and fixed instructions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '工具/远程控制', reply: '网页讨论的是远程控制工具，适合这个目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    const inputWithPrivateFields = Object.assign({}, input, {
      url: 'https://forum.example.test/private?token=abc', purpose: '手写用途', history: ['past page'], note: 'private note'
    }) as FolderQuery;
    expect(await requestFolder(settings, inputWithPrivateFields)).toEqual({ folder: '工具/远程控制', reply: '网页讨论的是远程控制工具，适合这个目录。' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(settings.endpoint);
    expect(init).toMatchObject({
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' }
    });
    const body = bodyOf(fetchMock);
    expect(body.max_tokens).toBe(768);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[0]?.content).toContain('远程控制');
    expect(body.messages[0]?.content).toContain('folder');
    expect(body.messages[1]).toEqual({ role: 'user', content: JSON.stringify({
      title: input.title, domain: input.domain, description: input.description,
      folders: input.folders, turns: [], question: ''
    }) });
    for (const secret of ['forum.example.test/private', 'token=abc', '手写用途', 'past page', 'private note']) {
      expect(String(init?.body)).not.toContain(secret);
    }
    expect(init?.signal?.aborted).toBe(true);
  });

  it('sends the page excerpt when present and rejects one over the limit', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '工具/远程控制', reply: '适合工具目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    await requestFolder(settings, { ...input, content: '页面正文节选' });
    expect(bodyOf(fetchMock).messages[1]?.content).toContain('页面正文节选');
    fetchMock.mockClear();
    await expect(requestFolder(settings, { ...input, content: 'x'.repeat(2001) })).rejects.toThrow('收藏推荐输入无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the output limit of the matched catalog entry', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '工具/远程控制', reply: '适合工具目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    const catalog = { provider: 'p', id: 'm', name: 'M', reasoning: false, toolCall: false, output: 512 };
    await requestFolder({ ...settings, catalog }, input);
    expect(bodyOf(fetchMock).max_tokens).toBe(512);
  });

  it('includes only the recent-turn whitelist and omits absent descriptions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: null, reply: '没有足够依据，可以告诉我您希望如何归档吗？' }));
    vi.stubGlobal('fetch', fetchMock);
    const query = Object.assign({
      title: '无标题', domain: '', folders: ['待整理'],
      turns: [{ question: '用途？', answer: '远程连接', folder: '待整理' }], question: '为什么？'
    }, { url: 'https://private.example/secret', history: ['private history'] }) as FolderQuery;
    expect(await requestFolder({ ...settings, apiKey: '' }, query)).toMatchObject({ folder: null });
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
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '目'.repeat(180), reply: '适合工具目录。' }));
    vi.stubGlobal('fetch', fetchMock);
    const boundaryInput: FolderQuery = {
      title: '题'.repeat(240), domain: `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`,
      description: '简'.repeat(240), folders: Array(64).fill('目'.repeat(180)),
      turns: Array(6).fill({ question: '问'.repeat(300), answer: '答'.repeat(300), folder: '目'.repeat(180) }),
      question: '追'.repeat(300)
    };
    await expect(requestFolder(settings, boundaryInput)).resolves.toMatchObject({ folder: '目'.repeat(180) });
  });

  it.each([
    '这篇文章介绍了移动开发，建议放到「工具」。',
    '推荐理由是 "开发: 移动端"，按你说的放到工具更合适。',
    '已知你打算做移动开发，建议选「工具」。'
  ])('接受带引号、冒号或讨论移动开发的正常建议 %s', async answer => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '工具/远程控制', reply: answer })));
    await expect(requestFolder(settings, input)).resolves.toEqual({ folder: '工具/远程控制', reply: answer });
  });

  it.each([
    [{ folder: '不存在/目录', reply: '选择目录。' }], [{ folder: '', reply: '选择目录。' }],
    [{ folder: 0, reply: '选择目录。' }], [{ folder: undefined, reply: '选择目录。' }],
    [{ folder: '工具 / 远程控制', reply: '' }], [{ folder: null, reply: '好'.repeat(301) }],
    [{ folder: null, reply: 'Hello there.' }], [{ folder: null, reply: '看 https://evil.test 。' }],
    [{ folder: '工具/远程控制', reply: '已移动到目录。' }],
    [{ folder: '工具/远程控制', reply: '已经为你移动好了。' }],
    [{ folder: '工具/远程控制', reply: '已帮你保存了。' }],
    [{ folder: '工具/远程控制', reply: '我帮你把页面移到工具目录了。' }],
    [{ folder: '工具/远程控制', reply: '已经放到工具目录了。' }],
    [{ folder: '工具/远程控制', reply: '已将它归类到工具里。' }],
    [{ folder: '工具/远程控制', reply: 'This page was saved.' }],
    [{ folder: '工具/远程控制', reply: '**适合工具目录。**' }], [{ folder: '工具/远程控制', reply: '<b>适合工具目录。</b>' }],
    [{ folder: '工具/远程控制', reply: '可以\n归入工具目录。' }], [{ folder: null, reply: '可以归档。', extra: 'unexpected' }],
    [{ folder: '工具/远程控制' }], [{ reply: '选择目录。' }]
  ])('rejects invalid advice %j', async (advice) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply(advice)));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it('returns the candidate path, accepting spacing differences and an unambiguous leaf name', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ folder: ' 工具 / 远程控制 ', reply: '适合。' }))
      .mockResolvedValueOnce(reply({ folder: '远程控制', reply: '适合。' }))
      .mockResolvedValueOnce(reply({ folder: '远程控制', reply: '适合。' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestFolder(settings, input)).resolves.toMatchObject({ folder: '工具/远程控制' });
    await expect(requestFolder(settings, input)).resolves.toMatchObject({ folder: '工具/远程控制' });
    await expect(requestFolder(settings, { ...input, folders: ['工具/远程控制', '备份/远程控制'] })).rejects.toThrow('模型收藏推荐失败');
  });

  it('ignores the page own domain in the reply but still rejects other links', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'remove.bg 是在线抠图工具' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '可以试试 https://other.test/remove.bg' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '和 example.com 差不多' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'remove.bg.evil.com 也能用' }));
    vi.stubGlobal('fetch', fetchMock);
    const page = { ...input, domain: 'remove.bg' };
    await expect(requestFolder(settings, page)).resolves.toEqual({ folder: '工具/远程控制', reply: '该网页 是在线抠图工具' });
    for (let round = 0; round < 3; round++) {
      await expect(requestFolder(settings, page)).rejects.toThrow('模型收藏推荐失败');
    }
  });

  it('keeps ordinary words that merely contain the domain suffix', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'Coolors 是配色方案生成器。' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'GitHub 是一家 company。' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '这是 AI 编程文档。' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '适合放在 co 域名下的工具。' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestFolder(settings, { ...input, domain: 'coolors.co' })).resolves.toEqual({ folder: '工具/远程控制', reply: 'Coolors 是配色方案生成器。' });
    await expect(requestFolder(settings, { ...input, domain: 'github.com' })).resolves.toEqual({ folder: '工具/远程控制', reply: 'GitHub 是一家 company。' });
    await expect(requestFolder(settings, { ...input, domain: 'claude.ai' })).resolves.toEqual({ folder: '工具/远程控制', reply: '这是 AI 编程文档。' });
    await expect(requestFolder(settings, { ...input, domain: 'coolors.co' })).resolves.toEqual({ folder: '工具/远程控制', reply: '适合放在 co 域名下的工具。' });
  });

  it('replaces the page own domain only as a whole domain', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '把remove.bg收藏起来，docs.remove.bg/docs 写了配置。' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'notremove.bg 也能用' }))
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: 'remove.background 也能用' }));
    vi.stubGlobal('fetch', fetchMock);
    const page = { ...input, domain: 'remove.bg' };
    await expect(requestFolder(settings, page)).resolves.toEqual({ folder: '工具/远程控制', reply: '把该网页收藏起来，该网页 写了配置。' });
    for (let round = 0; round < 2; round++) {
      await expect(requestFolder(settings, page)).rejects.toThrow('模型收藏推荐失败');
    }
  });

  it.each([
    [{ folder: '工具/远程控制', reply: '适合工具目录。' }, { tool_calls: [{ type: 'function' }] }, 'stop'],
    [{ folder: '工具/远程控制', reply: '适合工具目录。' }, { refusal: 'cannot comply' }, 'stop'],
    [{ folder: '工具/远程控制', reply: '适合工具目录。' }, {}, 'length'],
    [{ folder: '工具/远程控制', reply: '适合工具目录。' }, { content: '```json\n{}\n```' }, 'stop']
  ] as const)('rejects malformed completion envelope %j %j %s', async (advice, message, finishReason) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply(advice, message, finishReason)));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it('rejects duplicate JSON response keys', async () => {
    const content = JSON.stringify({ choices: [{ finish_reason: 'stop', message: {
      role: 'assistant', content: '{"folder":"工具/远程控制","folder":"资讯/社区","reply":"适合工具目录。"}'
    } }] });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(content, {
      headers: { 'content-type': 'application/json' }
    })));
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败');
  });

  it('keeps the 30-second timeout for folder advice', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    const result = expect(requestFolder(settings, input)).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves safe request behavior and generic transport errors', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ folder: '工具/远程控制', reply: '适合工具目录。' }))
      .mockRejectedValueOnce(new Error('leaked secret-key and private url'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestFolder(settings, input)).resolves.toEqual({ folder: '工具/远程控制', reply: '适合工具目录。' });
    await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败，模型没有接受请求，请检查设置');
  });

  it('separates an unusable reply from a refused request and a busy service', async () => {
    const refused = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    vi.stubGlobal('fetch', refused);
    for (let round = 0; round < 3; round++) {
      await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败，模型没有接受请求，请检查设置');
    }
    for (const status of [408, 429, 500, 503]) {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status, headers: { 'content-type': 'application/json' } })));
      await expect(requestFolder(settings, input)).rejects.toThrow('模型收藏推荐失败，模型服务暂时不可用');
    }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(reply({ folder: '工具/远程控制', reply: 'none' })));
    await expect(requestFolder(settings, input)).rejects.toThrow(new Error('模型收藏推荐失败，请稍后重试'));
  });
});

describe('recall requestTerms', () => {
  it('sends a base address to the completed completion path', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(reply(['远程控制']));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestTerms({ ...settings, endpoint: 'https://api.example.test/v1' }, '远控')).resolves.toEqual(['远程控制']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.example.test/v1/chat/completions');
  });
});
