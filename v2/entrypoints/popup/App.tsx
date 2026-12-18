import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pagePurpose } from '../../../src/recall/search';
import type { KeyboardEvent, MouseEvent, UIEvent } from 'react';
import {
  expandLocal,
  expandModel,
  openPage,
  openSettings,
  openShortcuts,
  search,
  setHistory,
  watchPopup
} from '../../../src/recall/client';
import type { PopupState, TimeRange } from '../../../src/recall/types';
import { currentTarget, editBookmark, pendingSave, saveCurrent } from '../../../src/recall/save-client';
import type { SaveTarget } from '../../../src/recall/save-client';
import type { SaveChange, SavedBookmark } from '../../../src/recall/save-types';
import { SaveEditor } from '../../components/SaveEditor';

const RANGES: [TimeRange, string][] = [
  ['all', '全部时间'],
  ['today', '今天'],
  ['yesterday', '昨天'],
  ['earlier', '更早']
];

// 折叠时主行高 56px，首尾用留白保留滚动条长度。跳到末行也只挂载相邻的结果。
const ROW_HEIGHT = 56;
const PAGE_SIZE = 40;
const OVERSCAN = 12;

const ICONS = {
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 7.6V12l3 2" />
    </>
  ),
  chev: <path d="M7 10l5 5 5-5" />,
  win: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M3 9h18" />
    </>
  )
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

function domainOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, ''));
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
  return <img className="fav" src={source} alt="" onError={() => setFailed(true)} />;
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
  if (days <= 0 || days === 1) return clock(value);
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

export default function App() {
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
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<SaveTarget>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedBookmark>();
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

  const bookmarked = !!target && !!state?.pages.some((page) => page.url === target.url && page.bookmarked);

  async function savePage() {
    if (!target || saving) return;
    setSaving(true);
    try {
      setSaved(await saveCurrent(target));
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
  const pages = useMemo(
    () => (state ? search(state, text, range, [...(localTerms ?? []), ...(modelTerms ?? [])]) : []),
    [state, text, range, localTerms, modelTerms]
  );
  // 选中行按网址锁定：历史分批加入、结果重排时不会悄悄换成别页。
  const anchored = anchor ? pages.findIndex((page) => page.url === anchor) : -1;
  const active = !pages.length ? 0 : anchored >= 0 ? anchored : Math.min(selected, pages.length - 1);
  const first = Math.max(0, Math.min(start, pages.length - PAGE_SIZE));
  const shown = pages.slice(first, first + PAGE_SIZE);
  const words = useMemo(
    () => [text, ...(localTerms ?? []), ...(modelTerms ?? [])].filter(Boolean),
    [text, localTerms, modelTerms]
  );

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || (!byKeyboard.current && !anchor)) return;
    const row = body.querySelector('.row.is-active');
    if (!row) {
      // 后到的历史可能把选中网址推到绘制范围外，同时移动视口和绘制起点。
      setStart(Math.max(0, active - OVERSCAN));
      body.scrollTop = active * ROW_HEIGHT;
    } else if (byKeyboard.current) {
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }, [active, anchor, expanded]);

  function select(index: number) {
    setSelected(index);
    setAnchor(pages[index]?.url);
  }

  function resetSelection() {
    byKeyboard.current = false;
    setSelected(0);
    setAnchor(undefined);
    setStart(0);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  // 改词或清空都会作废在途的模型请求，迟到的响应不再写入结果。
  function reset(next: string) {
    setQuery(next);
    setLocalTerms(undefined);
    setModelTerms(undefined);
    setModelConfirm(false);
    setModelBusy(false);
    resetSelection();
    setExpanded(undefined);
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
    void openPage(page, forceNew).catch(() => setNotice('无法打开这个网页'));
  }

  function toggleExpand(index: number) {
    const page = pages[index];
    if (!page) return;
    select(index);
    // 一次只展开一行。
    setExpanded(expanded === page.url ? undefined : page.url);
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
        ? '未发送搜索词，请到设置重新保存模型并授权'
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
    const target = event.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'SELECT') return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === 'Enter') {
        activate(active, true);
        event.preventDefault();
      }
      return;
    }
    const isExpandButton = tag === 'BUTTON' && target.classList.contains('exp');
    if (tag === 'BUTTON' && !isExpandButton) return;
    const input = inputRef.current;
    const inInput = target === input;
    // 光标在词中或正在选字时，方向键留给输入框编辑。
    const atEnd =
      !!input && inInput && input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const atStart = !!input && inInput && input.selectionStart === 0 && input.selectionEnd === 0;
    const current = pages[active];
    if (inInput && !atStart && !atEnd && event.key.startsWith('Arrow')) return;
    if (event.key === 'ArrowDown') {
      move(1);
      event.preventDefault();
    } else if (event.key === 'ArrowUp') {
      move(-1);
      event.preventDefault();
    } else if (event.key === 'ArrowRight' && (!inInput || atEnd)) {
      if (current) setExpanded(current.url);
      event.preventDefault();
    } else if (event.key === 'ArrowLeft' && (!inInput || atStart || atEnd) && current && expanded === current.url) {
      setExpanded(undefined);
      event.preventDefault();
    } else if (event.key === 'Enter' && tag !== 'BUTTON') {
      activate(active);
      event.preventDefault();
    } else if (event.key === 'Escape') {
      if (text) event.preventDefault();
      reset('');
      inputRef.current?.focus();
    }
  }

  function onRowClick(index: number, event: MouseEvent<HTMLDivElement>) {
    activate(index, event.ctrlKey || event.metaKey);
  }

  function onRowHover(index: number) {
    if (index === active || document.activeElement?.classList.contains('exp')) return;
    byKeyboard.current = false;
    select(index);
  }

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const top = Math.floor(element.scrollTop / ROW_HEIGHT);
    if (top < first + 4 || top > first + PAGE_SIZE - OVERSCAN) {
      setStart(Math.max(0, top - OVERSCAN));
    }
  }

  return (
    <section className="popup" role="dialog" aria-label="Siftmark 搜索" onKeyDown={onKeyDown}>
      <header className="hd">
        <div className="field">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            maxLength={500}
            placeholder="搜索打开过的网页"
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索"
            onChange={(event) => reset(event.target.value)}
          />
          {text && (
            <label className="range">
              <Icon name="clock" />
              <select
                aria-label="时间范围"
                value={range}
                onChange={(event) => {
                  setRange(event.target.value as TimeRange);
                  resetSelection();
                }}
              >
                {RANGES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <Icon name="chev" />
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
              {bookmarked ? '已收藏' : '收藏此页'}
            </button>
          )}
        </div>
      </header>

      <div className="sub">
        <span>
          {!state
            ? '正在读取标签和书签…'
            : !text
              ? <><span>最近切换过的标签</span>{!state.historyEnabled && ' · 搜书签和标签页'}</>
              : pages.length
                ? <>
                    <b>{pages.length}</b> 个网页
                  </>
                : '没有匹配的网页'}
          {state && text && !state.historyEnabled && !localTerms && !modelTerms && ' · 仅书签和标签页'}
          {state?.historyLoading && ' · 正在读取浏览历史…'}
          {state?.warning && ` · ${state.warning}`}
        </span>
        <span className="ops">
          {text && suggestions.length > 0 && (
            <span className="syn">
              {localTerms && <span className="terms" title={localTerms.join('、')}>已加搜 {localTerms.join('、')}</span>}
              <button type="button" className="chip" onClick={toggleLocal}>
                {localTerms ? '撤销换词' : '换个说法搜'}
              </button>
            </span>
          )}
          {text && state?.modelConfigured && (
            <span className="syn">
              {modelTerms && '模型换词已应用'}
              {modelBusy && '正在补搜…'}
              {modelConfirm && !modelBusy && '会把本次搜索词原文发给已配置的模型'}
              {modelBusy ? (
                <button type="button" className="chip" onClick={cancelModel}>
                  取消
                </button>
              ) : modelConfirm ? (
                <>
                  <button type="button" className="chip" onClick={() => void runModel()}>
                    发送
                  </button>
                  <button type="button" className="chip" onClick={cancelModel}>
                    取消
                  </button>
                </>
              ) : (
                <button type="button" className="chip" onClick={toggleModel}>
                  {modelTerms ? '撤销模型换词' : '用模型补搜'}
                </button>
              )}
            </span>
          )}
          {state && (
            <span className="syn">
              {state.historyEnabled && '已含浏览历史'}
              <button type="button" className="chip" onClick={() => void toggleHistory()}>
                {state.historyEnabled ? '收回' : '也搜浏览历史'}
              </button>
            </span>
          )}
          <button type="button" className="chip" onClick={() => void openSettings().catch(() => setNotice('无法打开设置'))}>
            设置
          </button>
        </span>
      </div>

      {saved && (
        <div className="save-slot">
          <SaveEditor
            key={saved.ai?.session ?? saved.id}
            saved={saved}
            onEdit={editSaved}
            onClose={() => {
              setSaved(undefined);
              inputRef.current?.focus();
            }}
          />
        </div>
      )}

      <div className="body" ref={bodyRef} onScroll={onScroll}>
        {shown.length > 0 ? (
          <ul className="list" style={{
            paddingTop: first * ROW_HEIGHT,
            paddingBottom: (pages.length - first - shown.length) * ROW_HEIGHT
          }}>
            {shown.map((page, offset) => {
              const index = first + offset;
              const purpose = pagePurpose(page);
              const isOpen = expanded === page.url;
              const sources = [
                page.tabId !== undefined && '已开标签',
                page.bookmarked && '书签',
                state?.historyEnabled && page.history && '浏览历史'
              ]
                .filter(Boolean)
                .join(' · ');
              const details: [string, string | undefined][] = [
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
                  <div
                    className="main"
                    onClick={(event) => onRowClick(index, event)}
                    onMouseMove={() => onRowHover(index)}
                  >
                    <Favicon url={page.url} />
                    <span className="tx">
                      <span className="ttl">
                        <Highlight text={page.title} words={words} />
                      </span>
                      <span className="meta">
                        <span className="dom">{domainOf(page.url)}</span>
                        {purpose && (
                          <>
                            <i className="sep">·</i>
                            <Highlight text={purpose} words={words} />
                          </>
                        )}
                      </span>
                    </span>
                    <span className="side">
                      {shortTime(page.lastSeen) && <span className="time">{shortTime(page.lastSeen)}</span>}
                      {page.tabId !== undefined && (
                        <span className="open">
                          <Icon name="win" />
                          已打开
                        </span>
                      )}
                      <button
                        type="button"
                        className="exp"
                        aria-expanded={isOpen}
                        aria-label={isOpen ? '收起详情' : '展开详情'}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleExpand(index);
                        }}
                      >
                        <Icon name="chev" />
                      </button>
                    </span>
                  </div>
                  {isOpen && (
                    <div className="more">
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
                <p className="e2">试试网站名、用途或记得的几个字</p>
              </>
            ) : (
              <>
                <p className="e1">没有其他打开的标签</p>
                <p className="e2">直接输入网址、标题或用途</p>
              </>
            )}
          </div>
        ) : null}
      </div>

      {notice && (
        <p className="note" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      <footer className="ft">
        <div className="keys">
          <span className="wm" aria-label="Siftmark">
            <span className="mark">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <path d="M15.6 6.4c-1-.8-2.3-1.2-3.8-1.2-2.6 0-4.5 1.3-4.5 3.3 0 4.5 8.4 2.2 8.4 6.9 0 2-1.9 3.5-4.6 3.5-1.8 0-3.4-.6-4.6-1.6" />
              </svg>
            </span>
          </span>
          <span>
            <kbd>↑↓</kbd>选择
          </span>
          <span>
            <kbd>→</kbd>展开<kbd>←</kbd>收起
          </span>
          <span>
            <kbd>↵</kbd>打开
          </span>
          <span>
            <kbd>Ctrl+↵</kbd>新开
          </span>
          <span>
            <kbd>esc</kbd>清空
          </span>
        </div>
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
              <button type="button" className="chip" onClick={() => void openShortcuts()}>
                设置快捷键
              </button>
            )}
          </span>
        )}
      </footer>
    </section>
  );
}
