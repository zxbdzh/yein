import { modelOrigin, requestTerms } from './model';
import { getSummarySettings, saveSummarySettings } from './summaries';
import { pageAccess, releasePageAccess } from './page-access';
import { privateValues } from './private-store';
import type { ModelSettings, SummarySettings } from './types';

const modelKey = 'model';
const historyAccess = { permissions: ['history'] };

export async function readModel(): Promise<ModelSettings> {
  const stored = await privateValues.get(modelKey);
  if (stored && typeof stored === 'object' && 'endpoint' in stored && 'model' in stored && 'apiKey' in stored) {
    const { endpoint, model, apiKey } = stored;
    if (typeof endpoint === 'string' && typeof model === 'string' && typeof apiKey === 'string') {
      return { endpoint, model, apiKey, ...('classify' in stored && stored.classify === true ? { classify: true } : {}) };
    }
  }
  return { endpoint: '', model: '', apiKey: '' };
}

export async function getSettings() {
  const [historyEnabled, summary, model] = await Promise.all([
    chrome.permissions.contains(historyAccess), getSummarySettings(), readModel()
  ]);
  return { historyEnabled, summary, model };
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
  return requestTerms(settings, query, signal);
}
