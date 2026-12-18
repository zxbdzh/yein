import { installSummaryWorker } from '../../src/recall/summaries';

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== 'update') return;
    // 保留旧版配置和队列以供回退，只停掉可能残留的定时唤醒。
    for (const name of [
      'siftmark-task-wake', 'siftmark-external-reconnect', 'siftmark-recycle-purge',
      'siftmark-health-scan', 'siftmark-sleep-review', 'siftmark-updates'
    ]) {
      void chrome.alarms.clear(name);
    }
  });
  installSummaryWorker();
});
