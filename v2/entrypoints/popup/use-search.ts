import { useEffect, useMemo, useRef, useState } from 'react';
import { search } from '../../../src/recall/client';
import type { SearchQuery, SearchUpdate } from '../../../src/recall/search';
// WXT 会改写 import.meta.url，显式导入才能让 Vite 输出独立的线程脚本。
import SearchWorker from '../../../src/recall/search.worker?worker';
import type { Library, RecallPage } from '../../../src/recall/types';

interface Request {
  query: SearchQuery;
  source: Map<string, RecallPage>;
}

interface Result extends Request {
  historyEnabled: boolean;
  urls: string[];
}

// 普通页在历史批次间共用引用。只有合并了多来源或简介的页才需要比对内容。
function unchanged(before: RecallPage | undefined, page: RecallPage) {
  return before === page || (before && JSON.stringify(before) === JSON.stringify(page));
}

export function useSearch(state: Library | undefined, query: SearchQuery) {
  const historyEnabled = state?.historyEnabled;
  const source = useMemo(() => {
    const pages = new Map<string, RecallPage>();
    for (const page of state?.pages ?? []) pages.set(page.url, page);
    return pages;
  }, [state?.pages]);
  const submit = useRef<(request: Request) => void>();
  const [response, setResult] = useState<Result>();
  const result = response?.historyEnabled === historyEnabled ? response : undefined;
  const [fallback, setFallback] = useState(typeof Worker === 'undefined');

  // 授权边界变化时销毁旧线程，连同缓存和在途消息一起丢弃。
  useEffect(() => {
    setResult(undefined);
    if (fallback || historyEnabled === undefined) return;
    let worker: Worker;
    try {
      worker = new SearchWorker();
    } catch {
      setFallback(true);
      return;
    }
    let sent = new Map<string, RecallPage>();
    let running: Request | undefined;
    let next: Request | undefined;
    const stop = () => {
      submit.current = undefined;
      running = next = undefined;
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    };
    const fail = () => {
      stop();
      setFallback(true);
    };
    worker.onerror = worker.onmessageerror = fail;
    const send = (request: Request) => {
      const { source, query } = request;
      const upsert: RecallPage[] = [];
      const remove: string[] = [];
      // 按实际送达的快照求差，不按被合并掉的中间批次求差。纯按键只发送查询。
      if (source !== sent) {
        for (const page of source.values()) if (!unchanged(sent.get(page.url), page)) upsert.push(page);
        for (const url of sent.keys()) if (!source.has(url)) remove.push(url);
        sent = source;
      }
      running = request;
      try {
        worker.postMessage({ ...query, historyEnabled, upsert, remove } satisfies SearchUpdate);
      } catch {
        fail();
      }
    };
    worker.onmessage = ({ data: urls }: MessageEvent<string[]>) => {
      if (!running) return;
      // 同词回填可以先显示已核实的命中；旧词绝不覆盖新词。
      if (running.query.text && (!next || next.query === running.query)) setResult({ ...running, historyEnabled, urls });
      running = undefined;
      if (next) {
        const latest = next;
        next = undefined;
        send(latest);
      }
    };
    submit.current = request => {
      if (running) next = request;
      else send(request);
    };
    return stop;
  }, [fallback, historyEnabled]);

  useEffect(() => {
    if (!query.text) setResult(undefined);
    submit.current?.({ query, source });
  }, [query, source, historyEnabled]);

  const pages = useMemo(() => {
    if (!state) return [];
    // 空词只需最近四个标签；线程不可用时仍保留同一套本机检索能力。
    if (!query.text || fallback) return search(state, query.text, query.range, query.extraTerms);
    if (result?.query !== query) return [];
    const rows: RecallPage[] = [];
    for (const url of result.urls) {
      const page = source.get(url);
      if (page && unchanged(result.source.get(url), page)) rows.push(page);
    }
    return rows;
  }, [state, query, fallback, result, source]);
  const pending = !!state && !!query.text && !fallback && (result?.query !== query || result.source !== source);
  return { pages, pending, previousCount: result?.urls.length ?? 0 };
}
