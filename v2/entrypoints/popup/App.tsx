import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pagePurpose } from '../../../src/recall/search';
import type { KeyboardEvent, UIEvent } from 'react';
import { AppWindow, Bookmark, ChevronDown, Clock3, CornerDownLeft, Ellipsis, History, Pencil, Search, Settings, Sparkles, X } from 'lucide-react';
import {
  expandLocal,
  expandModel,
  openPage,
  openSettings,
  openShortcuts,
  setHistory,
  watchPopup
} from '../../../src/recall/client';
import type { PopupState, RecallPage, TimeRange } from '../../../src/recall/types';
import { currentTarget, editBookmark, pendingSave, saveCurrent } from '../../../src/recall/save-client';
import type { SaveTarget } from '../../../src/recall/save-client';
import type { SaveChange, SavedBookmark } from '../../../src/recall/save-types';
import { SaveEditor } from '../../components/SaveEditor';
import { useSearch } from './use-search';

const RANGES: [TimeRange, string][] = [
  ['all', '全部时间'],
  ['today', '今天'],
  ['yesterday', '昨天'],
  ['earlier', '更早']
];

// 折叠行高与样式一致，滚动定位只依赖主行高度。
const ROW_HEIGHT = 54;
const PAGE_SIZE = 40;
const OVERSCAN = 12;

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
function domainOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return url;
  }
}

// 站点图标只走浏览器自带的本机缓存，不请求任何远程图片。
function faviconUrl(url: string): string | undefined {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return undefined;
  const params = new URLSearchParams({ pageUrl: url, size: '32' });
  return `${chrome.runtime.getURL('/_favicon/')}?${params.toString()}`;
}

function Favicon({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  const source = faviconUrl(url);
  if (!source || failed) {
    return (
      <span className="fav is-fallback" aria-hidden="true">
        {domainOf(url).charAt(0).toUpperCase()}
      </span>
    );
  }
  return <img className="fav" src={source} alt="" onError={() => setFailed(true)}
    onLoad={event => { if (!event.currentTarget.naturalWidth) setFailed(true); }} />;
}

function dayStart(value: Date): number {
  const copy = new Date(value);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

function daysAgo(time: number): number {
  return Math.round((dayStart(new Date()) - dayStart(new Date(time))) / 86400000);
}

function clock(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

// 时间未知的记录不显示时间，也不冒充某天访问过。
function shortTime(time?: number): string {
  if (!time || !Number.isFinite(time)) return '';
  const value = new Date(time);
  const days = daysAgo(time);
  if (days <= 0) return clock(value);
  if (days === 1) return '昨天';
  if (days < 7) return `周${WEEKDAYS[value.getDay()]}`;
  return `${value.getMonth() + 1}月${value.getDate()}日`;
}

function longTime(time?: number): string {
  if (!time || !Number.isFinite(time)) return '';
  const value = new Date(time);
  const days = daysAgo(time);
  if (days <= 0) return `今天 ${clock(value)}`;
  if (days === 1) return `昨天 ${clock(value)}`;
  return `${value.getMonth() + 1}月${value.getDate()}日 周${WEEKDAYS[value.getDay()]} ${clock(value)}`;
}

function splitWords(text: string, words: string[]): { text: string; hit: boolean }[] {
  const terms = [...new Set(words.map((word) => word.trim()).filter(Boolean))].sort(
    (left, right) => right.length - left.length
  );
  if (!terms.length) return [{ text, hit: false }];
  const pattern = new RegExp(
    `(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi'
  );
  return text
    .split(pattern)
    .filter(Boolean)
    .map((part) => ({ text: part, hit: terms.some((term) => term.toLowerCase() === part.toLowerCase()) }));
}

function Highlight({ text, words }: { text: string; words: string[] }) {
  return (
    <>
      {splitWords(text, words).map((part, index) =>
        part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>
      )}
    </>
  );
}

// 只在绘制的结果里比较原文，避免每次按方向键都分析整座书签库。
function cluesFor(rows: RecallPage[], words: string[]) {
  const candidates = rows.map(page => {
    const notes = [page.note, page.description, ...(page.otherTitles ?? []), ...(page.otherPurposes ?? [])]
      .flatMap(value => value?.split(/[。！？；\n]/u) ?? []).map(s => s.trim()).filter(s => s && s !== page.title);
    const hit = (s: string) => words.some(w => s.toLowerCase().includes(w.toLowerCase()));
    const purpose = pagePurpose(page);
    return [...notes.filter(hit), ...notes, ...(purpose ? [purpose] : [])];
  });
  const counts = new Map<string, number>();
  for (const list of candidates) for (const s of new Set(list)) counts.set(s, (counts.get(s) ?? 0) + 1);
  return rows.map((page, i) => {
    // 同址另一条书签写下的用途也列出来，搜到它时看得到为什么命中。
    const purposes = [page.hasSavedPurpose ? page.purpose : undefined, ...(page.otherPurposes ?? [])].filter(Boolean).join(' · ');
    return purposes || candidates[i]?.find(s => counts.get(s) === 1);
  });
}

export default function App({ onDismiss }: { onDismiss?: () => void } = {}) {
  const [state, setState] = useState<PopupState>();
  const [query, setQuery] = useState('');
  const [range, setRange] = useState<TimeRange>('all');
  const [localTerms, setLocalTerms] = useState<string[]>();
  const [modelTerms, setModelTerms] = useState<string[]>();
  const [modelConfirm, setModelConfirm] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [selected, setSelected] = useState(0);
  const [anchor, setAnchor] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [start, setStart] = useState(0);
  const [extra, setExtra] = useState(0);
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<SaveTarget>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedBookmark>();
  const [folded, setFolded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [closing, setClosing] = useState<string>();
  const menuRef = useRef<HTMLDivElement>(null);
  const checkedPending = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const byKeyboard = useRef(false);
  const modelRun = useRef(0);
  const modelAbort = useRef<AbortController>();

  useEffect(() => {
    inputRef.current?.focus();
    return watchPopup(setState);
  }, []);

  // 网页内提示显示不了时回执留在后台，弹窗打开后只取一次。
  useEffect(() => {
    if (checkedPending.current) return;
    checkedPending.current = true;
    void currentTarget()
      .then(async (found) => {
        if (!found) return;
        const pending = await pendingSave(found.tabId).catch(() => undefined);
        setTarget(found);
        setSaved(pending);
      })
      .catch(() => {
        /* 取不到当前网页就不显示收藏入口。 */
      });
  }, []);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [menu]);

  const bookmarked = useMemo(() => !!target && !!state?.pages.some(page => page.url === target.url && page.bookmarked),
    [state?.pages, target]);

  async function savePage() {
    if (!target || saving) return;
    setSaving(true);
    try {
      setSaved(await saveCurrent(target));
      setFolded(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '无法收藏这个网页');
    } finally {
      setSaving(false);
    }
  }

  async function editSaved(change: SaveChange) {
    if (!saved) throw new Error('没有可编辑的收藏');
    const { id, url, parentId } = saved;
    const next = await editBookmark({ id, url, parentId }, change);
    if ('ask' in change) return next;
    // 关闭或切换收藏后，迟到的保存结果不能重新打开旧编辑器。
    setSaved(latest => latest === saved ? { ...next, ai: saved.ai } : latest);
    return next;
  }

  useEffect(() => () => modelAbort.current?.abort(), []);

  const text = query.trim();
  const suggestions = useMemo(() => (text ? expandLocal(text) : []), [text]);
  const request = useMemo(() => ({ text, range, extraTerms: [...(localTerms ?? []), ...(modelTerms ?? [])] }),
    [text, range, localTerms, modelTerms]);
  const { pages, pending } = useSearch(state, request);
  const [waitingHeight, setWaitingHeight] = useState<number>();
  const waiting = pending && !pages.length;
  // 选中行按网址锁定：历史分批加入、结果重排时不会悄悄换成别页。
  const anchored = anchor ? pages.findIndex((page) => page.url === anchor) : -1;
  const active = !pages.length ? 0 : anchored >= 0 ? anchored : Math.min(selected, pages.length - 1);
  const first = Math.max(0, Math.min(start, pages.length - PAGE_SIZE));
  const shown = useMemo(() => pages.slice(first, first + PAGE_SIZE), [pages, first]);
  const openIndex = expanded ? pages.findIndex(page => page.url === expanded) : -1;
  // 展开的详情比一行高：占位和滚动定位都要算进去，否则它离开绘制范围时列表会跳。
  const offsetOf = useCallback((index: number) => index * ROW_HEIGHT + (openIndex >= 0 && index > openIndex ? extra : 0), [openIndex, extra]);
  const words = useMemo(
    () => [text, ...text.split(/\s+/), ...(localTerms ?? []), ...(modelTerms ?? [])].filter(Boolean),
    [text, localTerms, modelTerms]
  );
  const clues = useMemo(() => cluesFor(shown, words), [shown, words]);
  const current = pages[active];
  const inline = pages.length <= 2;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || (!byKeyboard.current && !anchor)) return;
    const row = body.querySelector('.row.is-active');
    if (!row) {
      // 后到的历史可能把选中网址推到绘制范围外，同时移动视口和绘制起点。
      setStart(Math.max(0, active - OVERSCAN));
      body.scrollTop = offsetOf(active);
    } else if (byKeyboard.current) {
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }, [active, anchor, expanded, offsetOf]);

  // 没有入场动画时不会触发 animationend，展开后直接量一次。
  useLayoutEffect(() => {
    const more = bodyRef.current?.querySelector('.row.is-open .more');
    setExtra(more ? more.getBoundingClientRect().height : 0);
  }, [expanded, pages]);
  function select(index: number) {
    setClosing(undefined);
    setExpanded(undefined);
    setExtra(0);
    setSelected(index);
    setAnchor(pages[index]?.url);
  }

  function resetSelection() {
    setClosing(undefined);
    setExpanded(undefined);
    setExtra(0);
    byKeyboard.current = false;
    setSelected(0);
    setAnchor(undefined);
    setStart(0);
    const body = bodyRef.current;
    if (body) {
      // 空状态、最近标签和展开行的实际高度都无法由命中数量推算。连打期间只保留高度。
      if (!waiting) setWaitingHeight(body.offsetHeight);
      body.scrollTop = 0;
    }
  }

  // 改词或清空都会作废在途的模型请求，迟到的响应不再写入结果。
  function reset(next: string) {
    setMenu(false);
    if (saved && next.trim()) setFolded(true);
    setQuery(next);
    setLocalTerms(undefined);
    setModelTerms(undefined);
    setModelConfirm(false);
    setModelBusy(false);
    resetSelection();
    setNotice('');
    if (!next.trim()) setRange('all');
    modelRun.current += 1;
    modelAbort.current?.abort();
  }

  function move(delta: number) {
    if (!pages.length) return;
    byKeyboard.current = true;
    select((active + delta + pages.length) % pages.length);
  }

  function activate(index: number, forceNew = false) {
    const page = pages[index];
    if (!page) return;
    void openPage(page, forceNew).then(onDismiss).catch(() => setNotice('无法打开这个网页'));
  }

  function toggleExpand(index: number) {
    const page = pages[index];
    if (!page) return;
    select(index);
    if (expanded === page.url) collapse();
    else setExpanded(page.url);
  }

  function collapse() {
    // 退场内容不再参与交互；换行或重新展开可立即打断。
    if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) setClosing(expanded);
    setExpanded(undefined);
    setExtra(0);
  }

  function toggleLocal() {
    setLocalTerms(localTerms ? undefined : suggestions);
    resetSelection();
    inputRef.current?.focus();
  }

  function toggleModel() {
    inputRef.current?.focus();
    if (modelTerms) {
      setModelTerms(undefined);
      resetSelection();
      setNotice('已撤销模型换词');
      return;
    }
    setModelConfirm(true);
  }

  function cancelModel() {
    modelRun.current += 1;
    modelAbort.current?.abort();
    setModelBusy(false);
    setModelConfirm(false);
    setNotice('已取消模型补搜，原有结果保留');
    inputRef.current?.focus();
  }

  async function runModel() {
    const controller = new AbortController();
    const run = ++modelRun.current;
    modelAbort.current = controller;
    setModelConfirm(false);
    setModelBusy(true);
    inputRef.current?.focus();
    setNotice('');
    try {
      const terms = await expandModel(text, controller.signal);
      if (run !== modelRun.current) return;
      if (terms.length) setModelTerms(terms);
      setNotice(terms.length ? `已在本机加搜 ${terms.join('、')}` : '模型没有给出新说法，原有结果不变');
    } catch (error) {
      if (run !== modelRun.current) return;
      // Chromium 撤销全部网站访问时也可能一并收回模型站点，不能在后台自动申请。
      setNotice(error instanceof DOMException && error.name === 'NotAllowedError'
        ? '模型网站授权失效，未应用补搜词。请到设置重新保存模型并授权'
        : '模型补搜失败，原有结果保留');
    } finally {
      if (run === modelRun.current) setModelBusy(false);
    }
  }

  async function toggleHistory() {
    const want = !state?.historyEnabled;
    try {
      const granted = await setHistory(want);
      setNotice(
        granted === want
          ? want
            ? '已授权浏览历史'
            : '已收回浏览历史'
          : granted ? '未能收回授权，仍会搜索浏览历史' : '未获得历史授权，仍可搜书签和标签页'
      );
    } catch {
      setNotice('无法更改历史授权');
    }
    inputRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // 收藏编辑器里的按键归编辑器，搜索的方向键和回车不受影响。
    if ((event.target as HTMLElement).closest('.se')) return;
    // 输入法组字中的按键归输入法，避免误开或误清空。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && (menu || modelConfirm || modelBusy)) {
      event.preventDefault();
      if (menu) setMenu(false);
      else cancelModel();
      inputRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement;
    const tag = target.tagName;
    if (event.key === 'Escape' && text) {
      event.preventDefault();
      reset('');
      inputRef.current?.focus();
      return;
    }
    if (tag === 'SELECT' || (tag === 'BUTTON' && !target.classList.contains('exp'))) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === 'Enter') {
        activate(active, true);
        event.preventDefault();
      }
      return;
    }
    const input = inputRef.current;
    const inInput = target === input;
    // 光标在词中或正在选字时，方向键留给输入框编辑。
    const atEnd =
      !!input && inInput && input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const atStart = !!input && inInput && input.selectionStart === 0 && input.selectionEnd === 0;
    if (inInput && !atStart && !atEnd && event.key.startsWith('Arrow')) return;
    if (event.key === 'ArrowDown') {
      move(1);
      event.preventDefault();
    } else if (event.key === 'ArrowUp') {
      move(-1);
      event.preventDefault();
    } else if (event.key === 'ArrowRight' && (!inInput || atEnd)) {
      setClosing(undefined);
      if (current) {
        byKeyboard.current = true;
        setAnchor(current.url);
        setExpanded(current.url);
      }
      event.preventDefault();
    } else if (event.key === 'ArrowLeft' && (!inInput || atStart || atEnd) && current && expanded === current.url) {
      collapse();
      event.preventDefault();
    } else if (event.key === 'Enter' && tag !== 'BUTTON') {
      activate(active);
      event.preventDefault();
    }
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const scrollTop = element.scrollTop;
    // 展开行已在视口上方时，滚动位置要先扣掉它多出的高度才对应到行号。
    const top = Math.floor((scrollTop - (openIndex >= 0 && scrollTop >= offsetOf(openIndex + 1) ? extra : 0)) / ROW_HEIGHT);
    if (top < first + 4 || top > first + PAGE_SIZE - OVERSCAN) {
      const next = Math.max(0, top - OVERSCAN);
      // 滚远后带焦点的行会被换出绘制范围；浏览器移除焦点元素时会按它旧位置往回拨 scrollTop，末尾几行被藏住，先主动移走焦点。
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        const row = active.closest('.row');
        const index = row?.parentElement ? first + Array.prototype.indexOf.call(row.parentElement.children, row) : -1;
        if (index >= 0 && (index < next || index >= next + PAGE_SIZE)) active.blur();
      }
      setStart(next);
    }
  }

  const localAction = text && suggestions.length > 0 && (
    <button type="button" className="chip" onClick={toggleLocal}>{localTerms ? '撤销换词' : '换个说法搜'}</button>
  );
  const modelAction = text && state?.modelConfigured && !modelConfirm && !modelBusy && (
    <button type="button" className="chip" onClick={toggleModel}>
      <Sparkles aria-hidden="true" />{modelTerms ? '撤销模型换词' : '用模型补搜'}
    </button>
  );
  const historyAction = state && (
    <button type="button" className="chip" onClick={() => void toggleHistory()}>
      <History aria-hidden="true" />{state.historyEnabled ? '收回历史授权' : '也搜浏览历史'}
    </button>
  );

  return (
    <section className="popup" role="dialog" aria-modal={onDismiss ? true : undefined} aria-label="页引 搜索" onKeyDown={onKeyDown}>
      <header className="hd">
        <div className="field">
          <Search aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            maxLength={500}
            placeholder="搜索打开过的网页"
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索"
            aria-describedby="scope"
            onChange={(event) => reset(event.target.value)}
          />
          {text && <button type="button" aria-label="清空搜索" onClick={() => { reset(''); inputRef.current?.focus(); }}><X /></button>}
          {text && (
            <label className="range">
              <Clock3 aria-hidden="true" />
              <select
                aria-label="时间范围"
                value={range}
                onChange={(event) => {
                  setRange(event.target.value as TimeRange);
                  resetSelection();
                  inputRef.current?.focus();
                }}
              >
                {RANGES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" />
            </label>
          )}
          {!text && target && target.url !== saved?.url && (
            <button
              type="button"
              className="chip"
              title={bookmarked ? '查看目录、补用途。已开启 AI 推荐时会重新询问模型' : state?.saveShortcut ? '收藏此页 · ' + state.saveShortcut : '收藏此页'}
              disabled={saving}
              onClick={() => void savePage()}
            >
              <Bookmark aria-hidden="true" fill={bookmarked ? 'currentColor' : 'none'} />
              {bookmarked ? '已收藏' : '收藏此页'}
            </button>
          )}
          <div className="tools" ref={menuRef}>
            <button type="button" aria-label="更多操作" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis /></button>
            {menu && (
              <div className="menu" role="group" aria-label="搜索操作" onClick={() => setMenu(false)}>
                {!inline && !localTerms && localAction}
                {(text || state?.historyEnabled) && historyAction}
                <button type="button" className="chip" onClick={() => void openSettings().then(onDismiss).catch(() => setNotice('无法打开设置'))}>
                  <Settings aria-hidden="true" />设置
                </button>
              </div>
            )}
          </div>
          {onDismiss && !text && <button type="button" aria-label="关闭搜索" onClick={onDismiss}><X /></button>}
        </div>
      </header>

      <div className="sub">
        <span id="scope" role="status">
          {!state ? '正在读取标签和书签…' : <>
            {!text ? <span>最近切换过的标签</span> : <b>{waiting ? '搜索中…' : pages.length + ' 个网页'}</b>}
            <span className="scope">{state.historyEnabled ? '书签、标签页和历史' : '仅书签和标签页'}</span>
          </>}
          {state?.historyLoading && ' · 正在读取浏览历史…'}
          {state?.warning && ' · ' + state.warning}
        </span>
        {!text && !state?.historyEnabled && historyAction}
        {!modelConfirm && !modelBusy && <span className="ops">
          {localTerms && <span className="terms" title={localTerms.join('、')}>已加搜 {localTerms.join('、')}</span>}
          {(inline || localTerms) && localAction}
          {modelAction}
        </span>}
      </div>
      {(modelConfirm || modelBusy) && <div className="ask" role="status">
        <Sparkles aria-hidden="true" />{modelBusy ? '正在补搜…' : '会把本次搜索词原文发给已配置的模型'}
        {!modelBusy && <button type="button" className="chip" onClick={() => void runModel()}>发送</button>}
        <button type="button" className="chip" onClick={cancelModel}>取消</button>
      </div>}

      {saved && folded && <button type="button" className="resume" onClick={() => setFolded(false)}>
        <Bookmark aria-hidden="true" />已收藏 · 继续整理 <ChevronDown aria-hidden="true" />
      </button>}
      {saved && (
        <div className="save-slot" hidden={folded}>
          <SaveEditor
            key={saved.ai?.session ?? saved.id}
            saved={saved}
            onEdit={editSaved}
            closeLabel="收起"
            onClose={() => {
              setSaved(undefined);
              inputRef.current?.focus();
            }}
          />
        </div>
      )}

      <div className="body" ref={bodyRef} onScroll={onScroll} aria-busy={pending}
        style={waiting ? { height: waitingHeight } : undefined}>
        {!waiting && (shown.length > 0 ? (
          <ul className="list" style={{
            paddingTop: offsetOf(first),
            paddingBottom: (pages.length - first - shown.length) * ROW_HEIGHT + (openIndex >= first + shown.length ? extra : 0)
          }}>
            {shown.map((page, offset) => {
              const index = first + offset;
              const clue = clues[offset];
              const isOpen = expanded === page.url;
              const sources = [
                page.tabId !== undefined && '已开标签',
                page.bookmarked && '书签',
                state?.historyEnabled && page.history && '浏览历史'
              ]
                .filter(Boolean)
                .join(' · ');
              const details: [string, string | undefined][] = [
                ['标题', page.title],
                ['网址', page.url],
                ['用途', page.hasSavedPurpose || page.purpose !== page.description ? page.purpose : undefined],
                ['其他用途', page.otherPurposes?.join(' · ')],
                ['简介', page.description],
                ['其他标题', page.otherTitles?.join(' · ')],
                ['书签说明', page.note],
                ['来源', sources],
                // 来路属于私人线索，收回授权后不再展示。
                ['来路', state?.historyEnabled ? page.referrer : undefined],
                ['时间', longTime(page.lastSeen)]
              ];
              return (
                <li
                  key={page.url}
                  aria-posinset={index + 1}
                  aria-setsize={pages.length}
                  className={`row${index === active ? ' is-active' : ''}${isOpen ? ' is-open' : ''}`}
                >
                  <button type="button" className="main" aria-current={index === active ? 'true' : undefined}
                    onClick={event => activate(index, event.ctrlKey || event.metaKey)}>
                    <Favicon url={page.url} />
                    <span className="tx">
                      <span className="ttl" title={page.title}><Highlight text={page.title} words={words} /></span>
                      <span className="meta">
                        {clue && <span className="clue" title={clue}>
                          {page.hasSavedPurpose && <Pencil aria-label="手写用途" />}<span><Highlight text={clue} words={words} /></span>
                        </span>}
                        <span className="dom" title={page.url}>{domainOf(page.url)}</span>
                      </span>
                    </span>
                    <span className="side">
                      {page.tabId !== undefined ? <span className="open"><AppWindow aria-hidden="true" />已打开</span>
                        : page.bookmarked ? <Bookmark aria-label="书签" /> : state?.historyEnabled && page.history ? <History aria-label="浏览历史" /> : null}
                      {shortTime(page.lastSeen) && <span className="time" title={longTime(page.lastSeen)}>{shortTime(page.lastSeen)}</span>}
                    </span>
                  </button>
                  <button type="button" className="exp" aria-expanded={isOpen}
                    aria-label={isOpen ? '收起详情' : '展开详情'} onClick={() => toggleExpand(index)}>
                    <ChevronDown aria-hidden="true" />
                  </button>
                  {(isOpen || closing === page.url) && (
                    <div className="more" aria-hidden={!isOpen} onAnimationEnd={event => {
                      if (!isOpen) setClosing(undefined);
                      if (isOpen) setExtra(event.currentTarget.getBoundingClientRect().height);
                      else if (byKeyboard.current) event.currentTarget.closest('li')?.scrollIntoView?.({ block: 'nearest' });
                    }}>
                      <div>
                      <dl>
                        {details.map(([label, value]) =>
                          value ? (
                            <div key={label} style={{ display: 'contents' }}>
                              <dt>{label}</dt>
                              <dd className={label === '简介' ? 'brief' : undefined}>{value}</dd>
                            </div>
                          ) : null
                        )}
                      </dl>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : state ? (
          <div className="empty">
            {text ? (
              <>
                <p className="e1">没找到「{text}」</p>
                <p className="e2">{range === 'all' ? '试试网站名、用途或记得的几个字' : '试试把时间换成「全部时间」'}</p>
              </>
            ) : (
              <>
                <p className="e1">没有其他打开的标签</p>
                <p className="e2">直接输入网址、标题或用途</p>
              </>
            )}
          </div>
        ) : null)}
      </div>

      {notice && (
        <p className="note" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      <footer className="ft">
        <div className="keys">
          <img src="/icons/yein-32.png" alt="页引" width="18" height="18" />
          {current && <span><kbd>↑</kbd><kbd>↓</kbd>选择</span>}
          {current && <span>{expanded ? <><kbd>←</kbd>收起</> : <><kbd>→</kbd>详情</>}</span>}
          {text && <span><kbd>Esc</kbd>清空</span>}
          {current && <span className="new-tab"><kbd>Ctrl</kbd><kbd>↵</kbd>新开</span>}
        </div>
        {text && current && <button className="go" type="button" onClick={() => activate(active)}>
          {current.tabId !== undefined ? '切回标签' : '打开网页'}
          <CornerDownLeft aria-hidden="true" />
        </button>}
        {!text && state && (
          <span className="sum">
            {state.shortcut ? (
              <>
                唤起{' '}
                {state.shortcut.split('+').map((part) => (
                  <kbd key={part}>{part}</kbd>
                ))}
              </>
            ) : (
              <button type="button" className="chip" onClick={() => void openShortcuts().then(onDismiss).catch(() => setNotice('无法打开快捷键设置'))}>
                设置快捷键
              </button>
            )}
          </span>
        )}
      </footer>
    </section>
  );
}
