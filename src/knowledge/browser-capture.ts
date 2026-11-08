import type { PageCapture } from '../capture/types';
import { knowledgeUrlAllowed } from './service';

interface CaptureTab { id?: number; url?: string; status?: string }
export interface KnowledgeTabs {
  query(query: object): Promise<CaptureTab[]>;
  get(id: number): Promise<CaptureTab>;
  create(input: { url: string; active: boolean }): Promise<CaptureTab>;
  remove(id: number): Promise<unknown>;
  sendMessage(id: number, message: object): Promise<unknown>;
}

export async function captureKnowledgePage(
  tabs: KnowledgeTabs,
  bookmark: { id: string; url: string },
  signal: AbortSignal
): Promise<PageCapture> {
  if (!knowledgeUrlAllowed(bookmark.url)) throw new Error('capture_blocked');
  signal.throwIfAborted();
  const existing = (await tabs.query({})).find(tab => tab.id !== undefined && sameUrl(tab.url, bookmark.url));
  const tab = existing ?? await tabs.create({ url: bookmark.url, active: false });
  const id = tab.id;
  if (id === undefined) throw new Error('capture_unavailable');
  try {
    const deadline = Date.now() + 15_000;
    while (true) {
      signal.throwIfAborted();
      const current = await tabs.get(id);
      if (current.url && !sameUrl(current.url, bookmark.url)) throw new Error('capture_redirected');
      if (current.status === 'complete') break;
      if (Date.now() >= deadline) throw new Error('capture_timeout');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let response: unknown;
    try {
      response = await Promise.race([
        tabs.sendMessage(id, { type: 'capture-knowledge-page' }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('capture_timeout')), 5000);
          onAbort = () => reject(signal.reason);
          signal.addEventListener('abort', onAbort, { once: true });
        })
      ]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    signal.throwIfAborted();
    if (!sameUrl((await tabs.get(id)).url, bookmark.url)) throw new Error('capture_redirected');
    if (!response || typeof response !== 'object' || !('text' in response) || !('policy' in response)) {
      throw new Error('capture_unavailable');
    }
    return response as PageCapture;
  } finally {
    if (!existing) await tabs.remove(id).catch(() => undefined);
  }
}

function sameUrl(left: string | undefined, right: string) {
  if (!left) return false;
  try {
    const first = new URL(left);
    const second = new URL(right);
    first.hash = ''; second.hash = '';
    return first.href === second.href;
  } catch { return false; }
}
