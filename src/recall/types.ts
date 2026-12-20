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
  /** 旧版简介也参与用途匹配，只有手写记录才显示编辑标记。 */
  hasSavedPurpose?: boolean;
  referrer?: string;
  note?: string;
  otherTitles?: string[];
  /** 同址另一条书签写下的用途，合并后仍可搜索和查看。 */
  otherPurposes?: string[];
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

/** 匹配到的 models.dev 条目，只留展示和请求输出上限需要的字段。 */
export interface CatalogMatch {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  toolCall: boolean;
  /** 输出上限（token）。 */
  output?: number;
  context?: number;
  /** 每百万 token 的美元价。 */
  inputCost?: number;
  outputCost?: number;
}

export interface ModelSettings {
  /** 兼容 Chat Completions 的地址；填到 /v1 会补全 /chat/completions。 */
  endpoint: string;
  model: string;
  apiKey: string;
  /** 旧的补搜授权不包含收藏推荐。 */
  classify?: boolean;
  /** 手动或自动匹配到的 models.dev 条目；换模型名后作废。 */
  catalog?: CatalogMatch;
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
