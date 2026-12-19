import { useEffect, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { catalogMatch, listEndpointModels, loadCatalog, matchProvider } from '../../../src/recall/client';
import type { CatalogMatch, CatalogProvider, ModelSettings } from '../../../src/recall/types';

type Entry = { name: string; label?: string; match?: CatalogMatch };
export interface PickerRequest {
  manual: boolean;
  items: Promise<Entry[]>;
}

// 读取接口要在点击手势里申请权限，不等到渲染面板。目录只在选中或手动匹配时读取。
export function readChoices(draft: ModelSettings, manual: boolean): PickerRequest {
  if (!manual) return { manual, items: listEndpointModels(draft).then(names => names.map(name => ({ name }))) };
  return { manual, items: loadCatalog().then(providers => catalogEntries(providers, draft.endpoint)) };
}

function catalogEntries(providers: CatalogProvider[], endpoint: string) {
  const preferred = matchProvider(endpoint, providers);
  const ordered = preferred ? [preferred, ...providers.filter(p => p !== preferred)] : providers;
  return ordered.flatMap(provider => provider.models.map(model => ({
    name: model.id, label: model.name + ' · ' + provider.name, match: catalogMatch(provider, model)
  })));
}

interface Props {
  request: PickerRequest;
  model: string;
  onPick: (entry: Entry) => void;
  onClose: () => void;
  onRetry: () => void;
}

export default function ModelPicker({ request, model, onPick, onClose, onRetry }: Props) {
  const { manual, items } = request;
  const [entries, setEntries] = useState<Entry[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    setEntries(undefined);
    setError('');
    setQuery('');
    setIndex(0);
    input.current?.focus();
    items.then(data => { if (live) setEntries(data); }, cause => {
      if (live) setError(cause instanceof Error ? cause.message : '读取失败，请重试');
    });
    return () => { live = false; };
  }, [items]);

  const keywords = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const results = keywords.length ? entries?.filter(entry => {
    const text = [entry.name, entry.label, entry.match?.provider].join(' ').toLowerCase();
    return keywords.every(word => text.includes(word));
  }) : entries;
  // 目录可有上万条，只渲染当前页；继续用方向键可以选到后面的项。
  const count = results?.length ?? 0;
  const first = manual ? Math.floor(index / 60) * 60 : 0;
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [index, query, entries]);

  return (
    <div className="picker" id="picker">
      <div className="filter">
        <Search aria-hidden="true" />
        <input ref={input} role="combobox" aria-expanded={!!count} aria-controls="models"
          aria-activedescendant={count ? 'choice-' + index : undefined}
          aria-label={manual ? '搜索 models.dev' : '筛选接口模型'}
          placeholder={manual ? '搜索模型或服务商' : '输入关键词筛选'}
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || !count) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
            } else if (event.key === 'Enter' && results?.[index]) {
              event.preventDefault();
              onPick(results[index]);
            }
          }} />
        {entries && <span>{count} 项</span>}
        <button type="button" aria-label="收起" onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      {manual && <p className="hint">{model ? '仅替换资料和输出上限，不改模型名称。' : '模型名称为空，将采用所选条目的名称。'}</p>}
      {error ? <p className="bad" role="alert"><span>{error}</span> <button type="button" onClick={onRetry}>重试</button></p>
        : !entries ? <p role="status">{manual ? '正在读取目录…' : '正在读取接口模型…'}</p>
        : !count && <p role="status">{entries.length ? '没有匹配的模型' : manual ? '目录没有可用条目' : '接口没有返回任何模型'}</p>}
      <ul id="models" className="models" role="listbox" aria-label={manual ? '模型资料' : '接口模型'}>
        {results?.slice(first, manual ? first + 60 : undefined).map((entry, i) => (
          <li key={first + i} role="option" id={'choice-' + (first + i)} aria-selected={first + i === index}
            aria-posinset={first + i + 1} aria-setsize={count} onClick={() => onPick(entry)}>
            <span>{entry.name}</span>
            {entry.label && <small>{entry.label}</small>}
            {!manual && entry.name === model && <Check aria-label="当前模型" />}
          </li>
        ))}
      </ul>
      {manual && count > 60 && <div className="pages">
        <button type="button" disabled={!first} onClick={() => setIndex(first - 60)}>上一页</button>
        {first + 1}–{Math.min(first + 60, count)}
        <button type="button" disabled={first + 60 >= count} onClick={() => setIndex(first + 60)}>下一页</button>
      </div>}
    </div>
  );
}
