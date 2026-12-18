import { pageAccess } from './page-access';
import { readSummarySettings } from './summaries';

const permissionMigrationKey = 'migration:remove-legacy-page-access';
const legacyAlarms = [
  'siftmark-task-wake', 'siftmark-external-reconnect', 'siftmark-recycle-purge',
  'siftmark-health-scan', 'siftmark-sleep-review', 'siftmark-updates'
];

export async function clearLegacyAlarms(): Promise<void> {
  await Promise.all(legacyAlarms.map(name => chrome.alarms.clear(name)));
}

export async function cleanupLegacyPermissions(): Promise<void> {
  // 只处理启动时已有的通配授权，不把随后新授予的网站权限算作旧授权。
  const { origins = [] } = await chrome.permissions.getAll();
  // 回退旧版后可能重新带回通配授权。只跳过同一会话内后台的重复唤醒。
  if ((await chrome.storage.session.get(permissionMigrationKey))[permissionMigrationKey]) return;
  const inherited = pageAccess.origins.filter(origin => origins.includes(origin));
  if (inherited.length && !(await readSummarySettings()).enabled) {
    await chrome.permissions.remove({ origins: inherited });
    const remaining = (await chrome.permissions.getAll()).origins ?? [];
    if (inherited.some(origin => remaining.includes(origin))) throw new Error('无法移除旧版网页访问授权');
  }
  await chrome.storage.session.set({ [permissionMigrationKey]: true });
}
