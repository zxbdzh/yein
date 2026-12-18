import Dexie from 'dexie';

// 旧版会备份整份 storage.local。简述和模型配置另存，回退也不会混进导出包。
const database = new Dexie('siftmark-recall');
database.version(1).stores({ values: '' });
export const privateValues = database.table<unknown, string>('values');
