import type { Library, RecallPage, TimeRange } from './types';

interface Topic {
  purpose: string;
  aliases: string[];
  alternatives?: string[];
}

const topics: Topic[] = [
  { purpose: '移除图片背景', aliases: ['抠图', '去背景', '移除背景', '背景移除', 'remove background', 'background removal', 'background remover', 'rembg', 'remove.bg'], alternatives: ['image cutout', 'transparent background'] },
  { purpose: '压缩图片', aliases: ['图片压缩', '压缩图片', '照片压缩', 'image compression', 'compress image', 'image compressor', 'tinypng', 'tinyjpg', 'squoosh'] },
  { purpose: '转换图片格式', aliases: ['图片格式转换', '图片转换', 'image converter', 'convert image', 'heic to jpg', 'webp to png'] },
  { purpose: '放大修复图片', aliases: ['图片放大', '无损放大', '照片修复', 'image upscaler', 'upscale image', 'upscayl'] },
  { purpose: '识别图片文字', aliases: ['文字识别', '图片转文字', '提取文字', 'ocr', 'optical character recognition', 'tesseract'] },
  { purpose: '截取屏幕', aliases: ['截图', '屏幕截图', 'screenshot', 'screen capture', 'sharex'] },
  { purpose: '录制屏幕', aliases: ['录屏', '屏幕录制', 'screen recorder', 'screen recording'] },
  { purpose: '合并 PDF', aliases: ['合并pdf', 'pdf合并', '合并 pdf', 'pdf 合并', 'merge pdf', 'pdf merger'] },
  { purpose: '拆分 PDF', aliases: ['拆分pdf', 'pdf拆分', '拆分 pdf', 'pdf 拆分', 'split pdf', 'pdf splitter'] },
  { purpose: '转换 PDF', aliases: ['pdf转换', 'pdf 转换', 'pdf converter', 'convert pdf', 'pdf to word', 'word to pdf'] },
  { purpose: '转换文件格式', aliases: ['格式转换', '文件转换', 'file converter', 'convert files', 'cloudconvert'] },
  { purpose: '剪辑视频', aliases: ['视频剪辑', '剪辑视频', '视频裁剪', 'video editor', 'video editing', 'trim video', 'capcut', '剪映'] },
  { purpose: '压缩视频', aliases: ['视频压缩', '压缩视频', 'video compressor', 'compress video', 'handbrake'] },
  { purpose: '语音转文字', aliases: ['语音转文字', '音频转文字', '录音转文字', '语音识别', 'speech to text', 'audio transcription', 'transcribe audio'] },
  { purpose: '转录视频', aliases: ['视频转文字', '视频转录', 'video transcription', 'video to text', 'transcribe video', 'video transcript'] },
  { purpose: '翻译文字', aliases: ['翻译', 'translation', 'translator', 'translate', 'deepl'] },
  { purpose: '挑选配色', aliases: ['配色', '调色板', 'color palette', 'colour palette', 'coolors', 'colorhunt'] },
  { purpose: '查找字体', aliases: ['字体', 'font', 'fonts', 'google fonts'] },
  { purpose: '查找图标', aliases: ['图标', 'icon', 'icons', 'lucide', 'iconify'] },
  { purpose: '绘制流程图', aliases: ['流程图', 'flowchart', 'flow chart', 'draw.io', 'diagrams.net'] },
  { purpose: '绘制思维导图', aliases: ['思维导图', 'mind map', 'mindmap', 'xmind'] },
  { purpose: '测试正则表达式', aliases: ['正则', '正则表达式', 'regex', 'regular expression', 'regex101', 'regexr'] },
  { purpose: '格式化 JSON', aliases: ['json格式化', 'json 格式化', 'json formatter', 'format json', 'jsonlint'] },
  { purpose: '编辑 Markdown', aliases: ['markdown编辑器', 'markdown 编辑器', 'markdown editor', 'stackedit', 'dillinger'] },
  { purpose: '管理待办事项', aliases: ['待办', '待办清单', '任务清单', 'todo list', 'to-do list', 'task manager', 'todoist'] },
  { purpose: '番茄钟计时', aliases: ['番茄钟', '番茄工作法', 'pomodoro', 'pomofocus'] },
  { purpose: '测试网络速度', aliases: ['网速测试', '测网速', '测速', 'speed test', 'speedtest'] },
  { purpose: '传输文件', aliases: ['文件传输', '传文件', '发送文件', 'file transfer', 'send files', 'snapdrop', 'pairdrop'] }
];

const topicAliases = topics.flatMap((topic) => topic.aliases.map((alias) => ({ topic, alias })))
  .sort((left, right) => right.alias.length - left.alias.length);
const corrections = new Map([['扣图', '抠图'], ['remove backgroud', 'remove background'], ['backgroud removal', 'background removal']]);

const tutorialTerms = ['教程', '指南', '入门', '教学', '怎么', '如何', 'tutorial', 'guide', 'how to', 'how-to'];
const toolTerms = ['在线工具', '工具', '软件', '应用', '网站', 'tool', 'tools', 'app'];
const qualifiers = [
  ['批量', 'batch', 'bulk'],
  ['离线', '本地', 'offline', 'local'],
  ['在线', 'online']
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function isWordCharacter(value: string): boolean {
  return /[\p{L}\p{N}\p{M}]/u.test(value)
    && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value);
}

function termIndex(text: string, term: string, prefix = false): number {
  const wordAt = (value: string, index: number) => {
    const unit = value.charCodeAt(index);
    const code = value.codePointAt(unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index);
    return code !== undefined && isWordCharacter(String.fromCodePoint(code));
  };
  let index = text.indexOf(term);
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
}

function pageFields(page: RecallPage): Field[] {
  let decodedUrl = page.url;
  try { decodedUrl = decodeURIComponent(page.url); } catch { /* 保留含无效转义的原网址。 */ }
  return [
    { text: normalize([page.title, ...(page.otherTitles ?? [])].join(' ')), weight: 12, intent: true },
    { text: normalize(page.purpose ?? ''), weight: 10, intent: true },
    { text: normalize(page.description ?? ''), weight: 7 },
    { text: normalize(page.note ?? ''), weight: 6 },
    { text: normalize(`${page.url} ${decodedUrl}`), weight: 5, intent: true }
  ];
}

function prepareQuery(text: string) {
  let remainder = text;
  const matchedTopics: Topic[] = [];
  for (const { topic, alias } of topicAliases) {
    if (!contains(remainder, alias)) continue;
    if (!matchedTopics.includes(topic)) matchedTopics.push(topic);
    remainder = removeTerms(remainder, [alias]);
  }
  const requiredQualifiers = qualifiers.filter((aliases) => aliases.some((alias) => contains(text, alias)));
  const tutorial = tutorialTerms.some((term) => contains(text, term));
  remainder = removeTerms(remainder, [...requiredQualifiers.flat(), ...tutorialTerms, ...toolTerms]).trim();
  const words = remainder.split(/[\s,，、。!?！？]+/u).filter(Boolean);
  if (!matchedTopics.length && !words.length) words.push(text);
  return { text, matchedTopics, requiredQualifiers, tutorial, words };
}

function scorePage(fields: Field[], query: ReturnType<typeof prepareQuery>, typed: boolean): number {
  const weight = (terms: string[], prefix = false) => Math.max(0, ...fields.map((field) => (
    terms.some((term) => termIndex(field.text, term, prefix) !== -1) ? field.weight : 0
  )));
  const topicWeights = query.matchedTopics.map((topic) => weight(topic.aliases));
  // 只有手输末尾的英文可以没打完，工具别名、补词和限定条件仍按完整词匹配。
  const partial = typed && /[a-z]$/.test(query.text);
  const wordWeights = query.words.map(word => weight([word], partial && query.text.endsWith(word)));
  if ([...topicWeights, ...wordWeights].some((value) => value === 0)
    || query.requiredQualifiers.some((aliases) => weight(aliases) === 0)) return 0;
  const matches = [...topicWeights, ...wordWeights];
  const relevance = matches.reduce((sum, value) => sum + value, 0) / Math.max(1, matches.length);
  return 1 + relevance + weight([query.text]);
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
    const match = topicAliases.find(({ alias }) => contains(text, alias));
    if (match) return `${match.topic.purpose}${isTutorial(fields) ? '教程' : ''}`;
  }
}

export function search(state: Library, query: string, range: TimeRange, extraTerms: string[] = []): RecallPage[] {
  const text = normalize(query);
  const now = Date.now();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const variants = text ? [...new Set([text, ...extraTerms.map(normalize)])].filter(Boolean).map(prepareQuery) : [];
  const original = variants[0];
  const rows = state.pages.filter((page) => {
    try { if (!['http:', 'https:'].includes(new URL(page.url).protocol)) return false; } catch { return false; }
    if (!text) return page.tabId !== undefined && page.tabId !== state.activeTabId;
    if (!page.bookmarked && page.tabId === undefined && !(state.historyEnabled && page.history)) return false;
    if (range === 'all') return true;
    const time = page.lastSeen;
    if (time === undefined || !Number.isFinite(time) || time <= 0 || time > now) return false;
    if (range === 'today') return time >= today.getTime();
    if (range === 'yesterday') return time >= yesterday.getTime() && time < today.getTime();
    return time < yesterday.getTime();
  }).map((page) => {
    const fields = original ? pageFields(page) : [];
    let score = original ? 0 : 1;
    if (original && original.requiredQualifiers.every((terms) => fields.some(({ text }) => terms.some((term) => contains(text, term))))) {
      for (const variant of variants) score = Math.max(score, scorePage(fields, variant, variant === original));
    }
    if (score > 0 && original && isTutorial(fields) === original.tutorial) score += 100;
    return { page, score };
  }).filter((row) => row.score > 0);
  const seen = (page: RecallPage) => Number.isFinite(page.lastSeen) ? page.lastSeen ?? 0 : 0;
  const visits = (page: RecallPage) => Number.isFinite(page.visitCount) ? Math.max(0, page.visitCount ?? 0) : 0;
  rows.sort((left, right) => right.score - left.score
    || (text ? Math.log1p(visits(right.page)) - Math.log1p(visits(left.page)) : 0)
    || seen(right.page) - seen(left.page)
    || Number(right.page.tabId !== undefined) - Number(left.page.tabId !== undefined)
    || left.page.url.localeCompare(right.page.url));
  return (text ? rows : rows.slice(0, 4)).map(({ page }) => page);
}
