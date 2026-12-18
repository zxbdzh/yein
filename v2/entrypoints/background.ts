import { installSummaryWorker } from '../../src/recall/summaries';
import { clearLegacyAlarms, cleanupLegacyPermissions } from '../../src/recall/upgrade';

export default defineBackground(() => {
  void clearLegacyAlarms().catch(error => console.warn('清理旧版闹钟失败', error));
  const ready = cleanupLegacyPermissions().catch(error => console.warn('清理旧版网页授权失败', error));
  installSummaryWorker(ready);
});
