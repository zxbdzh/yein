import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { purposeLimit } from '../../src/recall/save-types';
import type { SaveChange, SavedBookmark } from '../../src/recall/save-types';
import './save-editor.css';

interface SaveEditorProps {
  saved: SavedBookmark;
  onEdit: (change: SaveChange) => Promise<SavedBookmark>;
  onClose: () => void;
}

// 收藏的多半是当前网页，此时宿主页面就是目标；右键链接等其余情况显示标题，免得认错。
function showsTarget(saved: SavedBookmark): boolean {
  return document.referrer !== saved.url;
}

export function SaveEditor({ saved, onEdit, onClose }: SaveEditorProps) {
  const [current, setCurrent] = useState(saved);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editing = draft !== undefined;
  const suggested = current.suggested?.id === current.parentId ? undefined : current.suggested;

  async function run(change: SaveChange): Promise<boolean> {
    // 上一次提交还没回来时不再发新的，避免回车连按重复提交。
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      setCurrent(await onEdit(change));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
      return false;
    } finally {
      setBusy(false);
    }
  }

  // 只有保存成功才收起输入框，失败或中途移动文件夹都留着草稿。
  async function commit(value: string) {
    if (value === current.purpose) {
      setDraft(undefined);
      return;
    }
    if (await run({ purpose: value })) setDraft(undefined);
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

  return (
    <div className="se" onKeyDown={onKeyDown}>
      <div className="se-head">
        <span className="se-state">{current.created ? '已收藏' : '已在'}</span>
        <span className="se-folder" title={current.folder}>
          {current.folder}
        </span>
        {showsTarget(current) && (
          <span className="se-title" title={current.title}>
            {current.title}
          </span>
        )}
        <button type="button" className="se-close" aria-label="关闭" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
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
              保存
            </button>
            <button type="button" className="se-btn" onClick={() => setDraft(undefined)}>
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
              {current.purpose ? '改用途' : '补用途'}
            </button>
            {current.purpose && (
              <button type="button" className="se-btn" disabled={busy} onClick={() => void commit('')}>
                清空
              </button>
            )}
          </>
        )}
        {suggested && (
          <button
            type="button"
            className="se-btn"
            title={suggested.path}
            disabled={busy}
            onClick={() => void run({ moveTo: suggested.id })}
          >
            移到 {suggested.path}
          </button>
        )}
      </div>

      {error && (
        <p className="se-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
