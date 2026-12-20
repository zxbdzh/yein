// @vitest-environment node
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateValues } from '../../src/recall/private-store';
import type { CatalogProvider, ModelSettings } from '../../src/recall/types';

vi.mock('../../src/recall/private-store', () => ({
  privateValues: { get: vi.fn(), put: vi.fn(), delete: vi.fn() }
}));

const saved: ModelSettings = {
  endpoint: 'https://api.example.test:8443/v1/chat/completions', model: 'test-model', apiKey: 'test-key'
};
const empty = { endpoint: '', model: '', apiKey: '' };
const permissions = { request: vi.fn(), contains: vi.fn(), getAll: vi.fn(), remove: vi.fn() };
const commands = { getAll: vi.fn() };
const fetchMock = vi.fn<typeof fetch>();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json' }
});
const completion = () => json({
  model: 'served-model', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }]
});
let client: typeof import('../../src/recall/client');

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal('chrome', { permissions, commands });
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(privateValues.get).mockResolvedValue(saved);
  vi.mocked(privateValues.put).mockImplementation((value) => {
    vi.mocked(privateValues.get).mockResolvedValue(value);
    return Dexie.Promise.resolve('model');
  });
  vi.mocked(privateValues.delete).mockImplementation(() => {
    vi.mocked(privateValues.get).mockResolvedValue(undefined);
    return Dexie.Promise.resolve();
  });
  permissions.request.mockResolvedValue(true);
  permissions.contains.mockResolvedValue(true);
  permissions.getAll.mockResolvedValue({ origins: [] });
  permissions.remove.mockResolvedValue(true);
  commands.getAll.mockResolvedValue([]);
  client = await import('../../src/recall/client');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('client.probeModel', () => {
  it('requests draft permission synchronously, sends one small protected request and reports the served model and elapsed time', async () => {
    fetchMock.mockResolvedValue(completion());
    const draft = { ...saved, endpoint: 'https://draft.test/chat/completions', model: 'draft-model' };
    const pending = client.probeModel(draft);
    expect(permissions.request).toHaveBeenCalledWith({ origins: ['https://draft.test/*'] });
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await pending;
    expect(result).toMatchObject({ ok: true, servedModel: 'served-model' });
    expect(result.ms).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain(String(result.ms));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(draft.endpoint);
    expect(init).toMatchObject({
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-key' }
    });
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'draft-model', stream: false });
    expect(privateValues.get).not.toHaveBeenCalled();
    expect(privateValues.put).not.toHaveBeenCalled();
    expect(init?.signal?.aborted).toBe(true);
  });

  it('accepts a response with an arbitrary choice message shape and empty message content', async () => {
    fetchMock.mockResolvedValue(json({ model: 'provider/model', choices: [{ message: { role: 'assistant', content: '' } }] }));
    await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: true, servedModel: 'provider/model' });
    fetchMock.mockResolvedValue(json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
    await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('Chat Completions') });
  });

  it.each(['', ' ', '\n'])('rejects empty model %j without permission or network', async model => {
    await expect(client.probeModel({ ...saved, model })).resolves.toMatchObject({
      ok: false, message: '请先填写或识别模型名称', ms: expect.any(Number)
    });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    '', 'invalid', 'http://remote.test/chat/completions',
    'https://user:pass@api.test/chat/completions', 'https://api.test/chat/completions?key=secret'
  ])('explains invalid endpoint %s before requesting permission', async endpoint => {
    await expect(client.probeModel({ ...saved, endpoint })).resolves.toMatchObject({
      ok: false, message: expect.stringContaining('HTTPS')
    });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a base address and sends the probe to the completed completion path', async () => {
    fetchMock.mockResolvedValue(completion());
    await expect(client.probeModel({ ...saved, endpoint: 'https://api.test/v1' })).resolves.toMatchObject({ ok: true, servedModel: 'served-model' });
    expect(permissions.request).toHaveBeenCalledWith({ origins: ['https://api.test/*'] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.test/v1/chat/completions');
  });

  it.each([{ model: 'bad name' }, { model: 'a'.repeat(201) }, { apiKey: 'key\nheader' }])('rejects invalid parameters %j', async patch => {
    await expect(client.probeModel({ ...saved, ...patch })).resolves.toMatchObject({ ok: false, message: expect.stringContaining('格式') });
    expect(permissions.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a loopback endpoint, 200-character name and an empty API key', async () => {
    fetchMock.mockResolvedValue(completion());
    await expect(client.probeModel({ ...saved, endpoint: 'http://localhost:11434/v1/chat/completions/', model: 'a'.repeat(200), apiKey: '' })).resolves.toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it.each([false, new Error('permission secret')])('never throws on denied or failed permission %s', async value => {
    if (value instanceof Error) permissions.request.mockRejectedValue(value);
    else permissions.request.mockResolvedValue(value);
    await expect(client.probeModel(saved)).resolves.toMatchObject({
      ok: false, message: '未获准访问模型所在的网站，未发送测试请求'
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, {}, '密钥'], [403, {}, '权限'], [402, {}, '余额不足'], [429, {}, '限流'], [500, {}, '服务出错'],
    [503, {}, '服务出错'], [400, {}, '400'], [404, {}, '接口地址不存在'],
    [404, { error: { code: 'model_not_found', message: 'private test-key' } }, '模型名称不存在'],
    [404, { error: { message: 'The model `x` does not exist' } }, '模型名称不存在'],
    [404, { error: { code: 'model_not_exist' } }, '模型名称不存在'],
    [404, { error: { message: '模型 x 不存在' } }, '模型名称不存在']
  ])('explains HTTP %i without disclosing raw errors', async (status, body, reason) => {
    fetchMock.mockResolvedValue(json(body, status));
    const result = await client.probeModel(saved);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining(reason) });
    expect(result.message).not.toContain('test-key');
  });

  it('classifies a plain-text 404 body by content and a malformed one as missing address without leaking it', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":{"message":"model not found"}}', { status: 404 }));
    await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('模型名称不存在') });
    fetchMock.mockResolvedValue(new Response('private test-key', { status: 404 }));
    const result = await client.probeModel(saved);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('接口地址不存在') });
    expect(result.message).not.toContain('private test-key');
  });

  it.each([
    {}, { model: 'x', choices: [] }, { model: 'x', choices: [{ message: { content: 'OK' } }] },
    { model: 'x', choices: [{ message: { role: 'assistant', content: 1 } }] },
    { model: '', choices: [{ message: { role: 'assistant', content: 'OK' } }] },
    { model: 'bad model', choices: [{ message: { role: 'assistant', content: 'OK' } }] }
  ])('rejects non-Chat-Completions payload %j', async payload => {
    fetchMock.mockResolvedValue(json(payload));
    await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('Chat Completions') });
  });

  it('explains bad JSON, wrong content type, oversized bodies, redirects and network failures', async () => {
    const redirect = completion();
    Object.defineProperty(redirect, 'redirected', { value: true });
    const changedURL = completion();
    Object.defineProperty(changedURL, 'url', { value: 'https://elsewhere.test/chat/completions' });
    for (const response of [new Response('not json', { headers: { 'content-type': 'application/json' } }), new Response('<html/>'), json('x'.repeat(32_769))]) {
      fetchMock.mockResolvedValueOnce(response);
      await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: false, message: expect.stringContaining('Chat Completions') });
    }
    fetchMock.mockResolvedValueOnce(redirect).mockResolvedValueOnce(changedURL).mockRejectedValueOnce(new Error('private test-key'));
    for (let i = 0; i < 3; i++) {
      await expect(client.probeModel(saved)).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/连不上|连接/) });
    }
  });

  it('times out even if fetch ignores abort', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const pending = client.probeModel(saved);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ ok: false, message: expect.stringContaining('超时') });
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out while the response body is stalled, even with an exact-size header', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ cancel }), {
      headers: { 'content-type': 'application/json', 'content-length': '32768' }
    }));
    const pending = client.probeModel(saved);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(pending).resolves.toMatchObject({ ok: false, message: expect.stringContaining('超时') });
    expect(cancel).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

const catalog = {
  provider: {
    id: 'provider', name: 'Provider', api: 'https://api.test/v1', env: ['unused'],
    models: {
      old: { id: 'old', name: 'Old', release_date: '2024-01-01' },
      newest: { id: 'newest', name: 'Newest', release_date: '2026-12-01', reasoning: true, tool_call: true,
        limit: { context: 128000, output: 4096 }, cost: { input: 0, output: 2 }, description: 'unused' },
      undated: { id: 'undated' },
      partial: { id: 'partial', name: 'Partial', release_date: '2025-11' },
      boundary: { id: 'a'.repeat(200) },
      bad1: { id: '' }, bad2: { id: 'bad name' }, bad3: { id: 'bad\u200bname' }, bad4: { id: 'a'.repeat(201) },
      bad5: { name: 'missing id' }, bad6: null
    }
  },
  missingApi: { id: 'no-api', name: 'No API', models: {} },
  missingModels: { id: 'no-models', name: 'No Models' },
  missingId: { name: 'No ID', models: {} },
  badModels: { id: 'bad', name: 'Bad', models: [] },
  missingName: { id: 'fallback', models: { one: { id: 'one', limit: { context: -1, output: '3' }, cost: { input: -1 }, release_date: 'bad' } } }
};

describe('client.loadCatalog', () => {
  it('projects the real models.dev shape, filters invalid IDs, orders dates and keeps optional fields optional', async () => {
    fetchMock.mockResolvedValue(json(catalog));
    const providers = await client.loadCatalog();
    expect(providers).toEqual([
      { id: 'provider', name: 'Provider', api: 'https://api.test/v1', models: [
        { id: 'newest', name: 'Newest', releaseDate: '2026-12-01', reasoning: true, toolCall: true, context: 128000, output: 4096, inputCost: 0, outputCost: 2 },
        { id: 'partial', name: 'Partial', releaseDate: '2025-11', reasoning: false, toolCall: false },
        { id: 'old', name: 'Old', releaseDate: '2024-01-01', reasoning: false, toolCall: false },
        { id: 'undated', name: 'undated', reasoning: false, toolCall: false },
        { id: 'a'.repeat(200), name: 'a'.repeat(200), reasoning: false, toolCall: false }
      ] },
      { id: 'no-api', name: 'No API', models: [] },
      { id: 'fallback', name: 'fallback', models: [{ id: 'one', name: 'one', reasoning: false, toolCall: false }] }
    ]);
    expect(fetchMock).toHaveBeenCalledWith('https://models.dev/api.json', expect.objectContaining({ credentials: 'omit' }));
    expect(permissions.request).not.toHaveBeenCalled();
    expect(permissions.contains).not.toHaveBeenCalled();
    expect(permissions.getAll).not.toHaveBeenCalled();
  });

  it('shares the in-flight and fulfilled request within one page session', async () => {
    fetchMock.mockResolvedValue(json(catalog));
    const first = client.loadCatalog();
    const second = client.loadCatalog();
    expect(await first).toBe(await second);
    expect(await client.loadCatalog()).toBe(await first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['network', 'http', 'json', 'shape', 'array'])('reports Chinese %s errors and allows retry', async failure => {
    if (failure === 'network') fetchMock.mockRejectedValueOnce(new Error('private details'));
    else fetchMock.mockResolvedValueOnce(failure === 'http' ? json({}, 503)
      : failure === 'json' ? new Response('{', { headers: { 'content-type': 'application/json' } })
        : json(failure === 'array' ? [] : null));
    await expect(client.loadCatalog()).rejects.toThrow(/目录.*失败/);
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(client.loadCatalog()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it('rejects an oversized catalog body and clears the failed cache', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x'.repeat(16 * 1024 * 1024 + 1), {
      headers: { 'content-type': 'application/json' }
    }));
    await expect(client.loadCatalog()).rejects.toThrow(/目录.*失败/);
    fetchMock.mockResolvedValueOnce(json({}));
    await client.loadCatalog();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses a Chinese timeout error and allows retry after the timeout', async () => {
    vi.useFakeTimers();
    let resolveStalled: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveStalled = resolve; }));
    const pending = expect(client.loadCatalog()).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    resolveStalled?.(json({}));
    vi.useRealTimers();
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(client.loadCatalog()).resolves.toEqual([]);
  });
});

describe('client.matchProvider', () => {
  const providers: CatalogProvider[] = [
    { id: 'root', name: 'Root', api: 'https://api.test', models: [] },
    { id: 'v1', name: 'V1', api: 'https://api.test/v1', models: [] },
    { id: 'deep', name: 'Deep', api: 'https://api.test/v1/project', models: [] },
    { id: 'bad', name: 'Bad', api: 'not a URL', models: [] },
    { id: 'missing', name: 'Missing', models: [] },
    { id: 'prefix', name: 'Prefix', api: 'https://api.test/v2', models: [] }
  ];
  it('matches host and path, preferring an exact provider path over a longer one', () => {
    expect(client.matchProvider('https://API.test/v1/project/chat/completions', providers)?.id).toBe('deep');
expect(client.matchProvider('https://api.test/v1/chat/completions/', providers)?.id).toBe('v1');
    expect(client.matchProvider('https://api.test/v1', providers)?.id).toBe('v1');
    expect(client.matchProvider('https://api.test', providers)?.id).toBe('root');
    expect(client.matchProvider('https://api.test/other/chat/completions', providers)?.id).toBe('root');
    expect(client.matchProvider('https://api.test:8443/v1/chat/completions', providers)).toBeUndefined();
  });
  it('chooses the longest mutually prefixed provider path', () => {
    const prefixed = [
      { id: 'short', name: 'Short', api: 'https://api.test/v2', models: [] },
      { id: 'long', name: 'Long', api: 'https://api.test/v2api', models: [] }
    ];
    expect(client.matchProvider('https://api.test/v2api/chat/completions', prefixed)?.id).toBe('long');
    expect(client.matchProvider('https://api.test/v2/deeper/chat/completions', prefixed)?.id).toBe('short');
  });
  it.each(['', ' ', 'no URL', 'https://other.test/v1/chat/completions', 'https://api.test.evil/v1/chat/completions', 'https://api.test/chat/completions?key=x'])('does not match invalid or unrelated endpoint %s', endpoint => {
    expect(client.matchProvider(endpoint, providers)).toBeUndefined();
  });
});

describe('client.listEndpointModels', () => {
  it('uses the draft address and key, asks for the origin first and returns sorted distinct valid IDs', async () => {
    fetchMock.mockResolvedValue(json({ data: [
      { id: 'z' }, { id: 'a' }, { id: 'z' }, { id: '' }, { id: 'bad name' }, { id: 'bad\u0000name' },
      { id: 'x'.repeat(201) }, { id: 'x'.repeat(200) }, { name: 'missing id' }, null
    ] }));
    await expect(client.listEndpointModels(saved)).resolves.toEqual(['a', 'x'.repeat(200), 'z']);
    expect(permissions.request).toHaveBeenCalledWith({ origins: ['https://api.example.test/*'] });
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test:8443/v1/models', expect.objectContaining({
      headers: { Authorization: 'Bearer test-key' }, credentials: 'omit', redirect: 'error'
    }));
    expect(privateValues.get).not.toHaveBeenCalled();
    expect(privateValues.put).not.toHaveBeenCalled();
  });

  it('accepts a base address and a draft without a model name', async () => {
    fetchMock.mockResolvedValue(json({ data: [{ id: 'm' }] }));
    await expect(client.listEndpointModels({ endpoint: ' https://api.example.test/v1 ', model: '', apiKey: ' k ' })).resolves.toEqual(['m']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.example.test/v1/models');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: 'Bearer k' });
  });

  it('supports trailing completion slashes and empty keys', async () => {
    fetchMock.mockResolvedValue(json({ data: [] }));
    await expect(client.listEndpointModels({ ...saved, endpoint: `${saved.endpoint}/`, apiKey: '' })).resolves.toEqual([]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.example.test:8443/v1/models');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({});
  });

  it.each([
    { endpoint: '', model: '', apiKey: '' }, { ...saved, endpoint: 'invalid' }, { ...saved, endpoint: 'http://api.example.test/v1' }, { ...saved, apiKey: 'bad key' }
  ])('rejects an invalid draft before asking for permission %j', async value => {
    await expect(client.listEndpointModels(value)).rejects.toThrow(/接口地址|密钥/);
    expect(permissions.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([false, new Error('no gesture')])('stops without fetching when the origin is not granted %j', async answer => {
    if (answer instanceof Error) permissions.request.mockRejectedValue(answer); else permissions.request.mockResolvedValue(false);
    await expect(client.listEndpointModels(saved)).rejects.toThrow('未获准');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 405, 501])('explains rejected or unsupported list HTTP %i', async status => {
    fetchMock.mockResolvedValue(json({}, status));
    await expect(client.listEndpointModels(saved)).rejects.toThrow(status === 401 || status === 403 ? /密钥|权限/ : /不支持.*模型列表/);
  });

  it.each([500, 402, 429])('explains list service failure HTTP %i', async status => {
    fetchMock.mockResolvedValue(json({}, status));
    await expect(client.listEndpointModels(saved)).rejects.toThrow(/服务出错|余额|限流/);
  });

  it.each([{}, { models: ['a'] }, { data: {} }, { data: 'none' }])('rejects unsupported list payload %j', async payload => {
    fetchMock.mockResolvedValue(json(payload));
    await expect(client.listEndpointModels(saved)).rejects.toMatchObject({ message: expect.stringMatching(/不支持|格式|列表/) });
  });

  it('filters a data array with no valid model IDs to an empty list', async () => {
    fetchMock.mockResolvedValue(json({ data: [null, { id: 'bad name' }, { name: 'missing id' }] }));
    await expect(client.listEndpointModels(saved)).resolves.toEqual([]);
  });

  it('explains network failures and redirects without leaking secrets', async () => {
    fetchMock.mockRejectedValue(new Error('test-key'));
    await expect(client.listEndpointModels(saved)).rejects.toThrow('连不上');
    const redirect = json({ data: [] });
    Object.defineProperty(redirect, 'redirected', { value: true });
    fetchMock.mockResolvedValueOnce(redirect);
    await expect(client.listEndpointModels(saved)).rejects.toThrow('重定向');
  });

  it('times out at exactly 10 seconds, including a stalled response body', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ cancel }), { headers: { 'content-type': 'application/json' } }));
    const pending = expect(client.listEndpointModels(saved)).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(cancel).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('client.matchCatalogModel', () => {
  const providers: CatalogProvider[] = [
    { id: 'openai', name: 'OpenAI', api: 'https://api.openai.com/v1', models: [
      { id: 'gpt-4o', name: 'GPT-4o', reasoning: false, toolCall: true, context: 128000, inputCost: 2.5, outputCost: 10, output: 16384 },
      { id: 'gpt-mini', name: 'GPT mini', reasoning: false, toolCall: true }
    ] },
    { id: 'deepseek', name: 'DeepSeek', api: 'https://api.deepseek.com/v1', models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash 1214', reasoning: true, toolCall: true, context: 128000, output: 393216 }
    ] },
    { id: 'openrouter', name: 'OpenRouter', api: 'https://openrouter.ai/api/v1', models: [
      { id: 'openai/gpt-4o', name: 'GPT-4o', reasoning: false, toolCall: true },
      { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', reasoning: true, toolCall: true }
    ] }
  ];

  it('returns the exact catalog entry with its display fields and output limit', () => {
    expect(client.matchCatalogModel('gpt-4o', providers, '')).toEqual({
      provider: 'openai', id: 'gpt-4o', name: 'GPT-4o', reasoning: false, toolCall: true, output: 16384, context: 128000, inputCost: 2.5, outputCost: 10
    });
  });

  it('matches a gateway model name to the official entry', () => {
    expect(client.matchCatalogModel('auto/deepseek-v4.1-flash', providers, '')).toMatchObject({ provider: 'deepseek', id: 'deepseek-flash' });
  });

  it('prefers the entry of the provider the endpoint belongs to', () => {
    expect(client.matchCatalogModel('deepseek-v4.1-flash', providers, 'https://openrouter.ai/api/v1')).toMatchObject({ provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash' });
    expect(client.matchCatalogModel('openai/gpt-4o', providers, 'https://openrouter.ai/api/v1')).toMatchObject({ provider: 'openrouter', id: 'openai/gpt-4o' });
  });

  it.each(['', 'my-local-model', 'gpt-4'])('returns nothing for %s', model => {
    expect(client.matchCatalogModel(model, providers, '')).toBeUndefined();
  });
});

describe('client.saveModel catalog match', () => {
  const catalog = { provider: 'deepseek', id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', reasoning: true, toolCall: true, context: 128000, output: 393216 };

  it('keeps a valid match with the saved model and reads it back', async () => {
    await client.saveModel({ ...saved, catalog });
    expect(privateValues.put).toHaveBeenCalledWith({ ...saved, catalog }, 'model');
    await expect(client.getSettings()).resolves.toMatchObject({ model: { ...saved, catalog } });
  });

  it('drops a match with missing identity fields', async () => {
    await client.saveModel({ ...saved, catalog: { provider: 'deepseek' } as never });
    expect(privateValues.put).toHaveBeenCalledWith(saved, 'model');
  });

  it('drops out-of-range numbers from the match', async () => {
    await client.saveModel({ ...saved, catalog: { ...catalog, output: -1, inputCost: Number.NaN } });
    expect(privateValues.put).toHaveBeenCalledWith({ ...saved, catalog: {
      provider: catalog.provider, id: catalog.id, name: catalog.name, reasoning: true, toolCall: true, context: 128000
    } }, 'model');
  });

  it('drops the match when the model name is cleared', async () => {
    await client.saveModel({ endpoint: '', model: '', apiKey: '', catalog });
    expect(privateValues.delete).toHaveBeenCalledWith('model');
    expect(privateValues.put).not.toHaveBeenCalled();
  });
});
describe('client.releaseUnusedModelOrigins and saveModel cleanup', () => {
  const origins = ['http://*/*', 'https://*/*', 'https://api.example.test/*', 'https://draft.test/*', 'http://localhost/*'];
  it('preserves both broad grants and the saved model origin, removing all other actual origins', async () => {
    permissions.getAll.mockResolvedValue({ origins });
    await client.releaseUnusedModelOrigins();
    expect(permissions.remove).toHaveBeenCalledWith({ origins: ['https://draft.test/*', 'http://localhost/*'] });
    expect(permissions.request).not.toHaveBeenCalled();
  });
  it('cleans narrow grants with no model configured, preserving either broad grant independently', async () => {
    vi.mocked(privateValues.get).mockResolvedValue(undefined);
    permissions.getAll.mockResolvedValue({ origins: origins.slice(1) });
    await client.releaseUnusedModelOrigins();
    expect(permissions.remove).toHaveBeenCalledWith({ origins: origins.slice(2) });
  });
  it('does nothing for an invalid saved address or absent origins', async () => {
    vi.mocked(privateValues.get).mockResolvedValue({ ...saved, endpoint: 'invalid' });
    await client.releaseUnusedModelOrigins();
    expect(permissions.getAll).not.toHaveBeenCalled();
    vi.mocked(privateValues.get).mockResolvedValue(saved);
    permissions.getAll.mockResolvedValue({});
    await client.releaseUnusedModelOrigins();
    expect(permissions.remove).not.toHaveBeenCalled();
  });
  it('cleans after every successful save and deletion, including temporary test origins', async () => {
    permissions.getAll.mockResolvedValue({ origins });
    await client.saveModel({ ...saved, model: 'updated' });
    expect(permissions.remove).toHaveBeenLastCalledWith({ origins: ['https://draft.test/*', 'http://localhost/*'] });
    await client.saveModel(empty);
    expect(permissions.remove).toHaveBeenLastCalledWith({ origins: origins.slice(2) });
    expect(permissions.getAll).toHaveBeenCalledTimes(2);
  });
  it('does not clean up after a rejected save or failed persistence', async () => {
    permissions.request.mockResolvedValueOnce(false);
    await expect(client.saveModel(saved)).rejects.toThrow();
    permissions.request.mockResolvedValue(true);
    vi.mocked(privateValues.put).mockImplementationOnce(() => Dexie.Promise.reject(new Error('disk full')));
    await expect(client.saveModel(saved)).rejects.toThrow('disk full');
    expect(permissions.getAll).not.toHaveBeenCalled();
    expect(permissions.remove).not.toHaveBeenCalled();
  });
  it('keeps a saved configuration successful when best-effort cleanup fails', async () => {
    permissions.getAll.mockRejectedValue(new Error('cleanup unavailable'));
    await expect(client.saveModel({ ...saved, model: 'updated' })).resolves.toBeUndefined();
    expect(privateValues.put).toHaveBeenCalledWith({ ...saved, model: 'updated' }, 'model');
  });
});

describe('client.readShortcuts', () => {
  it('returns effective bindings by command name, ignoring unrelated commands', async () => {
    commands.getAll.mockResolvedValue([
      { name: 'other', shortcut: 'Alt+O' }, { name: 'save-current-page', shortcut: 'Ctrl+Shift+S' },
      { name: '_execute_action', shortcut: 'Alt+P' }, { name: 'open-search', shortcut: 'Alt+Shift+K' }
    ]);
    await expect(client.readShortcuts()).resolves.toEqual({ popup: 'Alt+Shift+K', save: 'Ctrl+Shift+S' });
  });
  it('returns empty strings for missing commands or unbound shortcuts', async () => {
    await expect(client.readShortcuts()).resolves.toEqual({ popup: '', save: '' });
    commands.getAll.mockResolvedValue([{ name: '_execute_action' }, { name: 'save-current-page', shortcut: '' }]);
    await expect(client.readShortcuts()).resolves.toEqual({ popup: '', save: '' });
  });
  it('propagates command API failure rather than inventing bindings', async () => {
    commands.getAll.mockRejectedValue(new Error('commands unavailable'));
    await expect(client.readShortcuts()).rejects.toThrow('commands unavailable');
  });
});
