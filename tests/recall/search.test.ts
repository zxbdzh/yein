import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSearchIndex, expandLocal, pagePurpose, search } from '../../src/recall/search';
import type { Library, RecallPage } from '../../src/recall/types';

const page = (title: string, patch: Partial<RecallPage> = {}): RecallPage => ({
  title, url: `https://example.test/${encodeURIComponent(title)}`, bookmarked: true, history: false, ...patch
});
const library = (pages: RecallPage[], patch: Partial<Library> = {}): Library => ({ pages, historyEnabled: false, ...patch });
const titles = (pages: RecallPage[]) => pages.map((item) => item.title);

afterEach(() => vi.useRealTimers());

describe('recall search', () => {
  it('shows at most four recent ordinary open tabs, excluding the active tab and closed pages', () => {
    const state = library([
      page('active', { tabId: 0, lastSeen: 100 }),
      page('closed', { history: true, lastSeen: 200 }),
      page('internal', { url: 'chrome://settings', tabId: 9, lastSeen: 300 }),
      ...[1, 2, 3, 4, 5].map((id) => page(`tab${id}`, { tabId: id, lastSeen: id }))
    ], { activeTabId: 0, historyEnabled: true });
    expect(titles(search(state, '　 ', 'today', ['closed']))).toEqual(['tab5', 'tab4', 'tab3', 'tab2']);
    expect(search(library([page('current', { tabId: 0 })], { activeTabId: 0 }), '', 'all')).toEqual([]);
  });

  it.each([
    ['koutu', '抠图工具'],
    ['kt', '抠图工具'],
    ['ktgj', '抠图工具'],
    ['xitong', '系统架构'],
    ['xtjg', '系统架构'],
    ['nvsheng', '女生穿搭']
  ])('finds %s by pinyin or initials', (query, title) => {
    const source = page(title);
    expect(search(library([source, page('配色工具'), page('压缩图片')]), query, 'all')).toEqual([source]);
  });

  it('历史增量会重排命中，同址改名和删除不留下旧词、旧拼音或旧排名', () => {
    const lookup = createSearchIndex();
    const query = { text: 'xtjg', range: 'all' as const, historyEnabled: true, extraTerms: [], remove: [] };
    const first = page('系统架构', { url: 'https://docs.example/1' });
    const next = page('系统架构笔记', {
      url: 'https://docs.example/2', bookmarked: false, history: true, visitCount: 5
    });
    expect(lookup({ ...query, upsert: [first] })).toEqual([first]);
    expect(lookup({ ...query, upsert: [next] })).toEqual([next, first]);
    expect(lookup({ ...query, upsert: [{ ...first, title: '文章' }] })).toEqual([next]);
    expect(lookup({ ...query, upsert: [], remove: [next.url] })).toEqual([]);
    expect(lookup({ ...query, upsert: [], extraTerms: ['文章'] }).map(row => row.url)).toEqual([first.url]);
    expect(lookup({ ...query, upsert: [] })).toEqual([]);
  });

  it('缓存命中仍按当前本机日期和授权范围筛选', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 18, 23, 59));
    const lookup = createSearchIndex();
    const row = page('本机记录', { bookmarked: false, history: true, lastSeen: Date.now() });
    const query = { text: '记录', range: 'today' as const, historyEnabled: true, extraTerms: [], remove: [], upsert: [] };
    expect(lookup({ ...query, upsert: [row] })).toEqual([row]);
    vi.setSystemTime(new Date(2026, 11, 19, 0, 1));
    expect(lookup(query)).toEqual([]);
    expect(lookup({ ...query, range: 'yesterday' })).toEqual([row]);
    expect(lookup({ ...query, range: 'all', historyEnabled: false })).toEqual([]);
  });

  it('keeps the other purpose written for the same URL searchable', () => {
    const source = page('演示工具', { purpose: '客户演示', hasSavedPurpose: true, otherPurposes: ['离线批量处理'] });
    expect(search(library([source]), '离线批量处理', 'all')).toEqual([source]);
    expect(search(library([source]), '客户演示', 'all')).toEqual([source]);
  });

  it.each([
    ['抠图', 'danielgatis/rembg', '移除图片背景'],
    ['视频转文字', 'Video Transcription', '转录视频'],
    ['图片压缩', 'Squoosh', '压缩图片'],
    ['文字识别', 'Tesseract OCR', '识别图片文字'],
    ['合并 PDF', 'Merge PDF', '合并 PDF'],
    ['翻译', 'DeepL', '翻译文字'],
    ['配色', 'Coolors', '挑选配色'],
    ['思维导图', 'XMind', '绘制思维导图'],
    ['正则', 'Regex101', '测试正则表达式'],
    ['番茄钟', 'Pomofocus', '番茄钟计时'],
    ['传文件', 'PairDrop', '传输文件']
  ])('matches everyday purpose %s using existing aliases', (query, title, purpose) => {
    const source = page(title, { url: `https://github.com/example/${encodeURIComponent(title)}` });
    const result = search(library([source]), query, 'all');
    expect(result[0]).toBe(source);
    expect(pagePurpose(result[0]!)).toBe(purpose);
    expect(source.purpose).toBeUndefined();
  });

  it.each([
    ['画白板', 'Team Whiteboard'],
    ['浏览器兼容性', 'Can I use... Support tables for HTML5, CSS3, etc'],
    ['在线修图', 'Photopea | Online Photo Editor'],
    ['帮我把照片变小', 'Image Compressor'],
    ['有没有能把图片压小一点的网站', 'Compress your images'],
    ['我想把两个 PDF 合成一个', 'Merge PDF files online'],
    ['图片里的字提取出来', 'OCR - Text Scanner'],
    ['帮我查一下这个浏览器支不支持', 'Browser compatibility tables'],
    ['在线画流程图', 'Online flowchart maker'],
    ['给照片去掉背景', 'Remove background from images'],
    ['调整图片大小', 'Resize Image'],
    ['画白板', '手绘白板']
  ])('finds %s by purpose without relying on a known domain', (query, title) => {
    const tool = page(title, { url: 'https://unfamiliar.test/' });
    expect(search(library([tool, page('Photo gallery'), page('Unknown Brand')]), query, 'all')).toEqual([tool]);
  });

  it.each([
    ['把网址做成二维码让别人扫一下', 'QR Code Maker'],
    ['欧元换日元的汇率', 'Foreign Exchange Rates'],
    ['count the words in my paragraph', 'Word Counter'],
    ['把一段录屏变成动图', 'Video to GIF Converter'],
    ['测试每分钟能打几个字', 'Typing test'],
    ['比较两份文档都改了哪里', 'Text Diff'],
    ['check if my email was leaked', 'Data breach checker'],
    ['画方程的曲线看看交点', 'Graphing Calculator'],
    ['元素周期表里碳的原子量', 'Periodic Table'],
    ['choose a random winner from the list', 'Random Name Picker'],
    ['please format my json', 'JSON Formatter'],
    ['专注计时25分钟', 'Pomodoro Timer'],
    ['给我生成个复杂密码', 'Password Generator'],
    ['时间戳换成北京时间', 'Epoch Converter'],
    ['帮我算房贷月供', 'Mortgage Calculator'],
    ['让电脑把一段文字念出来', 'Text to Speech'],
    ['一英里是多少公里', 'Unit Converter']
  ])('separates the job from incidental wording in %s', (query, title) => {
    const hit = page(title, { url: 'https://unfamiliar.test/' });
    expect(search(library([page('Untitled'), hit]), query, 'all')).toEqual([hit]);
  });

  it('keeps conversion direction, qualifying details, file types and unusual names', () => {
    const state = library([page('Word to PDF'), page('PDF to Word'), page('JSON Formatter'), page('Unit Converter'),
      page('Password Manager'), page('Screen Recorder'), page('Speech to Text'), page('Text to Speech')]);
    expect(titles(search(state, 'convert a PDF to Word', 'all'))).toEqual(['PDF to Word']);
    expect(titles(search(state, '把文字转成语音', 'all'))).toEqual(['Text to Speech']);
    for (const query of ['生成随机密码', '离线朗读文字', 'format my yaml', '英寸照片', '上海 JSON 格式化', '免费文字转语音', '录屏转动图']) {
      expect(search(state, query, 'all')).toEqual([]);
    }
  });

  it('requires positive evidence for formatting and signup conditions even after expansion', () => {
    const layout = page('PDF to Word', { description: '保留原格式' });
    const noSignup = page('Disposable Email', { description: 'No registration required' });
    const state = library([layout, page('PDF to Word'), page('Word to PDF', { note: '保留格式' }),
      noSignup, page('Email'), page('Temporary Mail'), page('PDF converter')]);
    expect(search(state, 'PDF 转 Word 保留排版', 'all', ['pdf to word'])).toEqual([layout]);
    expect(search(state, 'convert PDF to Word without losing formatting', 'all')).toEqual([layout]);
    expect(search(state, '不用注册的临时邮箱', 'all', ['temporary mail'])).toEqual([noSignup]);
    expect(search(state, 'receive email without signing up', 'all')).toEqual([noSignup]);
  });

  it.each([
    ['帮我把截图里的文字提取出来', 'Image to Text'],
    ['把语音转成文字', 'Speech to Text'],
    ['查一下我的公网 IP 地址', 'What Is My IP'],
    ['世界各地现在几点', 'World Clock'],
    ['把长网址缩短', 'URL Shortener'],
    ['查英文单词的意思', 'English Dictionary'],
    ['把一段 Markdown 转为 HTML', 'Markdown to HTML'],
    ['手机和电脑之间传文件', 'File Transfer'],
    ['找一个可以写 Markdown 的编辑器', 'Markdown Editor']
  ])('recognizes %s in an unfamiliar title without broadening to unrelated pages', (query, title) => {
    const hit = page(title, { url: 'https://unfamiliar.test/' });
    expect(search(library([page('Screen capture'), page('IPad'), page('HTML to Markdown'), page('Email'), hit]), query, 'all')).toEqual([hit]);
  });

  it.each([
    ['照片文件太大了怎么压小呀', 'Compress photos'],
    ['my video is too large, please compress it', 'Video Compressor'],
    ['PDF 如何转换成 Word 啊', 'PDF to Word'],
    ['电脑截屏按什么键', 'How to take a screenshot'],
    ['查一下家常菜做法', 'Recipes'],
    ['格式化并校验 JSON', 'JSON Formatter & Validator'],
    ['validate and format JSON', 'JSON Formatter & Validator']
  ])('matches %s without losing the requested operation', (query, title) => {
    const hit = page(title);
    const distractors = [page('JSON formatter'), page('JSON Validator'), page('Image resizer'), page('Word to PDF')];
    expect(search(library([hit, ...distractors]), query, 'all')).toEqual([hit]);
  });

  it.each([
    ['把相片压小一点再分享', 'Compress photos', 'Photo gallery'],
    ['我想把照片缩小再发出去', 'Image compressor', 'Image editor'],
    ['把截图上的字提出来', 'Image to text', 'Screenshot editor'],
    ['照片里的文字复制出来', 'Optical character recognition', 'Copy text'],
    ['恢复刚关掉的标签页', 'Reopen closed tabs', 'Open new tab'],
    ['之前关闭的网页怎么找回来', 'Restore previous session', 'New window'],
    ['查查上海的空气质量怎么样', 'Shanghai air quality index', 'Beijing air quality'],
    ['北京今天的空气好不好', 'Beijing air pollution', 'Beijing weather forecast'],
    ['深圳明天天气', 'Shenzhen weather', 'Weather in Shanghai'],
    ['帮我找电热水壶除垢教程', 'How to clean a kettle', 'How to clean a coffee maker'],
    ['咖啡机里的水垢如何清洗', 'Descale a coffee machine', 'Clean your kettle'],
    ['两杯糖等于多少克', 'Baking ingredient weight chart', 'Unit converter'],
    ['一杯面粉换算成克', 'Ingredient weights', 'Flour recipes'],
    ['两个日期相差几天', 'Days between dates', 'Date and time']
  ])('keeps the object and action in %s across languages', (query, title, other) => {
    const target = page(title, { url: 'https://unfamiliar.test/' });
    expect(search(library([page(other), target]), query, 'all')).toEqual([target]);
  });

  it.each([
    ['想临时翻译两句话', 'Text Translator', 'Text editor'],
    ['帮我翻译一小段话', 'Translation', 'Word counter'],
    ['压小相片的文件大小', 'Photo Compressor', 'Image resizer'],
    ['压缩一下视频大小', 'Video compressor', 'Video editor'],
    ['减少 PDF 文件大小', 'Compress PDF', 'PDF editor'],
    ['predict 用法', 'Predict | English Dictionary', 'Prediction | English Dictionary'],
    ['查一下 hesitate 的意思', 'Hesitate – definition and examples', 'Hesitate | Music video'],
    ['precise怎么读', 'Precise | pronunciation', 'Precision dictionary'],
    ['merge用法', 'Git merge 用法', 'Git merge request'],
    ['天然酵种怎么喂', 'Feeding a sourdough starter', 'Sourdough bread recipe'],
    ['面包酵种的养护', 'Sourdough starter guide', 'How to bake bread'],
    ['被热水烫伤了怎么办', 'Burns and scalds', 'First aid for cuts'],
    ['烧伤以后的处理方法', 'First aid for burn injuries', 'Robert Burns poems']
  ])('finds the subject of %s without confusing a similar page', (query, title, other) => {
    const hit = page(title, { url: 'https://reference.test/' });
    expect(search(library([page(other), hit]), query, 'all')).toEqual([hit]);
  });

  it('retains the looked-up word and explicit limits when expanding a short request', () => {
    const state = library([page('Borrowing | Dictionary'), page('Lend | Dictionary'), page('Image compressor'), page('Translator')]);
    expect(search(state, 'borrow 释义', 'all', ['dictionary'])).toEqual([]);
    expect(search(state, '离线压缩相片大小', 'all', ['compress images'])).toEqual([]);
    expect(search(state, '临时翻译一段法律条文', 'all')).toEqual([]);
    expect(search(state, '帮我翻译一句话到日语', 'all')).toEqual([]);
  });

  it.each([
    ['练习打字测速', 'Typing test', 'Broadband speed test'],
    ['中文打字速度测试', '中文 typing test', '中文网速测试'],
    ['查 CSS 的浏览器支持', 'Browser support tables for CSS3', 'HTML5 browser support'],
    ['HTML 浏览器兼容性', 'HTML5 browser compatibility', 'CSS3 browser support'],
    ['把 PDF 转成 DOCX', 'PDF to Word', 'Word to PDF'],
    ['DOCX转成PDF', 'Word to PDF', 'PDF to DOCX'],
    ['查房贷还款计算器', 'Mortgage calculator', 'Calculator'],
    ['烘焙用料从杯换算成克', 'Ingredient Weight Chart', 'Unit Converter'],
    ['酸种酵头的做法', 'Sourdough Starter', 'Bread recipe']
  ])('keeps the subject when resolving overlapping names in %s', (query, title, other) => {
    const hit = page(title, { url: 'https://reference.test/' });
    expect(search(library([page(other), hit]), query, 'all')).toEqual([hit]);
  });

  it.each([
    ['我在家里测一下宽带速度', 'Internet speed test', 'Typing test'],
    ['在网页里直接修照片', 'Online Image Editor', 'Offline Image Editor'],
    ['我想试试正则', 'Regex tester', 'Text editor'],
    ['哪些浏览器支持 CSS 属性', 'CSS3 Browser Support', 'HTML5 Browser Support'],
    ['查一下外币换算汇率', 'Currency Converter', 'Unit Converter'],
    ['输入方程画出曲线', 'Graphing calculator', 'Image editor'],
    ['计量单位转换', 'Unit Converter', 'Currency Converter'],
    ['转盘随机抽取姓名', 'Wheel of Names', 'Random number wheel'],
    ['怎么把咖啡机里的水垢去掉', 'Clean your coffee maker', 'Clean your kettle'],
    ['面包用的酵种怎么养', 'Sourdough Starter', 'Bread recipe']
  ])('keeps the intended action and subject in %s', (query, title, other) => {
    const exact = page(title);
    expect(search(library([page(other), exact]), query, 'all')).toEqual([exact]);
  });

  it.each([
    ['把一段英文翻译成中文', 'https://translate.google.com/', 'English to French Translator'],
    ['英语段落翻译为中文', 'https://www.deepl.com/zh/translator', 'Chinese Translator'],
    ['统计英语单词数', 'https://wordcounter.net/', 'Word counter']
  ])('checks language support and keeps it during expansion for %s', (query, url, other) => {
    const tool = page('Untitled', { url });
    const state = library([page(other), tool]);
    expect(search(state, query, 'all')).toEqual([tool]);
    expect(search(state, query, 'all', ['translator', 'word counter'])).toEqual([tool]);
  });

  it('keeps tool details, target sites and online requirements when simplifying an input', () => {
    const state = library([page('Offline text to speech'), page('Online Photo Editor'), page('Speed test'), page('Typing test')]);
    expect(search(state, '网页上念出文字', 'all', ['text to speech'])).toEqual([]);
    expect(search(state, '在网页里直接修照片发到相册', 'all')).toEqual([]);
    expect(search(state, '测试电信网速', 'all')).toEqual([]);
    expect(search(state, '中文打字', 'all', ['typing test'])).toEqual([]);
  });

  it('retains an explicit language and keeps network speed independent of typing speed', () => {
    const state = library([page('Network speed test'), page('Typing test'), page('JavaScript browser support')]);
    expect(titles(search(state, '测速', 'all'))).toEqual(['Network speed test']);
    expect(search(state, 'CSS 浏览器支持', 'all', ['browser support'])).toEqual([]);
    expect(search(state, '中文打字测速', 'all')).toEqual([]);
  });

  it('does not drop city, site or offline requirements from conversational queries', () => {
    const state = library([page('Shanghai air quality'), page('Compress photos online'), page('OCR online')]);
    expect(search(state, '北京的空气质量', 'all', ['air quality'])).toEqual([]);
    expect(search(state, '成都的空气质量', 'all')).toEqual([]);
    expect(search(state, '离线把照片缩小再发', 'all')).toEqual([]);
    expect(search(state, '图片里的字提出来再发到钉钉', 'all')).toEqual([]);
    expect(search(state, '把照片发出去', 'all')).toEqual([]);
  });

  it('preserves hostname tokens that resemble tool names and qualifiers', () => {
    const tool = page('App', { url: 'https://tools.example.test/' });
    const online = page('Home', { url: 'https://online.example.test/' });
    const state = library([tool, online, page('Home', { url: 'https://other.example.test/' })]);
    expect(search(state, 'tools.example.test', 'all')).toEqual([tool]);
    expect(search(state, 'online.example.test', 'all')).toEqual([online]);
    const unrelated = page('Remove Background', { url: 'https://other.example.test/' });
    expect(search(library([tool, unrelated]), 'tools.example.test 抠图', 'all', ['抠图'])).toEqual([]);
  });

  it.each([
    ['在线翻译文字', 'https://www.deepl.com/zh/translator'],
    ['在线翻译', 'https://translate.google.com/'],
    ['在线测试网速', 'https://www.speedtest.net/'],
    ['在线统计字数', 'https://wordcounter.net/'],
    ['在线图形计算器', 'https://www.desmos.com/calculator'],
    ['在线压缩图片', 'https://tinypng.com/'],
    ['在线压缩图片', 'https://squoosh.app/'],
    ['在线打字练习', 'https://monkeytype.com/'],
    ['在线元素周期表', 'https://pubchem.ncbi.nlm.nih.gov/periodic-table/'],
    ['在线生成强密码', 'https://bitwarden.com/password-generator/'],
    ['在线单位换算', 'https://www.unitconverters.net/'],
    ['在线压缩照片', 'https://www.iloveimg.com/compress-image']
  ])('recognizes the verified online tool at %s without labeling the entire host', (query, entry) => {
    const tool = page('Untitled', { url: entry + '?lang=en#form' });
    const host = new URL(entry);
    const label = query.replace('在线', '');
    const pages = [tool, page(label, { url: new URL('/help', entry).href }), page(label, { url: entry + '/download' }),
      page(label, { url: entry.replace(host.hostname, host.hostname + '.other.test') }), page(label, { url: 'https://unverified.test/' })];
    expect(search(library(pages), query, 'all')).toEqual([tool]);
    expect(search(library(pages), query.replace('在线', '离线'), 'all')).toEqual([]);
  });

  it('only attributes online flowchart editing to known editor pages or explicit evidence', () => {
    const editors = ['https://excalidraw.com/#room', 'https://app.diagrams.net/'].map(url => page('Untitled', { url }));
    const state = library([...editors, page('Excalidraw Whiteboard'), page('Online whiteboard'), page('Flowchart editor'),
      page('Excalidraw', { url: 'https://excalidraw.com.example.com/' }), page('Draw', { url: 'https://app.diagrams.net/help' })]);
    expect(search(state, '在线做个流程图', 'all')).toEqual([...editors].reverse());
    expect(search(state, '离线画流程图', 'all')).toEqual([]);
  });

  it('rejects explicitly unsupported operations in both the original and expanded results', () => {
    const target = page('Batch offline background removal');
    const mixed = page('Background remover', { description: 'No batch online. Supports batch processing offline.' });
    const negative = [
      page('Batch background remover', { description: 'Not available offline' }),
      page('移除背景', { note: '批量处理，不支持离线' }),
      page('Background remover', { description: 'Offline only, no batch processing' }),
      page('离线去背景', { description: '暂不支持批量' }),
      page('Offline background remover', { description: 'Does not support batch editing' })
    ];
    for (const extra of [[], ['background remover']]) {
      const hits = search(library([...negative, target, mixed]), '批量离线抠图', 'all', extra);
      expect(hits).toHaveLength(2);
      expect(hits).toEqual(expect.arrayContaining([target, mixed]));
    }
  });

  it.each([
    ['PDF 转 Word', 'PDF to DOCX', 'Word to PDF'],
    ['Markdown 转 HTML', 'MD to HTML', 'HTML to Markdown'],
    ['语音转文字', 'Audio transcription', 'Text to speech'],
    ['文字转语音', 'Read aloud text', 'Speech to text']
  ])('preserves the requested conversion when expansion reverses %s', (query, wanted, opposite) => {
    const target = page(wanted);
    expect(search(library([target, page(opposite)]), query, 'all', [opposite])).toEqual([target]);
  });

  it('recognizes formatting-preservation lists without weakening conversion or expansion constraints', () => {
    const descriptions = [
      'Free PDF to Word Converter — Convert PDFs to fully editable Word documents online for free. Keep fonts, formatting, and layouts intact. No sign-ups or installation required.',
      'Preserves the fonts, formatting and layout of your document.',
      'Retain original fonts and layout when converting a PDF to Word.',
      'Keeps your formatting and layouts intact.',
      'Keep fonts, images and formatting intact.',
      'Preserve the original layout.',
      'Preserve formatting.',
      'You can keep the formatting.',
      'Convert documents without losing formatting.'
    ];
    const rejected = [
      'Convert PDF files to fully editable Word documents online.',
      'Does not keep formatting.',
      'Does not keep fonts, formatting, and layouts intact.',
      'Does not preserve formatting.',
      "Doesn't keep the formatting.",
      'Cannot retain fonts and layout.',
      '不保留排版',
      '不保留原格式',
      'Fonts, formatting, and layouts can change.',
      'Keep fonts. Formatting and layouts may change.',
      'Keep your files safe. Formatting may change.',
      'Bookkeep fonts, formatting, and layouts.',
      'Keep formattingish metadata.'
    ].map((description, index) => page('PDF to Word Converter', { description, url: `https://other.test/${index}` }));
    const reverse = page('Word to PDF Converter', { description: 'Keep fonts, formatting, and layouts intact.' });
    for (const description of descriptions) {
      const hit = page('PDF to Word Converter', { description, url: 'https://unfamiliar.test/converter' });
      const state = library([...rejected, reverse, hit]);
      for (const query of ['convert pdf to word keep formatting', 'PDF 转 Word 保留排版']) {
        expect(search(state, query, 'all')).toEqual([hit]);
        expect(search(state, query, 'all', ['pdf to word', 'word to pdf'])).toEqual([hit]);
      }
      expect(search(state, 'unmatched source', 'all', ['pdf to word keep formatting'])).toEqual([hit]);
      expect(search(state, 'convert pdf to word keep formatting offline', 'all', ['pdf to word'])).toEqual([]);
    }
  });

  it('keeps constraints and distinctive words when reformulating a spoken request', () => {
    const state = library([
      page('Online Photo Editor'), page('Offline Photo Editor'), page('Online Photo Editor Guide'),
      page('Batch offline image compressor'), page('Image compressor'), page('Online image compressor'),
      page('Batch online image compressor'), page('Guide to anonymous browsers'), page('Team Whiteboard')
    ]);
    expect(titles(search(state, '在线修图', 'all'))).toEqual(['Online Photo Editor', 'Online Photo Editor Guide']);
    expect(search(state, '在线修图教程', 'all')[0]?.title).toBe('Online Photo Editor Guide');
    expect(titles(search(state, '想把照片批量离线压小一点', 'all'))).toEqual(['Batch offline image compressor']);
    expect(search(state, '火星画白板', 'all')).toEqual([]);
    expect(search(state, '帮我把照片变小', 'all').some(hit => hit.title.includes('Editor'))).toBe(false);
    expect(search(state, '帮我找个工具', 'all')).toEqual([]);
  });

  it('preserves a named site and supports a plain title outside the local vocabulary', () => {
    const state = library([page('阿里协作白板'), page('阿北白板'), page('每周复盘清单'), page('照片', { note: '压缩算法' })]);
    expect(titles(search(state, '帮我找一下阿里白板', 'all'))).toEqual(['阿里协作白板']);
    expect(titles(search(state, '帮我找一下复盘清单', 'all'))).toEqual(['每周复盘清单']);
    expect(search(state, '照片变小', 'all')).toEqual([]);
  });

  it('keeps the explicit format and action when looking up a tool', () => {
    const state = library([page('Photo Editor'), page('PDF Editor'), page('Video Editor'), page('Image Compressor')]);
    expect(titles(search(state, '编辑一下视频', 'all'))).toEqual(['Video Editor']);
    expect(titles(search(state, '帮我编辑 PDF', 'all'))).toEqual(['PDF Editor']);
    expect(titles(search(state, '网页上裁剪图片', 'all'))).toEqual([]);
    expect(titles(search(state, '画流程图', 'all'))).toEqual([]);
  });

  it('keeps Latin word boundaries and handles Unicode, URL escapes and URL separators', () => {
    const state = library([
      page('Democracy'), page('OCR识字'), page('résumé'), page('東京の地図'),
      page('encoded', { url: 'https://example.test/%E6%8A%A0%E5%9B%BE' }),
      page('repo', { url: 'https://github.com/example/rembg_tool' }),
      page('ｊｓｏｎ　ｆｏｒｍａｔｔｅｒ')
    ]);
    expect(titles(search(state, 'ocr', 'all'))).toEqual(['OCR识字']);
    expect(titles(search(state, 're\u0301sume\u0301', 'all'))).toEqual(['résumé']);
    expect(titles(search(state, '東京', 'all'))).toEqual(['東京の地図']);
    expect(titles(search(state, '抠图', 'all')).sort()).toEqual(['encoded', 'repo']);
    expect(pagePurpose(search(state, 'json格式化', 'all')[0]!)).toBe('格式化 JSON');
    expect(expandLocal('democracy')).toEqual([]);
  });

  it('finds a partially typed name from its beginning without expanding partial aliases', () => {
    const state = library([
      page('Squoosh'), page('danielgatis/rembg'), page('PhotoRoom'),
      page('摄影教程', { url: 'https://photo.example.test/' }), page('Democracy'), page('Ocracoke')
    ]);
    expect(titles(search(state, 'squo', 'all'))).toEqual(['Squoosh']);
    expect(titles(search(state, 'REMb', 'all'))).toEqual(['danielgatis/rembg']);
    expect(titles(search(state, 'photo', 'all'))).toEqual(['PhotoRoom', '摄影教程']);
    expect(search(state, 'ocr', 'all')).toEqual([]);
    expect(search(state, 'other', 'all', ['squo'])).toEqual([]);
  });

  it('prioritizes tools for a task and tutorials for a tutorial request, preserving constraints', () => {
    const state = library([
      page('抠图教程', { visitCount: 1_000_000, tabId: 7 }),
      page('rembg', { description: 'offline batch background removal', visitCount: 2 }),
      page('online background remover')
    ]);
    expect(search(state, '抠图', 'all')[0]?.title).toBe('rembg');
    expect(search(state, '抠图教程', 'all')[0]?.title).toBe('抠图教程');
    expect(titles(search(state, '批量离线抠图', 'all'))).toEqual(['rembg']);
    expect(expandLocal('批量离线抠图教程')).toContain('批量离线image cutout教程');
    expect(expandLocal('抠图')).not.toContain('去背景');
    expect(expandLocal('抠图')).not.toContain('remove background');
    expect(expandLocal('批量离线抠图教程').every((term) => term.startsWith('批量离线') && term.endsWith('教程'))).toBe(true);
  });

  it('adds genuine alternate and corrected matches without suggesting misspellings', () => {
    const state = library([page('rembg'), page('Image Cutout')]);
    expect(titles(search(state, '抠图', 'all'))).toEqual(['rembg']);
    expect(titles(search(state, '抠图', 'all', expandLocal('抠图'))).sort()).toEqual(['Image Cutout', 'rembg']);
    for (const typo of ['扣图', 'remove backgroud']) {
      expect(search(state, typo, 'all')).toEqual([]);
      expect(titles(search(state, typo, 'all', expandLocal(typo)))).toContain('rembg');
      expect(expandLocal('抠图')).not.toContain(typo);
    }
    expect(search(state, '批量抠图', 'all', ['rembg', 'image cutout'])).toEqual([]);
  });

  it('merges extra terms with the original results and preserves every query and fragment identity', () => {
    const pages = [
      page('original', { note: '原词' }),
      ...Array.from({ length: 7 }, (_, id) => page('expansion', { url: `https://example.test/item?q=${id}#part${id}` }))
    ];
    expect(search(library(pages), '原词', 'all', ['expansion', 'expansion'])).toHaveLength(8);
    expect(titles(search(library(pages), '原词', 'all'))).toEqual(['original']);
    expect(search(library(pages), '原词', 'all', ['expansion']).map((item) => item.url).sort()).toEqual(pages.map((item) => item.url).sort());
  });

  it('uses local calendar boundaries and excludes unknown, invalid and future times from dated ranges', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const today = new Date(2026, 11, 18).getTime();
    const yesterday = new Date(2026, 11, 17).getTime();
    const state = library([
      page('match today', { lastSeen: today }), page('match yesterday', { lastSeen: yesterday }),
      page('match earlier', { lastSeen: yesterday - 1 }), page('match unknown'),
      page('match invalid', { lastSeen: NaN }), page('match future', { lastSeen: Date.now() + 1 })
    ]);
    expect(titles(search(state, 'match', 'today'))).toEqual(['match today']);
    expect(titles(search(state, 'match', 'yesterday'))).toEqual(['match yesterday']);
    expect(titles(search(state, 'match', 'earlier'))).toEqual(['match earlier']);
    expect(search(state, 'match', 'all')).toHaveLength(6);
  });

  it('uses relevance before frequency and then frequency, recency and open status without bookmark bias', () => {
    const state = library([
      page('frequent', { description: 'needle', visitCount: 1_000_000 }),
      page('needle', { url: 'https://example.test/history', bookmarked: false, history: true }),
      page('needle', { url: 'https://example.test/frequent', visitCount: 10 }),
      page('needle', { url: 'https://example.test/recent', lastSeen: 10 }),
      page('needle', { url: 'https://example.test/open', tabId: 5, lastSeen: 10 })
    ], { historyEnabled: true });
    expect(search(state, 'needle', 'all').map((item) => item.url)).toEqual([
      'https://example.test/frequent', 'https://example.test/open', 'https://example.test/recent',
      'https://example.test/history', state.pages[0]!.url
    ]);
    expect(search({ ...state, historyEnabled: false }, 'needle', 'all')).toHaveLength(4);
  });

  it('uses notes and descriptions without inventing purposes from generic hosting domains', () => {
    const state = library([
      page('brand', { url: 'https://github.com/example/unknown', note: 'quantum notes' }),
      page('other', { description: 'quantum article', purpose: '已有准确用途' })
    ]);
    expect(search(state, 'quantum', 'all')).toHaveLength(2);
    expect(pagePurpose(search(state, 'brand', 'all')[0]!)).toBeUndefined();
    expect(pagePurpose(search(state, 'other', 'all')[0]!)).toBe('已有准确用途');
  });
});
