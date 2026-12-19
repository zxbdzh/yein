import { useEffect, useState } from 'react';
import { listEndpointModels, loadCatalog, matchProvider } from '../../../src/recall/client';
import type { CatalogProvider, KnownModel } from '../../../src/recall/types';

interface Props {
  /** 当前草稿里的接口地址，用来在目录里认服务商。 */
  endpoint: string;
  /** 已保存的接口地址；为空说明还没有可读取的已保存配置。 */
  savedEndpoint: string;
  onPick: (model: string) => void;
  onClose: () => void;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : '读取失败';
}

function contextLabel(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}K 上下文` : `${tokens} 上下文`;
}

function ModelList({ models, onPick }: { models: KnownModel[]; onPick: (model: string) => void }) {
  const [filter, setFilter] = useState('');
  const keyword = filter.trim().toLowerCase();
  const shown = keyword
    ? models.filter(model => model.id.toLowerCase().includes(keyword) || model.name.toLowerCase().includes(keyword))
    : models;

  return (
    <>
      {models.length > 12 && (
        <input
          type="text"
          aria-label="筛选模型"
          placeholder="筛选模型"
          value={filter}
          onChange={event => setFilter(event.target.value)}
        />
      )}
      <ul className="models">
        {shown.map(model => (
          <li key={model.id}>
            <button type="button" className="model" onClick={() => onPick(model.id)}>
              <span className="mid">{model.id}</span>
              <span className="mname">{model.name}</span>
              <span className="tags">
                {model.reasoning && <i>推理</i>}
                {model.toolCall && <i>工具</i>}
                {model.context ? <i>{contextLabel(model.context)}</i> : null}
                {model.inputCost !== undefined && <i>输入 ${model.inputCost}</i>}
                {model.outputCost !== undefined && <i>输出 ${model.outputCost}</i>}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="hint">没有匹配的模型</li>}
      </ul>
    </>
  );
}

export default function ModelPicker({ endpoint, savedEndpoint, onPick, onClose }: Props) {
  const [catalog, setCatalog] = useState<{ loading: boolean; providers: CatalogProvider[]; error?: string }>({
    loading: true,
    providers: []
  });
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string>();
  const [reload, setReload] = useState(0);
  const [remote, setRemote] = useState<{ loading: boolean; list: string[]; error?: string }>();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 失败后点「重试」只是把计数加一，读取逻辑仍只有这一处。
  useEffect(() => {
    setCatalog({ loading: true, providers: [] });
    loadCatalog()
      .then(providers => setCatalog({ loading: false, providers }))
      .catch(error => setCatalog({ loading: false, providers: [], error: reason(error) }));
  }, [reload]);

  function readEndpoint() {
    setRemote({ loading: true, list: [] });
    listEndpointModels()
      .then(list => setRemote({ loading: false, list }))
      .catch(error => setRemote({ loading: false, list: [], error: reason(error) }));
  }

  const matched = matchProvider(endpoint, catalog.providers);
  const shown = matched ?? catalog.providers.find(provider => provider.id === picked);
  const keyword = query.trim().toLowerCase();
  const candidates = catalog.providers
    .filter(provider => !keyword || provider.name.toLowerCase().includes(keyword) || provider.id.toLowerCase().includes(keyword))
    .slice(0, 8);

  return (
    <div className="picker">
      <div className="pk-head">
        <b>识别模型</b>
        <button type="button" onClick={onClose}>收起</button>
      </div>

      <div className="pk-block">
        <h3>从接口读取</h3>
        {!savedEndpoint.trim() ? (
          <p className="hint">保存配置后，可从这里读取接口实际提供的模型</p>
        ) : (
          <>
            <button type="button" onClick={readEndpoint} disabled={remote?.loading}>
              {remote?.loading ? '读取中…' : '读取接口的模型'}
            </button>
            {remote?.error && <p className="pk-err">{remote.error}</p>}
            {remote && remote.list.length > 0 && (
              <ul className="models">
                {remote.list.map(name => (
                  <li key={name}>
                    <button type="button" className="model" onClick={() => onPick(name)}>
                      <span className="mid">{name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {remote && !remote.loading && !remote.error && remote.list.length === 0 && (
              <p className="hint">接口没有返回任何模型</p>
            )}
          </>
        )}
      </div>

      <div className="pk-block">
        <h3>models.dev 目录</h3>
        {catalog.loading && <p className="hint">正在读取目录…</p>}
        {catalog.error && (
          <>
            <p className="pk-err">{catalog.error}</p>
            <button type="button" onClick={() => setReload(count => count + 1)}>重试</button>
          </>
        )}
        {!catalog.loading && !catalog.error && shown && (
          <>
            {matched && <p className="hint">已按接口地址识别为 {shown.name}</p>}
            <ModelList key={shown.id} models={shown.models} onPick={onPick} />
            {!matched && <button type="button" onClick={() => setPicked(undefined)}>返回服务商列表</button>}
          </>
        )}
        {!catalog.loading && !catalog.error && !shown && (
          <>
            <input
              type="text"
              autoFocus
              aria-label="搜索服务商"
              placeholder="搜索服务商"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <ul className="models">
              {candidates.map(provider => (
                <li key={provider.id}>
                  <button type="button" className="model" onClick={() => setPicked(provider.id)}>
                    <span className="mname">{provider.name}</span>
                    <span className="mid">{provider.id}</span>
                  </button>
                </li>
              ))}
            </ul>
            {candidates.length === 0 && <p className="hint">没有匹配的服务商</p>}
          </>
        )}
      </div>
    </div>
  );
}
