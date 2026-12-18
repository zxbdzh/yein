export type TimeRange = 'all' | 'today' | 'yesterday' | 'earlier';

export interface RecallPage {
  url: string;
  title: string;
  bookmarked: boolean;
  /** 已确认来自本机浏览历史，不能仅凭同一网址推断。 */
  history: boolean;
  tabId?: number;
  windowId?: number;
  lastSeen?: number;
  visitCount?: number;
  description?: string;
  purpose?: string;
  referrer?: string;
  note?: string;
  otherTitles?: string[];
}

export interface Library {
  pages: RecallPage[];
  activeTabId?: number;
  historyEnabled: boolean;
  historyLoading?: boolean;
  warning?: string;
}

export interface PopupState extends Library {
  shortcut: string;
  saveShortcut?: string;
  modelConfigured: boolean;
}

export interface SummarySettings {
  enabled: boolean;
  excludedDomains: string[];
}

export interface ModelSettings {
  /** 兼容 Chat Completions 的完整地址。 */
  endpoint: string;
  model: string;
  apiKey: string;
  /** 旧的补搜授权不包含收藏推荐。 */
  classify?: boolean;
}
