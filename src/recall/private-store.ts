import Dexie from 'dexie';

// 旧版会备份整份 storage.local。手写用途、简述和模型配置独立保存，避免混入导出包。
const database = new Dexie('siftmark-recall');
database.version(1).stores({ values: '' });
export const privateValues = database.table<unknown, string>('values');
