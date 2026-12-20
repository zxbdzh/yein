import { liveQuery } from 'dexie';
import type { CatalogMatch, CatalogProvider, KnownModel, ModelProbe, ModelSettings } from './types';
import { watchLibrary } from './library';
import { OPEN_SEARCH_COMMAND, SAVE_CURRENT_PAGE_COMMAND } from '../platform/chrome/commands';
import { modelConfigured } from './settings';
import { endpointFor, modelOrigin, responsePayload, responseText } from './model';
import { getSummaries } from './summaries';
import type { Library, PopupState } from './types';

export { openPage } from './library';
export { expandLocal, search } from './search';
export { expandModel, getSettings, releaseUnusedModelOrigins, saveModel, saveSummary, setHistory } from './settings';
export { clearSummaries } from './summaries';

export async function openSettings(): Promise<void> {
  await chrome.runtime.openOptionsPage();
}

export async function openShortcuts(): Promise<void> {
  await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
}

export function watchPopup(emit: (state: PopupState) => void): () => void {
  let library: Library | undefined;
  let shortcut = '';
  let saveShortcut = '';
  let configured = false;
  let summaries: Record<string, string> = {};
  let summarySubscription: { unsubscribe(): void } | undefined;

  function publish() {
    if (!library) return;
    // 每次都从最新来源重建，避免把失去授权的内容留在同网址的书签上。
    const pages = library.pages.map(page => {
      const description = page.history && library?.historyEnabled && summaries[page.url];
      return description ? { ...page, description } : page;
    });
    emit({ ...library, pages, shortcut, saveShortcut, modelConfigured: configured });
  }

  const stop = watchLibrary(next => {
    const changed = library?.historyEnabled !== next.historyEnabled;
    library = next;
    if (changed) {
      summarySubscription?.unsubscribe();
      summaries = {};
      if (next.historyEnabled) {
        summarySubscription = liveQuery(getSummaries).subscribe({
          next(values) {
            summaries = values;
            publish();
          },
          error() {
            summaries = {};
            publish();
          }
        });
      }
    }
    publish();
  });

  void readShortcuts().then(commands => {
    shortcut = commands.popup;
    saveShortcut = commands.save;
    publish();
  }).catch(() => { /* 未能确认按键时显示设置入口。 */ });
  const modelSubscription = liveQuery(modelConfigured).subscribe({
    next(enabled) {
      configured = enabled;
      publish();
    },
    error() {
      configured = false;
      publish();
    }
  });
  return () => {
    library = undefined;
    summarySubscription?.unsubscribe();
    modelSubscription.unsubscribe();
    stop();
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function modelName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\s\p{C}]/u.test(value);
}

async function settingsRequest<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (response: Response, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('请求超时，请检查网络或稍后重试')), { once: true });
    timer = setTimeout(() => controller.abort(), timeoutMs);
  });
  const request = async () => {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal
      });
    } catch {
      throw new Error('连不上服务，请检查网络和接口地址后重试');
    }
    if (response.redirected || (response.url && response.url !== url)) {
      throw new Error('连接发生重定向，请填写服务最终的接口地址');
    }
    return read(response, controller.signal);
  };
  try {
    return await Promise.race([request(), cancelled]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function readJSON(response: Response, signal: AbortSignal, message: string, maxBytes = 32_768): Promise<unknown> {
  try {
    if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) throw new Error();
    return await responsePayload(response, signal, maxBytes);
  } catch {
    throw new Error(message);
  }
}

async function checkModelResponse(response: Response, signal: AbortSignal): Promise<void> {
  if (response.ok) return;
  let message: string;
  switch (response.status) {
    case 401:
    case 403: message = '密钥无效或没有权限，请检查密钥及模型访问权限'; break;
    case 402: message = '账户余额不足，请充值后重试'; break;
    case 429: message = '接口限流或额度用尽，请稍后重试或检查账户额度'; break;
    case 404: {
      let body = '';
      try { body = await responseText(response, signal); } catch { /* 没有可用正文时按地址不存在处理。 */ }
      message = /model[_ -](?:not[_ -]found|not[_ -]exist)|model.{0,160}(?:not.{0,10}(?:exist|found)|unknown|unavailable)|(?:unknown|invalid|no such) model|模型.{0,40}(?:不存在|未找到|不可用)/iu.test(body)
        ? '模型名称不存在，请检查或重新识别模型名称'
        : '接口地址不存在，请检查接口地址（填到 /v1 即可）';
      break;
    }
    default: message = response.status >= 500
      ? '模型服务出错，请稍后重试或联系服务商'
      : `接口拒绝请求（HTTP ${response.status}），请检查地址、模型名称和密钥`;
  }
  throw new Error(message);
}

export async function probeModel(input: ModelSettings): Promise<ModelProbe> {
  const started = Date.now();
  const failure = (message: string): ModelProbe => ({ ok: false, message, ms: Math.max(0, Date.now() - started) });
  if (typeof input?.model !== 'string' || !input.model.trim()) return failure('请先填写或识别模型名称');
  let endpoint: URL;
  try {
    endpoint = endpointFor(input);
  } catch (error) {
    return failure(error instanceof Error && error.message === '模型参数无效'
      ? '模型名称或密钥格式不正确，请检查空白字符和长度'
      : '接口地址不合法，请填写 HTTPS 地址（本机可用 HTTP），填到 /v1 即可');
  }
  // 必须先在点击事件中申请授权，不能等待存储或其他异步操作。
  try {
    if (!await chrome.permissions.request({ origins: [modelOrigin(input)] })) {
      return failure('未获准访问模型所在的网站，未发送测试请求');
    }
  } catch {
    return failure('未获准访问模型所在的网站，未发送测试请求');
  }
  try {
    const servedModel = await settingsRequest(endpoint.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}) },
      body: JSON.stringify({ model: input.model, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 16, stream: false })
    }, 15_000, async (response, signal) => {
      await checkModelResponse(response, signal);
      const message = '返回格式不是 Chat Completions，请检查接口地址是否兼容';
      const payload = await readJSON(response, signal, message);
      if (!record(payload) || !modelName(payload.model) || !Array.isArray(payload.choices) || payload.choices.length !== 1) throw new Error(message);
      const choice: unknown = payload.choices[0];
      if (!record(choice) || !record(choice.message) || choice.message.role !== 'assistant'
        || typeof choice.message.content !== 'string') throw new Error(message);
      return payload.model;
    });
    const ms = Math.max(0, Date.now() - started);
    return { ok: true, message: `连接成功，用时 ${ms} 毫秒`, ms, servedModel };
  } catch (error) {
    return failure(error instanceof Error ? error.message : '未能完成连接测试，请检查设置后重试');
  }
}

let catalogPromise: Promise<CatalogProvider[]> | undefined;

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseCatalog(payload: unknown): CatalogProvider[] {
  if (!record(payload)) throw new Error('目录格式不正确');
  const providers: CatalogProvider[] = [];
  for (const provider of Object.values(payload)) {
    if (!record(provider) || !modelName(provider.id) || !record(provider.models)) continue;
    const models: KnownModel[] = [];
    for (const model of Object.values(provider.models)) {
      if (!record(model) || !modelName(model.id)) continue;
      const known: KnownModel = {
        id: model.id, name: typeof model.name === 'string' && model.name.trim() ? model.name : model.id,
        reasoning: model.reasoning === true, toolCall: model.tool_call === true
      };
      if (record(model.limit)) {
        if (nonnegative(model.limit.context)) known.context = model.limit.context;
        if (nonnegative(model.limit.output)) known.output = model.limit.output;
      }
      if (record(model.cost)) {
        if (nonnegative(model.cost.input)) known.inputCost = model.cost.input;
        if (nonnegative(model.cost.output)) known.outputCost = model.cost.output;
      }
      if (typeof model.release_date === 'string' && /^\d{4}-\d{2}(?:-\d{2})?$/u.test(model.release_date)) known.releaseDate = model.release_date;
      models.push(known);
    }
    models.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''));
    providers.push({
      id: provider.id, name: typeof provider.name === 'string' && provider.name.trim() ? provider.name : provider.id,
      ...(typeof provider.api === 'string' && provider.api ? { api: provider.api } : {}), models
    });
  }
  return providers;
}

export function loadCatalog(): Promise<CatalogProvider[]> {
  catalogPromise ??= settingsRequest('https://models.dev/api.json', {}, 15_000, async (response, signal) => {
    if (!response.ok) throw new Error(`服务返回 HTTP ${response.status}`);
    return parseCatalog(await readJSON(response, signal, '目录格式不正确', 16 * 1024 * 1024));
  }).catch((error: unknown) => {
    catalogPromise = undefined;
    throw new Error(`读取模型目录失败：${error instanceof Error ? error.message : '请稍后重试'}`);
  });
  return catalogPromise;
}

export function matchProvider(endpoint: string, providers: CatalogProvider[]): CatalogProvider | undefined {
  let root: URL;
  try { root = endpointFor({ endpoint, model: 'match', apiKey: '' }); } catch { return undefined; }
  const path = root.pathname.replace(/\/chat\/completions\/?$/u, '').replace(/\/$/u, '');
  let matched: CatalogProvider | undefined;
  let best = 0;
  let bestLength = -1;
  for (const provider of providers) {
    if (!provider.api) continue;
    let api: URL;
    try { api = new URL(provider.api); } catch { continue; }
    if (!['https:', 'http:'].includes(api.protocol) || api.host !== root.host) continue;
    const apiPath = api.pathname.replace(/\/$/u, '');
    // 接口正好等于服务商根地址最可信，其次是接口落在服务商根地址之下；同一类里取更具体的路径。
    const score = apiPath === path ? 2 : path.startsWith(apiPath ? apiPath + '/' : '/') ? 1 : 0;
    if (score > 0 && (score > best || (score === best && apiPath.length > bestLength))) {
      matched = provider;
      best = score;
      bestLength = apiPath.length;
    }
  }
  return matched;
}
/** 记下选定的 models.dev 条目，只留展示和输出上限需要的字段。 */
export function catalogMatch(provider: CatalogProvider, model: KnownModel): CatalogMatch {
  const { id, name, reasoning, toolCall, output, context, inputCost, outputCost } = model;
  return {
    provider: provider.id, id, name, reasoning, toolCall,
    ...(output === undefined ? {} : { output }), ...(context === undefined ? {} : { context }),
    ...(inputCost === undefined ? {} : { inputCost }), ...(outputCost === undefined ? {} : { outputCost })
  };
}

const normalize = (text: string) => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');

/** 选了接口里的模型后，在目录里找对应条目：id 相同最可信，其次看名称或 id 是否互相包含。 */
export function matchCatalogModel(model: string, providers: CatalogProvider[], endpoint: string): CatalogMatch | undefined {
  const full = normalize(model);
  const bare = normalize(model.split('/').at(-1) ?? '');
  if (!bare) return undefined;
  const preferred = matchProvider(endpoint, providers)?.id;
  let best: { score: number; provider: CatalogProvider; model: KnownModel } | undefined;
  for (const provider of providers) {
    const official = normalize(provider.id);
    for (const known of provider.models) {
      const id = normalize(known.id);
      const name = normalize(known.name);
      let score = 0;
      if (id === full || id === bare) score = 3;
      else if (bare.length >= 6 && (id.includes(bare) || name.includes(bare) || (id.length >= 6 && bare.includes(id)))) score = 1;
      if (!score) continue;
      if (provider.id === preferred) score += 2;
      if (id.startsWith(official)) score += 1;
      if (!best || score > best.score) best = { score, provider, model: known };
    }
  }
  return best ? catalogMatch(best.provider, best.model) : undefined;
}

export async function listEndpointModels(input: ModelSettings): Promise<string[]> {
  const settings = { endpoint: input.endpoint.trim(), apiKey: input.apiKey.trim(), model: input.model.trim() || '待选择' };
  let endpoint: URL;
  try { endpoint = endpointFor(settings); } catch { throw new Error('请先填写正确的接口地址和密钥'); }
  // 必须先在点击事件中申请授权，不能等待存储或其他异步操作。
  const granted = await chrome.permissions.request({ origins: [modelOrigin(settings)] }).catch(() => false);
  if (!granted) throw new Error('未获准访问模型所在的网站，未读取模型列表');
  endpoint.pathname = endpoint.pathname.replace(/\/chat\/completions\/?$/u, '/models');
  return settingsRequest(endpoint.href, {
    headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}
  }, 10_000, async (response, signal) => {
    if ([404, 405, 501].includes(response.status)) throw new Error('接口不支持读取模型列表，可改用 models.dev 目录或手动填写');
    await checkModelResponse(response, signal);
    const payload = await readJSON(response, signal, '模型列表返回格式不正确，接口可能不支持读取模型列表', 4 * 1024 * 1024);
    if (!record(payload) || !Array.isArray(payload.data)) throw new Error('接口不支持标准模型列表，请使用目录或手动填写');
    return [...new Set(payload.data.flatMap((model: unknown) => record(model) && modelName(model.id) ? [model.id] : []))].sort();
  });
}

export async function readShortcuts(): Promise<{ popup: string; save: string }> {
  const commands = await chrome.commands.getAll();
  return {
    // 升级后浏览器可能只保留原来分配给工具栏动作的自定义键。
    popup: commands.find(command => command.name === OPEN_SEARCH_COMMAND)?.shortcut
      || commands.find(command => command.name === '_execute_action')?.shortcut || '',
    save: commands.find(command => command.name === SAVE_CURRENT_PAGE_COMMAND)?.shortcut || ''
  };
}

export type { CatalogProvider, KnownModel, ModelProbe };
