import type { Library, RecallPage, TimeRange } from './types';
import { onlineTools, topics, type Topic } from './purposes';
import { pinyinKeys } from './pinyin';

const topicAliases = topics.flatMap((topic) => topic.aliases.map((alias) => ({ topic, alias })))
  .sort((left, right) => right.alias.length - left.alias.length);
const corrections = new Map([['扣图', '抠图'], ['remove backgroud', 'remove background'], ['backgroud removal', 'background removal']]);

const tutorialTerms = ['教程', '指南', '入门', '教学', '怎么', '如何', '按什么键', '按哪个键', '快捷键', 'keyboard shortcut', 'tutorial', 'guide', 'how to', 'how-to'];
const toolTerms = ['在线工具', '工具', '软件', '应用', '网站', 'tool', 'tools', 'app'];
const noSignup = ['免注册', '无需注册', '不用注册', '不需要注册', 'no registration', 'no signup', 'no sign-up', 'without signing up', 'without registration'];
const formatting = ['保留格式', '保留排版', '保留原格式', '保留原排版', 'keep formatting', 'keep the formatting',
  'preserve formatting', 'without losing formatting', 'preserve layout', 'keep layout', 'retain formatting'];
const capabilities = [
  ['批量', 'batch', 'bulk'],
  ['离线', '本地', 'offline', 'local'],
  ['在线', '线上', 'online', 'web-based', 'in your browser'],
  formatting
];
const qualifiers = [
  ...capabilities,
  noSignup,
  ['英文', '英语', 'english'],
  ['中文', '汉语', 'chinese'],
  ['校验', 'validate', 'validation', 'validator']
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function isWordCharacter(value: string): boolean {
  return /[\p{L}\p{N}\p{M}]/u.test(value)
    && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value);
}

function termIndex(text: string, term: string, prefix = false, start = 0): number {
  const wordAt = (value: string, index: number) => {
    const unit = value.charCodeAt(index);
    const code = value.codePointAt(unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index);
    return code !== undefined && isWordCharacter(String.fromCodePoint(code));
  };
  let index = text.indexOf(term, start);
  if (index === -1) return -1;
  const startsWord = wordAt(term, 0);
  const endsWord = !prefix && wordAt(term, term.length - 1);
  while (index !== -1) {
    if ((!startsWord || !wordAt(text, index - 1))
      && (!endsWord || !wordAt(text, index + term.length))) return index;
    index = text.indexOf(term, index + 1);
  }
  return -1;
}

function contains(text: string, term: string): boolean {
  return termIndex(text, term) !== -1;
}

function removeTerms(text: string, terms: string[]): string {
  for (const term of [...terms].sort((left, right) => right.length - left.length)) {
    let index = termIndex(text, term);
    while (index !== -1) {
      text = `${text.slice(0, index)} ${text.slice(index + term.length)}`;
      index = termIndex(text, term);
    }
  }
  return text;
}

export function expandLocal(query: string): string[] {
  const original = normalize(query);
  if (!original) return [];
  let corrected = original;
  for (const [typo, replacement] of corrections) {
    const index = termIndex(corrected, typo);
    if (index !== -1) corrected = `${corrected.slice(0, index)}${replacement}${corrected.slice(index + typo.length)}`;
  }
  const terms = new Set<string>();
  if (corrected !== original) terms.add(corrected);
  const expanded = new Set<Topic>();
  let remainder = corrected;
  for (const { topic, alias } of topicAliases) {
    const index = termIndex(remainder, alias);
    if (index === -1) continue;
    remainder = `${remainder.slice(0, index)}${' '.repeat(alias.length)}${remainder.slice(index + alias.length)}`;
    if (expanded.has(topic)) continue;
    expanded.add(topic);
    for (const replacement of topic.alternatives ?? []) {
      const term = `${corrected.slice(0, index)}${replacement}${corrected.slice(index + alias.length)}`;
      if (term !== original && ![...corrections.keys()].some((typo) => contains(term, typo))) terms.add(term);
    }
  }
  return [...terms];
}

interface Field {
  text: string;
  weight: number;
  intent?: true;
  keys?: ReturnType<typeof pinyinKeys>;
}

function pageFields(page: RecallPage): Field[] {
  let decodedUrl = page.url;
  try { decodedUrl = decodeURIComponent(page.url); } catch { /* 保留含无效转义的原网址。 */ }
  // 检索在首次命中时就返回，字段必须按权重从高到低排列。
  const fields: Field[] = [
    { text: normalize([page.title, ...(page.otherTitles ?? [])].join(' ')), weight: 12, intent: true },
    { text: normalize([page.purpose, ...(page.otherPurposes ?? [])].join(' ')), weight: 10, intent: true },
    { text: normalize(page.description ?? ''), weight: 7 },
    { text: normalize(page.note ?? ''), weight: 6 },
    { text: normalize(`${page.url} ${decodedUrl}`), weight: 5, intent: true }
  ];
  const tool = onlineTools.get(page.url.replace(/[?#].*$/u, ''));
  if (tool) fields.push({ text: `online ${tool}`, weight: 5 });
  return fields;
}

// 操作和对象要在同一个字段中出现，不能把网址中的图片名与无关说明拼成用途。
function hasParts(text: string, topic: Topic): boolean {
  return topic.parts?.every(group => group.some(term => contains(text, term))) ?? false;
}

// 先认出用途再处理口语，保留品牌、格式、地名等其余线索。
const fillers = [
  '帮我', '上次', '我想要', '我想', '我要', '想要', '想', '有没有', '能不能', '可以', '需要', '用来', '直接', '那个', '这个',
  '找一下', '找一个', '找个', '查一下', '查查', '看看', '一下', '一点', '一些', '出来', '一个', '两个', '多个', '几个',
  '把', '给', '能', '的', '了', '吗', '在', '里', '来', '那种', '一款', '一张', '这张', '张', '那', '个',
  '一段', '几段', '给我', '我', '是', '多少', '帮忙', '请', '请问', '之前', '现在', '一下子', '吧', '呢', '啊', '呀', '并', '并且',
  'please', 'help', 'me', 'my', 'a', 'an', 'the', 'this', 'that', 'some', 'these', 'in', 'of', 'for', 'and', 'can', 'you', 'i', 'want', 'to',
  '生成', '制作', '创建', '做一个', '做', '绘制', '画', '查询', '查', '找', '看', '算', '测', '用'
];

function prepareQuery(text: string) {
  // 地址里的 tools、online、app 等是网址的一部分，不能当成语气词或用途条件拆掉。
  const addresses: string[] = [];
  const phrase = text.replace(/(?:^|\s)(?:https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#]\S*)?)(?=\s|$)/gu, value => {
    addresses.push(value.trim());
    return ' ';
  }).replace(/(?:在)?网页上|在(?:网页|浏览器)里/gu, '在线');
  const requiredQualifiers = qualifiers.filter((aliases) => aliases.some((alias) => contains(phrase, alias)));
  for (const address of addresses) requiredQualifiers.push([address]);
  const tutorial = tutorialTerms.some((term) => contains(phrase, term));
  // 转换请求中的录屏、截图是原材料，不要求工具还支持捕获屏幕。
  const request = phrase.replace(/^(?:帮我|请帮我|我想|上次)?(?:找一下|找找|找一个|找个|搜一下|搜搜|打开一下|打开那个|查一下)\s*/u, '')
    .replace(/录屏(?=\s*(?:转换?|变|做)成?)/gu, '视频')
    .replace(/文字(?=(?:提|复制|取|抠)出来)/gu, '字')
    .replace(/截图(?=.*(?:识别|提取|取字|字(?:提|复制|取|抠)出来|转成?文字|抠图|压缩|压小|裁剪))/gu, '图片')
    .replace(/空气(?:怎么样|好不好|如何)/gu, '空气质量')
    .replace(/怎么样/gu, '如何')
    .replace(/(pdf|word|docx|markdown|html)\s*(?:(?:怎么|如何)\s*)?(?:转换?[成为]?|变成)\s*(?=pdf|word|docx|markdown|html)/gu, '$1 to ');
  // 查词时把原单词保留到补搜结束，单独命中「词典」或相似拼写都不够。
  const lookup = request.match(/^(?:查查|查询|查|单词)?\s*([a-z][a-z'-]+)\s*的?(?:用法|词义|释义|含义|意思|是什么意思|什么意思|怎么读|发音|例句)[?？]?$/u);
  if (lookup) {
    requiredQualifiers.push([lookup[1]!], ['用法', '词义', '释义', '含义', '意思', '怎么读', '发音', '例句', '词典', '字典',
      'dictionary', 'meaning', 'definition', 'usage', 'pronunciation', 'example sentences']);
    return { text, matchedTopics: [], requiredQualifiers, tutorial, words: [] };
  }
  let remainder = removeTerms(request, [...requiredQualifiers.flat(), ...tutorialTerms, ...toolTerms]);
  if (requiredQualifiers.includes(noSignup)) {
    remainder = remainder.replace(/\breceive (?:an )?email\b|接?收邮件/gu, '临时邮箱');
  }
  const matchedTopics: Topic[] = [];
  for (const { topic, alias } of topicAliases) {
    if (!contains(remainder, alias)) continue;
    if (!matchedTopics.includes(topic)) matchedTopics.push(topic);
    remainder = removeTerms(remainder, [alias]);
  }
  for (const topic of topics) {
    if (!topic.parts || !hasParts(remainder, topic)) continue;
    if (!matchedTopics.includes(topic)) matchedTopics.push(topic);
    remainder = removeTerms(remainder, topic.parts.flat());
  }
  if (matchedTopics.length) {
    // 只忽略句尾的分享意图，保留指定的网站或接收位置。
    remainder = remainder.replace(/(?:然后|再|方便)(?:分享|发送?|转发)(?:出去)?[。！？]?$/u, '');
    // 地名和具体物件也要在补搜时匹配，不能只剩「天气」或「清洗」。
    for (const topic of matchedTopics) {
      for (const names of topic.details ?? []) {
        if (!names.some(name => contains(request, name))) continue;
        requiredQualifiers.push(names);
        remainder = removeTerms(remainder, names);
      }
    }
    const optional = [...fillers, ...matchedTopics.flatMap(topic => topic.context ?? [])];
    // 只丢弃完全由语气词和上下文组成的片段，避免把「阿里」截成「阿」。
    remainder = remainder.replace(/[^\s,，、。!?！？]+/gu, word => {
      const phrase = word.replace(/(?:\d+|[一两二三四五六七八九十百]+)(?:分钟|秒钟?|小时|张|小?段|句|份|个)/gu, ' ');
      return removeTerms(phrase, optional).trim() ? word : ' ';
    });
  }
  const words = remainder.split(/[\s,，、。!?！？]+/u).filter(Boolean);
  if (!addresses.length && !matchedTopics.length && !words.length) words.push(text);
  return { text, matchedTopics, requiredQualifiers, tutorial, words };
}

// 按每次出现的位置检查否定词，同一段说明里可能先说不支持，再说明支持的用法。
const unsupported = /(?:不(?:支持|提供|允许|能|会|再)?|无法|不能保证|未能?|没有|\b(?:no|not|never|cannot|can't|won't|doesn't|don't|without|no longer)(?: (?:support|supported|available|work|allow|offer|provide|include|guarantee))?)\s*$/u;
// 只合并同一动词支配的排版要素，不跨句拼接“保留文件”和“格式可能变化”。
const layoutList = /\b(?:keep(?:s|ing)?|preserv(?:e[sd]?|ing)|retain(?:s|ed|ing)?) (?:the |your )?(?:original )?(?:(?:fonts?|images?|tables?|styles?)(?:, ?(?:and )?| and | & )){0,5}(?:formatting|layouts?)\b/gu;

function matchesQualifier(fields: Field[], aliases: string[]): boolean {
  const capability = capabilities.includes(aliases);
  return fields.some(({ text }) => {
    const value = aliases === formatting ? text.replace(layoutList, 'keep formatting') : text;
    return aliases.some(term => {
      let index = termIndex(value, term);
      while (index !== -1) {
        if (!capability || !unsupported.test(value.slice(0, index))) return true;
        index = termIndex(value, term, false, index + term.length);
      }
      return false;
    });
  });
}

// 输入纯字母时，同时按中文的拼音和首字母找，例如 koutu 或 kt 都能找到「抠图」。
function pinyinHit(field: Field, term: string): boolean {
  if (!/^[a-z]+$/.test(term)) return false;
  // 缓存随字段一起失效，避免跨过固定容量后连续按键反复清空、重算整库。
  const { full, initials } = field.keys ??= pinyinKeys(field.text);
  return full.includes(term) || initials.includes(term);
}

function scorePage(fields: Field[], query: ReturnType<typeof prepareQuery>, typed: boolean): number {
  const weight = (term: string, prefix = false) => {
    for (const field of fields) {
      if (field.text && (termIndex(field.text, term, prefix) !== -1 || pinyinHit(field, term))) return field.weight;
    }
    return 0;
  };
  let total = 0;
  for (const topic of query.matchedTopics) {
    const field = fields.find(({ text }) => text && (topic.aliases.some(term => contains(text, term)) || hasParts(text, topic)));
    if (!field) return 0;
    total += field.weight;
  }
  // 只有手输末尾的英文可以没打完，工具别名、补词和限定条件仍按完整词匹配。
  const partial = typed && /[a-z]$/.test(query.text);
  for (const word of query.words) {
    const value = weight(word, partial && query.text.endsWith(word));
    if (!value) return 0;
    total += value;
  }
  const relevance = total / Math.max(1, query.matchedTopics.length + query.words.length);
  return 1 + relevance + weight(query.text);
}

function isTutorial(fields: Field[]): boolean {
  return fields.some((field) => field.intent && tutorialTerms.some((term) => contains(field.text, term)));
}

// 只为弹窗实际展示的行推断用途，避免宽泛查询重复查遍所有工具别名。
export function pagePurpose(page: RecallPage): string | undefined {
  if (page.purpose?.trim()) return page.purpose;
  const fields = pageFields(page);
  // 用现有文字和明确别名推用途，托管域名不能代表网页用途。
  for (const { text } of fields) {
    const match = topicAliases.find(({ alias }) => contains(text, alias))?.topic ?? topics.find(topic => hasParts(text, topic));
    if (match) return `${match.purpose}${isTutorial(fields) ? '教程' : ''}`;
  }
}

export interface SearchQuery {
  text: string;
  range: TimeRange;
  extraTerms: string[];
}

export interface SearchUpdate extends SearchQuery {
  upsert: RecallPage[];
  remove: string[];
  historyEnabled: boolean;
}

interface Document {
  page: RecallPage;
  fields: Field[];
  tutorial?: boolean;
}

type Match = { page: RecallPage; score: number };

function webPage(page: RecallPage) {
  try { return ['http:', 'https:'].includes(new URL(page.url).protocol); } catch { return false; }
}

function scorer(text: string, extraTerms: string[]) {
  const variants = [...new Set([text, ...extraTerms.map(normalize)])].filter(Boolean).map(prepareQuery);
  const original = variants[0]!;
  // 模型可能把输入和输出格式互换。补词只能增加线索，页面仍须支持用户指定的转换方向。
  const directions = original.matchedTopics.filter(topic => topic.directional);
  if (directions.length) {
    for (const variant of variants.slice(1)) {
      variant.matchedTopics = [...new Set([...variant.matchedTopics, ...directions])];
    }
  }
  return (doc: Document) => {
    const { fields } = doc;
    if (!original.requiredQualifiers.every(terms => matchesQualifier(fields, terms))) return 0;
    let score = 0;
    for (const variant of variants) {
      if (variant !== original && !variant.requiredQualifiers.every(terms => matchesQualifier(fields, terms))) continue;
      score = Math.max(score, scorePage(fields, variant, variant === original));
    }
    if (score > 0 && (doc.tutorial ??= isTutorial(fields)) === original.tutorial) score += 100;
    return score;
  };
}

function searchable(page: RecallPage, historyEnabled: boolean) {
  return page.bookmarked || page.tabId !== undefined || (historyEnabled && page.history);
}

function byTime(range: TimeRange) {
  if (range === 'all') return () => true;
  const now = Date.now();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  return (page: RecallPage) => {
    const time = page.lastSeen;
    if (time === undefined || !Number.isFinite(time) || time <= 0 || time > now) return false;
    if (range === 'today') return time >= today.getTime();
    if (range === 'yesterday') return time >= yesterday.getTime() && time < today.getTime();
    return time < yesterday.getTime();
  };
}

function rank(rows: Match[], recent = false) {
  const seen = (page: RecallPage) => Number.isFinite(page.lastSeen) ? page.lastSeen ?? 0 : 0;
  const visits = (page: RecallPage) => Number.isFinite(page.visitCount) ? Math.max(0, page.visitCount ?? 0) : 0;
  rows.sort((left, right) => right.score - left.score
    || (!recent ? Math.log1p(visits(right.page)) - Math.log1p(visits(left.page)) : 0)
    || seen(right.page) - seen(left.page)
    || Number(right.page.tabId !== undefined) - Number(left.page.tabId !== undefined)
    || left.page.url.localeCompare(right.page.url));
  return (recent ? rows.slice(0, 4) : rows).map(({ page }) => page);
}

// 一个面板一份索引。只保存当前词的命中，历史回填时仅对新增或同址被改写的页打分。
export function createSearchIndex() {
  const docs = new Map<string, Document>();
  const matches = new Map<string, Match>();
  let previous: string | undefined;
  let score: ReturnType<typeof scorer> | undefined;

  return ({ upsert, remove, text, range, extraTerms, historyEnabled }: SearchUpdate) => {
    for (const url of remove) {
      docs.delete(url);
      matches.delete(url);
    }
    const changed: Document[] = [];
    for (const page of upsert) {
      if (!webPage(page)) continue;
      const doc = { page, fields: pageFields(page) };
      docs.set(page.url, doc);
      changed.push(doc);
      matches.delete(page.url);
    }
    const key = JSON.stringify([text, extraTerms, historyEnabled]);
    const restart = previous !== key;
    if (restart) {
      previous = key;
      matches.clear();
      const term = normalize(text);
      score = term ? scorer(term, extraTerms) : undefined;
    }
    if (!score) return [];
    for (const doc of restart ? docs.values() : changed) {
      const { page } = doc;
      if (!searchable(page, historyEnabled)) continue;
      const value = score(doc);
      if (value > 0) matches.set(page.url, { page, score: value });
    }
    // 时间随本机时钟变化，不能把昨天的筛选结果跨日复用。
    const rows = [...matches.values()];
    const inRange = byTime(range);
    return rank(range === 'all' ? rows : rows.filter(({ page }) => inRange(page)));
  };
}

export function search(state: Library, query: string, range: TimeRange, extraTerms: string[] = []): RecallPage[] {
  const text = normalize(query);
  if (!text) {
    const tabs = state.pages.filter(page => page.tabId !== undefined && page.tabId !== state.activeTabId && webPage(page));
    return rank(tabs.map(page => ({ page, score: 1 })), true);
  }
  // 同步入口也接受未合并的列表，同址书签可能分别满足不同限定条件。
  const score = scorer(text, extraTerms);
  const inRange = byTime(range);
  const rows: Match[] = [];
  for (const page of state.pages) {
    if (!searchable(page, state.historyEnabled) || !inRange(page) || !webPage(page)) continue;
    const value = score({ page, fields: pageFields(page) });
    if (value > 0) rows.push({ page, score: value });
  }
  return rank(rows);
}
