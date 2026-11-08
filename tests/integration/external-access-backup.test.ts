// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  createRedactedConfiguration,
  exportEncryptedCompleteConfiguration,
  parseEncryptedCompleteConfiguration
} from '../../src/backup/config-exporter';
import { exportNativeBackup } from '../../src/backup/native-exporter';
import { readBlobBytes } from '../../src/backup/blob';
import { EXTERNAL_SETTINGS_KEY } from '../../src/external/contracts';
import { KNOWLEDGE_SETTINGS_KEY, DEFAULT_KNOWLEDGE_SETTINGS } from '../../src/knowledge/settings';
import { ChromeRerankSettingsRepository, DEFAULT_RERANK_SETTINGS, RERANK_SETTINGS_KEY } from '../../src/search/reranking/settings';

describe('external authorization backup isolation', () => {
  it('does not carry body collection or model-content permission into another installation', async () => {
    const settings = { [KNOWLEDGE_SETTINGS_KEY]: {
      ...DEFAULT_KNOWLEDGE_SETTINGS, enabled: true, folderIds: ['work'],
      autoCapture: true, allowModelContent: true
    } };
    const native = await exportNativeBackup({ nodes: [], metadata: new Map(), settings, appVersion: 'test' });
    expect(native.data.settings).not.toHaveProperty(KNOWLEDGE_SETTINGS_KEY);
    expect(createRedactedConfiguration([], settings).settings).not.toHaveProperty(KNOWLEDGE_SETTINGS_KEY);
    const encrypted = await exportEncryptedCompleteConfiguration({
      profiles: [], settings, nativeBackup: await readBlobBytes(native.zip)
    }, 'test-knowledge-permissions');
    expect((await parseEncryptedCompleteConfiguration(encrypted, 'test-knowledge-permissions')).settings)
      .not.toHaveProperty(KNOWLEDGE_SETTINGS_KEY);
  });

  it('redacts reranking credentials and does not silently enable outbound requests after restoring redacted settings', async () => {
    const settings = {
      [RERANK_SETTINGS_KEY]: {
        ...DEFAULT_RERANK_SETTINGS, enabled: true, allowCandidateContent: true,
        externalQueries: true, endpoint: 'https://rank.example.com/v2/rerank',
        model: 'test-model', apiKey: 'test-only-rerank-key'
      }
    };
    const backup = await exportNativeBackup({
      nodes: [], metadata: new Map(), settings, appVersion: 'test'
    });
    expect(JSON.stringify(backup.data.settings)).not.toContain('test-only-rerank-key');
    const restored = new ChromeRerankSettingsRepository({
      get: async () => backup.data.settings ?? {}, set: async () => undefined
    });
    expect(await restored.get()).toEqual(DEFAULT_RERANK_SETTINGS);

    const encrypted = await exportEncryptedCompleteConfiguration({
      profiles: [], settings, nativeBackup: await readBlobBytes(backup.zip)
    }, 'test-password-for-rerank');
    const decrypted = await parseEncryptedCompleteConfiguration(encrypted, 'test-password-for-rerank');
    expect(decrypted.settings[RERANK_SETTINGS_KEY]).toEqual(settings[RERANK_SETTINGS_KEY]);
  });

  it('omits client authorization from native, redacted and encrypted backups', async () => {
    const appearance = { theme: 'dark' };
    const settings = {
      [EXTERNAL_SETTINGS_KEY]: {
        enabled: true, instanceId: crypto.randomUUID(),
        clients: [{ id: crypto.randomUUID(), tokenHash: 'a'.repeat(64) }]
      },
      'siftmark.settings.appearance.v1': appearance
    };
    const expected = { 'siftmark.settings.appearance.v1': appearance };

    const native = await exportNativeBackup({
      nodes: [], metadata: new Map(), settings, appVersion: 'test'
    });
    expect(native.data.settings).toEqual(expected);
    expect(createRedactedConfiguration([], settings).settings).toEqual(expected);

    const encrypted = await exportEncryptedCompleteConfiguration({
      profiles: [], settings, nativeBackup: await readBlobBytes(native.zip)
    }, 'test-password-for-backup');
    const restored = await parseEncryptedCompleteConfiguration(encrypted, 'test-password-for-backup');
    expect(restored.settings).not.toHaveProperty(EXTERNAL_SETTINGS_KEY);
    expect(restored.settings['siftmark.settings.appearance.v1']).toEqual(appearance);
  });
});
