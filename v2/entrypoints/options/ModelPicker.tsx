import { useEffect, useRef, useState } from 'react';
import { catalogMatch, listEndpointModels, loadCatalog, matchCatalogModel, matchProvider } from '../../../src/recall/client';
import type { CatalogMatch, CatalogProvider, KnownModel, ModelSettings } from '../../../src/recall/types';

interface Props {
  /** 当前草稿里的接口配置，读取模型列表时原样使用。 */
  draft: ModelSettings;
  /** 打开时先从接口选，还是直接手动匹配 models.dev 条目。 */
  manual: boolean;
  /** 选定模型名；pending 表示目录还在读，匹配稍后补上。 */
  onPick: (model: string, pending: boolean) => void;
  /** 目录读到后补上匹配结果；模型名已被改过就不再生效。 */
  onMatch: (match: CatalogMatch | undefined, forModel: string) => void;
  onClose: () => void;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : '读取失败';
}

export function tokenLabel(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);
}

const contextLabel = (tokens: number) => `${tokenLabel(tokens)} 上下文`;

function Tags({ model }: { model: KnownModel }) {
  return (
    <span className="tags">
      {model.reasoning && <i>推理</i>}
      {model.toolCall && <i>工具</i>}
      {model.context ? <i>{contextLabel(model.context)}</i> : null}
      {model.inputCost !== undefined && <i>输入 ${model.inputCost}</i>}
      {model.outputCost !== undefined && <i>输出 ${model.outputCost}</i>}
    </span>
  );
}

export default function ModelPicker({ draft, manual, onPick, onMatch, onClose }: Props) {
  const [catalog, setCatalog] = useState<{ loading: boolean; providers: CatalogProvider[]; error?: string }>({
    loading: true,
    providers: []
  });
  const [remote, setRemote] = useState<{ loading: boolean; list: string[]; error?: string }>();
  const [searching, setSearching] = useState(manual);
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const loading = useRef<Promise<CatalogProvider[]>>();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 失败后点「重试」只是把计数加一，读取逻辑仍只有这一处。
  useEffect(() => {
    let active = true;
    setCatalog({ loading: true, providers: [] });
    const request = loadCatalog();
    loading.current = request;
    request
      .then(providers => { if (active) setCatalog({ loading: false, providers }); })
      .catch(error => { if (active) setCatalog({ loading: false, providers: [], error: reason(error) }); });
    return () => { active = false; };
  }, [reload]);

  function readEndpoint() {
    setRemote({ loading: true, list: [] });
    listEndpointModels(draft)
      .then(list => setRemote({ loading: false, list }))
      .catch(error => setRemote({ loading: false, list: [], error: reason(error) }));
  }

  // 目录还在读就先填入模型名，读到后再补匹配；目录读不到就按未匹配处理。
  function pick(name: string) {
    const ready = catalog.loading ? loading.current ?? Promise.resolve(catalog.providers) : Promise.resolve(catalog.providers);
    onPick(name, catalog.loading);
    void ready
      .then(providers => onMatch(matchCatalogModel(name, providers, draft.endpoint), name))
      .catch(() => onMatch(undefined, name));
  }

  // 手动匹配：有模型名时只换条目，没有模型名时连模型名一起采用。
  function adopt(provider: CatalogProvider, model: KnownModel) {
    const name = draft.model.trim() || model.id;
    onPick(name, false);
    onMatch(catalogMatch(provider, model), name);
  }

  const keywords = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const preferred = matchProvider(draft.endpoint, catalog.providers);
  const results = catalog.providers
    .flatMap(provider => provider.models.map(model => ({ provider, model })))
    .filter(({ provider, model }) => keywords.length
      ? keywords.every(word => model.id.toLowerCase().includes(word) || model.name.toLowerCase().includes(word)
        || provider.name.toLowerCase().includes(word))
      : preferred?.models.includes(model));

  return (
    <div className="picker">
      <div className="pk-head">
        <b>{searching ? '手动匹配 models.dev 条目' : '识别模型'}</b>
        <button type="button" onClick={onClose}>收起</button>
      </div>

      {searching ? (
        <div className="pk-block">
          <p className="hint">
            {draft.model.trim()
              ? `为「${draft.model.trim()}」选对应的条目，只换展示信息和输出上限。`
              : '模型名称为空时，直接采用所选条目里的模型名。'}
          </p>
          <input
            type="text"
            aria-label="搜索 models.dev"
            placeholder="搜索模型或服务商"
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          {catalog.loading && <p className="hint">正在读取目录…</p>}
          {catalog.error && (
            <>
              <p className="pk-err">{catalog.error}</p>
              <button type="button" onClick={() => setReload(count => count + 1)}>重试</button>
            </>
          )}
          {!catalog.loading && !catalog.error && (
            <ul className="models">
              {results.slice(0, 12).map(({ provider, model }) => (
                <li key={provider.id + '/' + model.id}>
                  <button type="button" className="model" onClick={() => adopt(provider, model)}>
                    <span className="mid">{model.id}</span>
                    <span className="mname">{model.name} · {provider.name}</span>
                    <Tags model={model} />
                  </button>
                </li>
              ))}
              {results.length === 0 && (
                <li className="hint">
                  {keywords.length ? '没有匹配的模型' : '输入关键词搜索；按接口地址识别出服务商时先列出它的模型'}
                </li>
              )}
            </ul>
          )}
          <div className="pk-actions">
            <button type="button" onClick={() => setSearching(false)}>返回接口列表</button>
          </div>
        </div>
      ) : (
        <>
          <div className="pk-block">
            <h3>从接口读取</h3>
            {draft.endpoint.trim() ? (
              <>
                <button type="button" onClick={readEndpoint} disabled={remote?.loading}>
                  {remote?.loading ? '读取中…' : '读取接口的模型'}
                </button>
                {remote?.error && <p className="pk-err">{remote.error}</p>}
                {remote && remote.list.length > 0 && (
                  <ul className="models">
                    {remote.list.map(name => (
                      <li key={name}>
                        <button type="button" className="model" onClick={() => pick(name)}>
                          <span className="mid">{name}</span>
                          {name === draft.model.trim() && <span className="mname">当前</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {remote && !remote.loading && !remote.error && remote.list.length === 0 && (
                  <p className="hint">接口没有返回任何模型</p>
                )}
              </>
            ) : (
              <p className="hint">先填写接口地址，再读取接口实际提供的模型</p>
            )}
          </div>
          <div className="pk-block">
            <h3>models.dev</h3>
            {catalog.loading && <p className="hint">正在读取目录；可以先选模型，读到后自动匹配条目</p>}
            {catalog.error && (
              <>
                <p className="pk-err">{catalog.error}</p>
                <button type="button" onClick={() => setReload(count => count + 1)}>重试</button>
              </>
            )}
            <p className="hint">选完模型会自动匹配条目，用来展示模型信息并决定输出上限。</p>
            <button type="button" onClick={() => setSearching(true)}>手动匹配</button>
          </div>
        </>
      )}
    </div>
  );
}
