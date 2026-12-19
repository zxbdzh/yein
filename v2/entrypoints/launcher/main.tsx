import { createRoot } from 'react-dom/client';
import App from '../popup/App';
import { watchTheme } from '../../theme';
import '../popup/popup.css';
import './launcher.css';

// 页面只能加载空壳。收到隔离脚本传来的端口，并经后台核准后才订阅书签与历史。
async function start(token: string, scheme: string, channel: MessagePort) {
  if (!await chrome.runtime.sendMessage({ type: 'open-launcher', token })) return channel.postMessage('denied');
  // 与宿主页用同一套配色方案，透明 iframe 才不会被 Chromium 补上不透明底色。
  if (scheme === 'dark' || scheme === 'light') document.documentElement.style.colorScheme = scheme;
  watchTheme();
  const root = document.getElementById('root')!;
  const dismiss = () => channel.postMessage('close');
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) dismiss();
  });
  root.addEventListener('click', event => { if (event.target === root) dismiss(); });
  // 首屏随最近标签数量居中；用户开始操作后固定上沿，不让输入框追着列表高度跑。
  function pin() {
    const panel = root.querySelector<HTMLElement>('.popup');
    if (!panel || root.style.getPropertyValue('--initial-height')) return;
    root.style.setProperty('--initial-height', panel.offsetHeight + 'px');
    root.classList.add('pinned');
  }
  root.addEventListener('keydown', pin, true);
  root.addEventListener('pointerdown', pin, true);
  root.addEventListener('input', pin, true);
  createRoot(root).render(<App onDismiss={dismiss} />);
  channel.postMessage('ready');
}

window.addEventListener('message', event => {
  const port = event.ports[0];
  const data = event.data as { token?: unknown; scheme?: unknown } | null;
  if (window === parent || event.source !== parent || !port || typeof data?.token !== 'string') return;
  void start(data.token, typeof data.scheme === 'string' ? data.scheme : '', port).catch(() => port.postMessage('denied'));
}, { once: true });
