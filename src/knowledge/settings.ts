import { z } from 'zod';
import type { SettingsStorageArea } from '../settings/settings-repository';

export interface KnowledgeSettings {
  enabled: boolean;
  folderIds: string[];
  autoCapture: boolean;
  allowModelContent: boolean;
  allowRerankContent: boolean;
  maxBytes: number;
  profileId: string;
}

export const KNOWLEDGE_SETTINGS_KEY = ['siftmark', 'knowledge', 'v1'].join('.');

export const DEFAULT_KNOWLEDGE_SETTINGS: KnowledgeSettings = Object.freeze({
  enabled: false,
  folderIds: [],
  autoCapture: false,
  allowModelContent: false,
  allowRerankContent: false,
  maxBytes: 67108864,
  profileId: ''
});

const settingsSchema = z.object({
  enabled: z.boolean(),
  folderIds: z.array(z.string().min(1)).max(100).transform(ids => [...new Set(ids)]),
  autoCapture: z.boolean(),
  allowModelContent: z.boolean(),
  allowRerankContent: z.boolean(),
  maxBytes: z.number().int().min(1048576).max(536870912),
  profileId: z.string().max(256)
}).strict().refine(value => !value.enabled || value.folderIds.length > 0);

export class ChromeKnowledgeSettingsRepository {
  constructor(private readonly storage: SettingsStorageArea) {}

  async get(): Promise<KnowledgeSettings> {
    const stored = (await this.storage.get(KNOWLEDGE_SETTINGS_KEY))[KNOWLEDGE_SETTINGS_KEY];
    const parsed = settingsSchema.safeParse(stored);
    // 配置损坏或带未知字段时关闭采集，不能从不完整授权恢复正文访问。
    return parsed.success ? parsed.data : { ...DEFAULT_KNOWLEDGE_SETTINGS, folderIds: [] };
  }

  async save(settings: KnowledgeSettings): Promise<KnowledgeSettings> {
    const parsed = settingsSchema.safeParse(settings);
    if (!parsed.success) throw new Error('Invalid knowledge settings');
    await this.storage.set({ [KNOWLEDGE_SETTINGS_KEY]: parsed.data });
    return { ...parsed.data, folderIds: [...parsed.data.folderIds] };
  }
}
