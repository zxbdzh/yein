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


/** models.dev 目录里的一个模型。 */
export interface KnownModel {
  /** 服务商接口使用的模型名，直接填进「模型名称」。 */
  id: string;
  name: string;
  context?: number;
  output?: number;
  reasoning: boolean;
  toolCall: boolean;
  releaseDate?: string;
  /** 输入、输出每百万 token 的美元价，目录没写时为空。 */
  inputCost?: number;
  outputCost?: number;
}

/** models.dev 目录里的一个服务商。 */
export interface CatalogProvider {
  id: string;
  name: string;
  /** 目录记录的接口根地址，没有则为空。 */
  api?: string;
  models: KnownModel[];
}

/** 一次模型连接测试的结果，任何失败都给出能直接照做的原因。 */
export interface ModelProbe {
  ok: boolean;
  /** 给用户看的具体原因或成功说明。 */
  message: string;
  /** 本次测试用时，毫秒。 */
  ms: number;
  /** 接口实际返回的模型名。 */
  servedModel?: string;
}
