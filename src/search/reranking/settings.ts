import type { SettingsStorageArea } from '../../settings/settings-repository';

export const RERANK_SETTINGS_KEY = ['siftmark', 'search', 'rerank', 'v1'].join('.');

export interface RerankSettings {
  enabled: boolean;
  endpoint: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  candidateLimit: number;
  allowCandidateContent: boolean;
  externalQueries: boolean;
}

export const DEFAULT_RERANK_SETTINGS: RerankSettings = Object.freeze({
  enabled: false,
  endpoint: '',
  model: '',
  apiKey: '',
  timeoutMs: 3000,
  candidateLimit: 30,
  allowCandidateContent: false,
  externalQueries: false
});

export class ChromeRerankSettingsRepository {
  constructor(private readonly storage: SettingsStorageArea) {}

  async get(): Promise<RerankSettings> {
    const value = (await this.storage.get(RERANK_SETTINGS_KEY))[
      RERANK_SETTINGS_KEY
    ];
    return isRerankSettings(value)
      ? { ...value }
      : { ...DEFAULT_RERANK_SETTINGS };
  }

  async save(settings: RerankSettings): Promise<RerankSettings> {
    if (!isRerankSettings(settings)) {
      throw new Error('Invalid rerank settings');
    }
    const value = { ...settings };
    await this.storage.set({ [RERANK_SETTINGS_KEY]: value });
    return { ...value };
  }
}

function isRerankSettings(value: unknown): value is RerankSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const fields = Object.keys(DEFAULT_RERANK_SETTINGS);
  // 缺失 apiKey 可能来自备份脱敏；不能补空值后意外恢复外发权限。
  if (
    Reflect.ownKeys(record).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(record, field))
  ) {
    return false;
  }
  if (
    typeof record.enabled !== 'boolean' ||
    typeof record.endpoint !== 'string' ||
    typeof record.model !== 'string' ||
    typeof record.apiKey !== 'string' ||
    typeof record.allowCandidateContent !== 'boolean' ||
    typeof record.externalQueries !== 'boolean' ||
    typeof record.timeoutMs !== 'number' ||
    !Number.isInteger(record.timeoutMs) ||
    record.timeoutMs < 500 ||
    record.timeoutMs > 8000 ||
    typeof record.candidateLimit !== 'number' ||
    !Number.isInteger(record.candidateLimit) ||
    record.candidateLimit < 2 ||
    record.candidateLimit > 40
  ) {
    return false;
  }
  if (record.endpoint !== '' && !isEndpoint(record.endpoint)) {
    return false;
  }
  return (
    !record.enabled ||
    (record.endpoint !== '' &&
      record.model.trim() !== '' &&
      record.allowCandidateContent === true)
  );
}

function isEndpoint(value: string): boolean {
  if (
    !/^https?:\/\/[^/?#\s]+(?:[/?]|$)/i.test(value) ||
    /[\s\\#]/.test(value) ||
    /^https?:\/\/[^/?#]*@/i.test(value)
  ) {
    return false;
  }
  try {
    const endpoint = new URL(value);
    return (
      (endpoint.protocol === 'http:' || endpoint.protocol === 'https:') &&
      endpoint.hostname !== '' &&
      endpoint.username === '' &&
      endpoint.password === '' &&
      endpoint.hash === ''
    );
  } catch {
    return false;
  }
}
