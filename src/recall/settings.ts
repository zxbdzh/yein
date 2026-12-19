import { modelOrigin, requestTerms } from './model';
import { getSummarySettings, saveSummarySettings } from './summaries';
import { pageAccess, releasePageAccess } from './page-access';
import { privateValues } from './private-store';
import type { CatalogMatch, ModelSettings, SummarySettings } from './types';

const modelKey = 'model';
const historyAccess = { permissions: ['history'] };

/** 只接受目录里的字符串和正数，其余字段一律丢弃，存坏的值不能让模型请求出错。 */
function cleanCatalog(value: unknown): CatalogMatch | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { provider, id, name, reasoning, toolCall, output, context, inputCost, outputCost } = value as Record<string, unknown>;
  if (typeof provider !== 'string' || !provider || provider.length > 100
    || typeof id !== 'string' || !id || id.length > 200
    || typeof name !== 'string' || !name || name.length > 200) return undefined;
  const amount = (input: unknown, max: number, min = 1) =>
    typeof input === 'number' && Number.isFinite(input) && input >= min && input <= max ? input : undefined;
  const entry: CatalogMatch = { provider, id, name, reasoning: reasoning === true, toolCall: toolCall === true };
  const limits = { output, context };
  const costs = { inputCost, outputCost };
  for (const [key, input] of Object.entries(limits)) {
    const amountValue = amount(input, 1e9);
    if (amountValue !== undefined) entry[key as 'output' | 'context'] = amountValue;
  }
  for (const [key, input] of Object.entries(costs)) {
    const amountValue = amount(input, 1e6, 0);
    if (amountValue !== undefined) entry[key as 'inputCost' | 'outputCost'] = amountValue;
  }
  return entry;
}

export async function readModel(): Promise<ModelSettings> {
  const stored = await privateValues.get(modelKey);
  if (stored && typeof stored === 'object' && 'endpoint' in stored && 'model' in stored && 'apiKey' in stored) {
    const { endpoint, model, apiKey } = stored;
    if (typeof endpoint === 'string' && typeof model === 'string' && typeof apiKey === 'string') {
      const catalog = model ? cleanCatalog('catalog' in stored ? stored.catalog : undefined) : undefined;
      return { endpoint, model, apiKey, ...('classify' in stored && stored.classify === true ? { classify: true } : {}), ...(catalog ? { catalog } : {}) };
    }
  }
  return { endpoint: '', model: '', apiKey: '' };
}

export async function getSettings() {
  const [historyEnabled, summary, model] = await Promise.all([
    chrome.permissions.contains(historyAccess), getSummarySettings(), readModel()
  ]);
  // 站点授权可被浏览器单独收回；保存过配置不代表还能发请求。
  let modelAuthorized = false;
  if (model.endpoint && model.model) {
    try {
      modelAuthorized = await chrome.permissions.contains({ origins: [modelOrigin(model)] });
    } catch { /* 旧配置无效时仍让用户编辑，不能阻塞其他分区。 */ }
  }
  return { historyEnabled, summary, model, modelAuthorized };
}

export async function setHistory(enabled: boolean): Promise<boolean> {
  if (enabled) return chrome.permissions.request(historyAccess);
  await chrome.permissions.remove(historyAccess);
  if (await chrome.permissions.contains(historyAccess)) return true;
  // 已存的简述依赖历史删除事件，失去权限后不能再保留。
  const settings = await getSummarySettings();
  await saveSummarySettings({ ...settings, enabled: false });
  await releasePageAccess();
  return false;
}

export async function saveSummary(settings: SummarySettings): Promise<void> {
  // 先在点击事件中直接申请，避免等待其他异步操作后失去用户手势。
  if (settings.enabled && !await chrome.permissions.request({ ...historyAccess, ...pageAccess })) {
    throw new Error('未获准读取历史和网页，无法开启本机简述。');
  }
  try {
    await saveSummarySettings(settings);
  } catch (error) {
    if (!(await getSummarySettings()).enabled) await releasePageAccess();
    throw error;
  }
  if (!settings.enabled) await releasePageAccess();
}

export async function saveModel(input: ModelSettings): Promise<void> {
  const settings: ModelSettings = { endpoint: input.endpoint.trim(), model: input.model.trim(), apiKey: input.apiKey.trim() };
  if (input.classify === true) settings.classify = true;
  const catalog = cleanCatalog(input.catalog);
  if (catalog && settings.model) settings.catalog = catalog;
  const next = Object.values(settings).some(Boolean) ? modelOrigin(settings) : '';
  if (next && !await chrome.permissions.request({ origins: [next] })) {
    throw new Error('未获准访问模型所在的网站，原配置已保留。');
  }
  if (next) await privateValues.put(settings, modelKey);
  else await privateValues.delete(modelKey);
  try {
    await releaseUnusedModelOrigins();
  } catch { /* 授权清理失败不能把已保存的配置报告为保存失败。 */ }
}

export async function releaseUnusedModelOrigins(): Promise<void> {
  const settings = await readModel();
  let current = '';
  if (settings.endpoint || settings.model || settings.apiKey) {
    try { current = modelOrigin(settings); } catch { return; }
  }
  const { origins = [] } = await chrome.permissions.getAll();
  const unused = origins.filter(origin => !pageAccess.origins.includes(origin) && origin !== current);
  if (unused.length) await chrome.permissions.remove({ origins: unused });
}

export async function modelConfigured(): Promise<boolean> {
  const model = await readModel();
  return Boolean(model.endpoint && model.model);
}

export async function expandModel(query: string, signal?: AbortSignal): Promise<string[]> {
  if (!query.trim()) return [];
  const settings = await readModel();
  const origin = modelOrigin(settings);
  if (!await chrome.permissions.contains({ origins: [origin] })) {
    throw new DOMException('未授权访问模型网站', 'NotAllowedError');
  }
  signal?.throwIfAborted();
  const terms = await requestTerms(settings, query, signal);
  // 请求途中可在浏览器里撤回站点授权，旧回复不再应用。
  if (!await chrome.permissions.contains({ origins: [origin] })) {
    throw new DOMException('模型网站授权已收回', 'NotAllowedError');
  }
  return terms;
}
