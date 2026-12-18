import { afterEach, describe, expect, it, vi } from 'vitest';
import { expandLocal, pagePurpose, search } from '../../src/recall/search';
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
