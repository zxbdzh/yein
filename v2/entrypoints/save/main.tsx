import { createRoot } from 'react-dom/client';
import { receipt } from '../../../src/recall/save-client';
import { SaveEditor } from '../../components/SaveEditor';
import { watchTheme } from '../../theme';

watchTheme();

async function openEditor(token: string, channel: MessagePort) {
  const saved = await receipt(token);
  const root = document.getElementById('root')!;
  const close = () => {
    void chrome.runtime.sendMessage({ type: 'save-receipt', token, dismiss: true }).catch(() => undefined);
    channel.postMessage(0);
  };
  // 卡片出现时焦点还在网页上：宿主页按 Esc 会发来这条消息，按页内 Esc 同样的流程关闭。
  window.addEventListener('message', event => {
    if (event.source === parent && event.data === 'dismiss') close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) close();
  });
  new ResizeObserver(([entry]) => {
    if (entry?.contentRect.height) channel.postMessage(entry.contentRect.height);
  }).observe(root);
  createRoot(root).render(
    <SaveEditor toast saved={saved} onEdit={change => receipt(token, change)} onClose={close} />
  );
}

window.addEventListener('message', event => {
  const port = event.ports[0];
  if (window === parent || event.source !== parent || !port || typeof event.data !== 'string') return;
  void openEditor(event.data, port).catch(() => port.postMessage(0));
}, { once: true });
