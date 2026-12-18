// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { privateValues } from '../../src/recall/private-store';
import { clearLegacyAlarms, cleanupLegacyPermissions } from '../../src/recall/upgrade';

const broadOrigins = ['http://*/*', 'https://*/*'];
const modelOrigin = 'https://model.test/*';

afterEach(async () => {
  await privateValues.clear();
  vi.unstubAllGlobals();
});

function setup(initialOrigins = [...broadOrigins, modelOrigin]) {
  const granted = new Set(initialOrigins);
  const getAll = vi.fn(() => Promise.resolve({ origins: [...granted] }));
  const remove = vi.fn(async ({ origins }: chrome.permissions.Permissions) => {
    for (const origin of origins ?? []) granted.delete(origin);
    return true;
  });
  const request = vi.fn();
  const clear = vi.fn<(name: string) => Promise<boolean>>().mockResolvedValue(true);
  const values: Record<string, unknown> = {};
  const session = { get: async () => values, set: async (patch: object) => Object.assign(values, patch) };
  vi.stubGlobal('chrome', { permissions: { getAll, remove, request }, alarms: { clear }, storage: { session } });
  return { granted, getAll, remove, request, clear };
}

it('removes inherited broad access without an old library and retains independent model access', async () => {
  const { getAll, remove, request } = setup();
  await cleanupLegacyPermissions();
  expect(remove.mock.calls).toEqual([[{ origins: broadOrigins }]]);
  expect(await getAll()).toEqual({ origins: [modelOrigin] });
  expect(request).not.toHaveBeenCalled();
});

it('preserves broad access and stored settings when the user already enabled summaries', async () => {
  const { remove } = setup();
  const settings = { enabled: true, excludedDomains: ['private.test'], revision: 2 };
  await privateValues.put(settings, 'summary-settings');
  await cleanupLegacyPermissions();
  expect(remove).not.toHaveBeenCalled();
  expect(await privateValues.get('summary-settings')).toEqual(settings);
});

it('never removes origins granted after the startup snapshot or on a same-version wake', async () => {
  const { granted, remove } = setup([broadOrigins[0]!, modelOrigin]);
  const cleanup = cleanupLegacyPermissions();
  granted.add(broadOrigins[1]!);
  await cleanup;
  expect(remove.mock.calls).toEqual([[{ origins: [broadOrigins[0]] }]]);
  granted.add(broadOrigins[0]!);
  await cleanupLegacyPermissions();
  expect(remove).toHaveBeenCalledTimes(1);
  expect([...granted]).toEqual(expect.arrayContaining(broadOrigins));
});

it('checks inherited access again after a downgrade and a new browser session', async () => {
  setup([]);
  await cleanupLegacyPermissions();
  const { remove } = setup();
  await cleanupLegacyPermissions();
  expect(remove).toHaveBeenCalledWith({ origins: broadOrigins });
});

it('retries failed removal without recording it as complete', async () => {
  const { getAll, remove } = setup();
  remove.mockResolvedValueOnce(false);
  await expect(cleanupLegacyPermissions()).rejects.toThrow('无法移除旧版网页访问授权');
  await cleanupLegacyPermissions();
  expect(await getAll()).toEqual({ origins: [modelOrigin] });
});

it('clears only retired task alarms', async () => {
  const { clear } = setup();
  await clearLegacyAlarms();
  expect(clear.mock.calls.map(([name]) => name)).toEqual([
    'siftmark-task-wake', 'siftmark-external-reconnect', 'siftmark-recycle-purge',
    'siftmark-health-scan', 'siftmark-sleep-review', 'siftmark-updates'
  ]);
});
