import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  Check, ChevronUp, CircleAlert, Eraser, FolderInput, MessageCircle, PencilLine, RotateCcw, Send, Settings, Sparkles, X
} from 'lucide-react';
import { purposeLimit, questionLimit } from '../../src/recall/save-types';
import type { SaveChange, SavedBookmark } from '../../src/recall/save-types';
import './save-editor.css';

// 图标只是装饰，不进按钮的可访问名称。
const icon = { className: 'se-icon', 'aria-hidden': true } as const;

interface SaveEditorProps {
  saved: SavedBookmark;
  onEdit: (change: SaveChange) => Promise<SavedBookmark>;
  onClose: () => void;
}

// 收藏的多半是当前网页，此时宿主页面就是目标；右键链接等其余情况显示标题，免得认错。
function showsTarget(saved: SavedBookmark): boolean {
  return document.referrer !== saved.url;
}

interface Turn {
  question: string;
  reply: string;
}

export function SaveEditor({ saved, onEdit, onClose }: SaveEditorProps) {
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
  const [chatting, setChatting] = useState(false);
  const history = useRef<HTMLUListElement>(null);
  const autoAsked = useRef(false);
  const editing = draft !== undefined;
  const ai = current.ai;
  const canAsk = ai?.status === 'ready' && !!ai.session;
  const fromAI = canAsk && !!ai.reply;
  const originalParent = useRef(saved.parentId);
  const moved = current.parentId !== originalParent.current;
  // AI 等待期间和失败后都先显示本机推荐并标成本机，AI 答复后换成 AI 的建议。
  const suggested = current.suggested?.id === current.parentId ? undefined : current.suggested;

  async function run(change: SaveChange): Promise<boolean> {
    // 上一次提交还没回来时不再发新的，避免回车连按重复提交。
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      const next = await onEdit(change);
      // 保存用途只回普通书签，AI 会话和它给的推荐要留着继续用。
      setCurrent(prev => 'purpose' in change
        ? { ...next, created: prev.created, ai: prev.ai,
            suggested: prev.ai?.status === 'ready' && prev.ai.reply ? prev.suggested : next.suggested }
        : { ...next, suggested: undefined });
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
    setPendingQuestion(text);
    setFailure(undefined);
    setError('');
    try {
      const next = await onEdit({ ask: text, session });
      // 推荐和手写用途可以同时返回，互不覆盖。
      setCurrent(prev => ({ ...prev, ai: next.ai, suggested: next.suggested }));
      setTurns(list => [...list, { question: text, reply: next.ai?.reply ?? '' }]);
    } catch (cause) {
      if (text) setCurrent(prev => prev.ai?.reply ? { ...prev, suggested: undefined } : prev);
      setFailure({ question: text, reason: cause instanceof Error ? cause.message : '请稍后再试' });
    } finally {
      setPendingQuestion(undefined);
    }
  }, [current.ai?.session, asking, onEdit]);

  // 挂载时自动问一次推荐；失败后只由用户点重试，不自动重发。
  useEffect(() => {
    if (autoAsked.current || saved.ai?.status !== 'ready' || !saved.ai.session) return;
    autoAsked.current = true;
    void ask('');
  }, [ask, saved.ai]);

  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [turns, chatting, unanswered]);

  // 只有保存成功才收起输入框，失败或中途移动文件夹都留着草稿。
  async function commit(value: string) {
    if (value === current.purpose) {
      setDraft(undefined);
      return;
    }
    if (await run({ purpose: value })) setDraft(undefined);
  }

  // 只有用户点按钮才移动；AI 给的推荐带上会话，本机推荐不带。
  function move() {
    if (!suggested) return;
    const session = fromAI ? current.ai?.session : undefined;
    void run(session ? { moveTo: suggested.id, session } : { moveTo: suggested.id });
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
    <div className="se" onKeyDown={onKeyDown}>
      <div className="se-head">
        <span className="se-state">
          <Check {...icon} />
          {moved ? '已移到' : current.created ? '已收藏' : '已在'}
        </span>
        <span className="se-folder" title={current.folder}>
          {current.folder}
        </span>
        {!moved && showsTarget(current) && (
          <span className="se-title" title={current.title}>
            {current.title}
          </span>
        )}
        <button type="button" className="se-close" aria-label="关闭" onClick={onClose}>
          <X {...icon} />
        </button>
      </div>

      {canAsk && (turns.length > 0 || (chatting && unanswered)) && (
        <div className={turns.length ? 'se-reply' : undefined}>
          {turns.length > 0 && (
            <span className="se-mark" aria-hidden="true">
              <Sparkles {...icon} /> AI
            </span>
          )}
          <ul className="se-chat" ref={history} aria-live="polite">
            {(chatting ? turns : turns.slice(-1)).map((turn, index) => (
              <li key={index}>
                {chatting && turn.question && <p className="se-q">{turn.question}</p>}
                <p className="se-a">{turn.reply || 'AI 没有给出说明'}</p>
              </li>
            ))}
            {chatting && unanswered && <li><p className="se-q">{unanswered}</p></li>}
          </ul>
        </div>
      )}

      {canAsk && asking && (
        <p className="se-note" role="status">
          <Sparkles aria-hidden="true" className="se-icon se-spin" />
          {turns.length ? 'AI 正在回复…' : '已收藏，AI 推荐中，本机推荐可先用…'}
        </p>
      )}

      {ai?.status === 'off' && (
        <p className="se-note">
          还没开启 AI 推荐。
          <button type="button" className="se-btn" onClick={() => void chrome.runtime.openOptionsPage()}>
            <Settings {...icon} />
            去设置
          </button>
        </p>
      )}

      {ai?.status === 'blocked' && ai.reply && <p className="se-note">{ai.reply}</p>}

      {canAsk && failure && (
        <p className="se-error" role="alert">
          <CircleAlert {...icon} />
          {failure.reason.startsWith('模型收藏推荐失败') ? '暂时没拿到 AI 建议，请检查模型设置。'
            : failure.reason === '模型请求超时' ? '模型响应超时，可稍后重试。' : failure.reason}
          <button type="button" className="se-btn" onClick={() => void ask(failure.question)}>
            <RotateCcw {...icon} />
            重试
          </button>
        </p>
      )}

      {canAsk && chatting && (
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
            <button type="button" className="se-btn" onClick={() => setDraft(undefined)}>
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
            <button type="button" className="se-btn" onClick={() => setDraft(current.purpose)}>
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
        {canAsk && (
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

      {suggested && (
        <button
          type="button"
          className="se-btn se-move"
          aria-label={`移到 ${suggested.path}`}
          title={suggested.path}
          disabled={busy || asking}
          onClick={move}
        >
          <FolderInput {...icon} />
          移到 <span className="se-path">{suggested.path}</span>
          <span className="se-tag" aria-hidden="true">{fromAI ? 'AI' : '本机'}</span>
        </button>
      )}
    </div>
  );
}
