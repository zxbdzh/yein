import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  Check, ChevronUp, CircleAlert, Eraser, FolderInput, MessageCircle, PencilLine, RotateCcw, Send, Settings, Sparkle, X
} from 'lucide-react';
import { folderNameLimit, purposeLimit, questionLimit, validFolderName } from '../../src/recall/save-types';
import type { SaveChange, SavedBookmark } from '../../src/recall/save-types';
import './save-editor.css';

// 图标只是装饰，不进按钮的可访问名称。
const icon = { className: 'se-icon', 'aria-hidden': true } as const;

function Signal({ waiting = false }: { waiting?: boolean }) {
  return <span className="se-signal" data-waiting={waiting} aria-hidden="true"><Sparkle {...icon} /></span>;
}

interface SaveEditorProps {
  saved: SavedBookmark;
  onEdit: (change: SaveChange) => Promise<SavedBookmark>;
  onClose: () => void;
  toast?: boolean;
  /** 嵌在搜索框里时用文字说明这个关闭只收起收藏区。 */
  closeLabel?: string;
}

// 收藏的多半是当前网页，此时宿主页面就是目标；右键链接等其余情况显示标题，免得认错。
function showsTarget(saved: SavedBookmark): boolean {
  return document.referrer !== saved.url;
}

// 模型回复无效时不该让人去查设置；连不上或被拒绝时重试也没用，要指向设置；页面被拦下时只说明原因。
function describeFailure(reason: string): { text: string; action: 'settings' | 'retry' | 'none' } {
  if (reason.includes('模型没有接受请求') || reason === '模型地址无效' || reason === '模型参数无效') {
    return { text: '没能连上模型，请到设置里检查接口地址、密钥和模型名。', action: 'settings' };
  }
  if (reason.includes('模型服务暂时不可用')) return { text: '模型服务暂时没有响应，可稍后重试。', action: 'retry' };
  if (reason.startsWith('模型收藏推荐失败')) return { text: '暂时没收到有效的建议，可稍后重试。', action: 'retry' };
  if (reason === '模型请求超时') return { text: '模型响应超时，可稍后重试。', action: 'retry' };
  if (reason.includes('不使用 AI 推荐')) return { text: reason, action: 'none' };
  return { text: reason, action: 'retry' };
}

interface Turn {
  question: string;
  reply: string;
  folder?: string;
}

export function SaveEditor({ saved, onEdit, onClose, toast = false, closeLabel }: SaveEditorProps) {
  const [current, setCurrent] = useState(saved);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<string>();
  const asking = pendingQuestion !== undefined;
  const [failure, setFailure] = useState<{ question: string; reason: string }>();
  const unanswered = pendingQuestion || failure?.question;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [folderName, setFolderName] = useState('');
  const [chatting, setChatting] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const history = useRef<HTMLUListElement>(null);
  const [slow, setSlow] = useState(false);
  const [held, setHeld] = useState(false);
  const [incoming, setIncoming] = useState<SavedBookmark>();
  const guards = useRef(new Set<string>());
  const request = useRef(0);
  const purposeButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const autoAsked = useRef(false);
  const editing = draft !== undefined;
  const ai = current.ai;
  const canAsk = ai?.status === 'ready' && !!ai.session;
  const problem = failure && { ...describeFailure(failure.reason), question: failure.question };
  const fromAI = canAsk && !!ai.reply;
  const originalParent = useRef(saved.parentId);
  const moved = current.parentId !== originalParent.current;
  const suggested = moved || current.suggested?.id === current.parentId ? undefined : current.suggested;
  const correcting = !!pendingQuestion;
  const lastFolder = turns.at(-2)?.folder;
  const revised = fromAI && lastFolder && suggested && lastFolder !== suggested.id;

  // 鼠标离开不能解开键盘焦点或按住状态，三者都结束才切换按钮和解释。
  function guard(kind: string, active: boolean) {
    if (active) guards.current.add(kind);
    else guards.current.delete(kind);
    setHeld(guards.current.size > 0);
  }
  useEffect(() => {
    const release = () => guard('press', false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setSlow(true), 3000);
    return () => window.clearTimeout(timer);
  }, [asking]);

  // 输入框卸载后焦点会掉到正文；收起后交还给同一行的用途按钮，键盘能接着操作。
  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    purposeButton.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (!incoming || held || busy || moved) return;
    setCurrent(prev => ({ ...prev, ai: incoming.ai, suggested: incoming.suggested }));
    setFolderName(incoming.ai?.proposal?.name ?? '');
    setTurns(list => [...list, { question: pendingQuestion ?? '', reply: incoming.ai?.reply ?? '', folder: incoming.suggested?.id }]);
    setIncoming(undefined);
    setPendingQuestion(undefined);
  }, [incoming, held, busy, moved, pendingQuestion]);

  async function run(change: SaveChange): Promise<boolean> {
    // 上一次提交还没回来时不再发新的，避免回车连按重复提交。
    if (busy) return false;
    if ('moveTo' in change || 'create' in change) {
      // 点击本机建议后，即使移动失败也不能复活旧推荐或用另一目录自动重试。
      request.current++;
      setIncoming(undefined);
      setPendingQuestion(undefined);
      setFailure(undefined);
      guards.current.clear();
      setHeld(false);
    }
    setBusy(true);
    setError('');
    try {
      const next = await onEdit(change);
      // 保存用途只回普通书签，AI 会话和它给的推荐要留着继续用。
      setCurrent(prev => 'purpose' in change
        ? { ...next, created: prev.created, ai: prev.ai,
            suggested: moved || prev.ai?.reply ? prev.suggested : next.suggested }
        : { ...next, created: prev.created, suggested: undefined });
      return true;
    } catch (cause) {
      if ('moveTo' in change) setCurrent(prev => ({ ...prev, suggested: undefined }));
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const ask = useCallback(async (text: string) => {
    const session = current.ai?.session;
    // 上一次提问还没回来时不再发新的。
    if (!session || asking) return;
    const ticket = ++request.current;
    // 主动纠正时旧按钮会卸载，不一定能收到离开或失焦事件。
    if (text) {
      setFolderName('');
      setCurrent(prev => prev.ai?.proposal ? { ...prev, ai: { ...prev.ai, proposal: undefined } } : prev);
      guards.current.clear();
      setHeld(false);
    }
    setSlow(false);
    setPendingQuestion(text);
    setFailure(undefined);
    setError('');
    try {
      const next = await onEdit({ ask: text, session });
      if (ticket === request.current) setIncoming(next);
    } catch (cause) {
      if (ticket !== request.current) return;
      if (text) setCurrent(prev => ({ ...prev, suggested: undefined }));
      setFailure({ question: text, reason: cause instanceof Error ? cause.message : '请稍后再试' });
      setPendingQuestion(undefined);
    }
  }, [current.ai?.session, asking, onEdit]);

  // 挂载时自动问一次推荐；失败后只由用户点重试，不自动重发。
  useEffect(() => {
    if (autoAsked.current || saved.ai?.status !== 'ready' || !saved.ai.session) return;
    autoAsked.current = true;
    void ask('');
  }, [ask, saved.ai]);

  useLayoutEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [turns, chatting, unanswered]);

  // 只量内容，让外层从当前高度过渡；收起再展开时不把隐藏的零高度当作新回复。
  useLayoutEffect(() => {
    const box = stage.current!;
    if (!window.ResizeObserver) return;
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      const size = entry?.borderBoxSize[0];
      // 浮窗还在观察根节点；同步改祖先高度会让本轮根节点通知无法送达。
      cancelAnimationFrame(frame);
      if (!size?.inlineSize) return;
      frame = requestAnimationFrame(() => {
        box.style.height = size.blockSize + 'px';
      });
    });
    observer.observe(box.firstElementChild!, { box: 'border-box' });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  // 只有保存成功才收起输入框，失败或中途移动文件夹都留着草稿。
  async function commit(value: string) {
    if (value === current.purpose) {
      closeDraft();
      return;
    }
    if (await run({ purpose: value })) closeDraft();
  }

  function closeDraft() {
    refocus.current = true;
    setDraft(undefined);
  }
  // 只有用户点按钮才移动；AI 给的推荐带上会话，本机推荐不带。
  function move() {
    if (!suggested || correcting || busy) return;
    const session = fromAI ? current.ai?.session : undefined;
    void run(session ? { moveTo: suggested.id, session } : { moveTo: suggested.id, path: suggested.path });
  }

  function send() {
    const text = question.trim();
    if (!text || asking || busy) return;
    setQuestion('');
    void ask(text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // 输入法组字中的回车和 Esc 归输入法。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
      event.preventDefault();
      void commit((draft ?? '').trim());
    }
  }

  function onQuestionKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // 输入法组字中的回车归输入法；普通回车只发问题，不落到用途保存。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    send();
  }

  return (
    <div className={toast ? 'se se-toast' : 'se'} onKeyDown={onKeyDown}>
      <div className="se-head">
        <span className="se-state">
          <Check {...icon} />
          {moved || current.created ? '已收藏' : '已在'}
        </span>
        {!moved && <span className="se-folder" title={current.folder}>{current.folderLabel || current.folder}</span>}
        {(moved || showsTarget(current)) && (
          <span className="se-title" title={current.title}>
            {current.title}
          </span>
        )}
        <button type="button" className={closeLabel ? 'se-close labeled' : 'se-close'} aria-label={closeLabel ? undefined : '关闭'} onClick={onClose}>
          <X {...icon} />
          {closeLabel}
        </button>
      </div>

      <div className="se-stage" ref={stage}>
        <div className="se-feedback">
          {!moved && canAsk && (turns.length > 0 || (chatting && unanswered)) && (
            <div className={turns.length ? 'se-reply' : undefined}>
              {turns.length > 0 && (
                <span className="se-mark">
                  <Signal /> {revised ? 'AI · 改荐' : 'AI'}
                </span>
              )}
              <ul className="se-chat" ref={history} aria-live="polite">
                {(chatting ? turns : turns.slice(-1)).map((turn, index) => (
                  <li key={chatting ? index : turns.length - 1}>
                    {chatting && turn.question && <p className="se-q">{turn.question}</p>}
                    <p className="se-a">{turn.reply || 'AI 没有给出说明'}</p>
                  </li>
                ))}
                {chatting && unanswered && <li><p className="se-q">{unanswered}</p></li>}
              </ul>
            </div>
          )}

          {canAsk && asking && (
            <div className="se-note se-wait" role="status">
              <Signal waiting={!incoming} />
              {incoming ? <>AI 已回复<button className="se-btn" type="button" onClick={() => {
                guards.current.clear();
                setHeld(false);
              }}>查看</button></> : correcting ? '正在根据你的说明调整…'
                : slow ? (suggested ? '还在等 AI，可先用本机建议' : '还在等 AI，书签已保存') : 'AI 推荐中…'}
            </div>
          )}

          {!moved && ai?.status === 'off' && (
            <p className="se-note">
              <span className="se-text">还没开启 AI 推荐。</span>
              <button type="button" className="se-btn" onClick={() => void chrome.runtime.openOptionsPage()}>
                <Settings {...icon} />
                去设置
              </button>
            </p>
          )}

          {!moved && ai?.status === 'blocked' && ai.reply && <p className="se-note">{ai.reply}</p>}

          {canAsk && problem && (
            <p className="se-error" role="alert">
              <CircleAlert {...icon} />
              <span className="se-text">{problem.text}</span>
              {problem.action === 'settings'
                ? <button type="button" className="se-btn" onClick={() => void chrome.runtime.openOptionsPage()}>
                  <Settings {...icon} />
                  去设置
                </button>
                : problem.action === 'retry' && <button type="button" className="se-btn" onClick={() => void ask(problem.question)}>
                  <RotateCcw {...icon} />
                  重试
                </button>}
            </p>
          )}

          {moved && question && <label className="se-note">未发送的草稿
            <input className="se-input" value={question} readOnly onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }} />
          </label>}
          {!moved && canAsk && chatting && (
            <div className="se-row se-compose">
              <input
                className="se-input"
                autoFocus
                value={question}
                maxLength={questionLimit}
                placeholder="说说想怎么改"
                aria-label="问 AI"
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={onQuestionKeyDown}
              />
              <button type="button" className="se-btn" disabled={asking || busy || !question.trim()} onClick={send}>
                <Send {...icon} />
                发送
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="se-row">
        {editing ? (
          <>
            <input
              className="se-input"
              readOnly={busy}
              autoFocus
              value={draft ?? ''}
              maxLength={purposeLimit}
              placeholder="这个网页用来做什么"
              aria-label="用途"
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="button" className="se-btn" disabled={busy} onClick={() => void commit((draft ?? '').trim())}>
              <Check {...icon} />
              保存
            </button>
            <button type="button" className="se-btn" onClick={closeDraft}>
              <X {...icon} />
              取消
            </button>
          </>
        ) : (
          <>
            {current.purpose && (
              <span className="se-purpose" title={current.purpose}>
                {current.purpose}
              </span>
            )}
            <button type="button" className="se-btn" ref={purposeButton} onClick={() => setDraft(current.purpose)}>
              <PencilLine {...icon} />
              {current.purpose ? '改用途' : '补用途'}
            </button>
            {current.purpose && (
              <button type="button" className="se-btn" disabled={busy} onClick={() => void commit('')}>
                <Eraser {...icon} />
                清空
              </button>
            )}
          </>
        )}
        {!moved && canAsk && (
          <button type="button" className="se-btn" aria-expanded={chatting} onClick={() => setChatting(open => !open)}>
            {chatting ? <ChevronUp {...icon} /> : <MessageCircle {...icon} />}
            {chatting ? '收起对话' : '聊一聊'}
          </button>
        )}
      </div>

      {error && (
        <p className="se-error" role="alert">
          <CircleAlert {...icon} />
          {error}
        </p>
      )}

      <div className="se-destination">
        <div>
          {moved ? (
            <div className="se-done" role="status">
              <Check {...icon} /><b>已移到</b><span>{current.folder}</span>
            </div>
          ) : correcting ? (
            <button type="button" className="se-btn se-move" disabled>正在重新推荐</button>
          ) : ai?.proposal && ai.session ? (
            <div className="se-create">
              <span>父目录：{ai.proposal.parent}</span>
              <label>新目录名
                <input className="se-input" value={folderName} readOnly={busy} maxLength={folderNameLimit}
                  onChange={event => setFolderName(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }} />
              </label>
              {folderName.trim() && !validFolderName(folderName) && <span role="alert">请填写单个目录名，不含斜杠</span>}
              <div className="se-row">
                <button type="button" className="se-btn" disabled={busy} onClick={() => {
                  setCurrent(prev => ({ ...prev, ai: { ...ai, proposal: undefined } }));
                  setError('');
                }}>取消</button>
                <button type="button" className="se-btn se-move" disabled={busy || !validFolderName(folderName)}
                  onClick={() => {
                    if (ai.proposal && ai.session) void run({ create: { proposal: ai.proposal.id, name: folderName.trim() }, session: ai.session });
                  }}><FolderInput {...icon} />新建并移入</button>
              </div>
            </div>
          ) : suggested && (
            <>
              <button type="button" className="se-btn se-move" aria-label={`移到 ${suggested.path}`}
                disabled={busy} onClick={move}
                onFocus={() => guard('focus', true)} onBlur={() => guard('focus', false)}
                onPointerEnter={() => guard('hover', true)} onPointerLeave={() => guard('hover', false)}
                onPointerDown={() => guard('press', true)}>
                <FolderInput {...icon} />移到
                <span className="se-path" key={suggested.id}>{suggested.label ?? suggested.path.split(' / ').at(-1)}</span>
                <span className="se-tag" aria-hidden="true">{fromAI ? 'AI' : '本机'}</span>
              </button>
              {suggested.path.includes(' / ') && <span className="se-full-path" aria-hidden="true">{suggested.path}</span>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
