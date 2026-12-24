import { createSearchIndex, type SearchUpdate } from './search';

const lookup = createSearchIndex();
self.onmessage = ({ data }: MessageEvent<SearchUpdate>) => {
  // 标题、来源和详情只从面板的最新快照读，返回排序后的标识即可。
  self.postMessage(lookup(data).map(page => page.url));
};
