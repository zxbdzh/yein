// 此函数由浏览器序列化后在当前页的隔离环境执行，不能引用模块变量。
export function showSaveFrame(url: string, frameUrl: string, token: string): Promise<boolean> {
  if (document.URL !== url) return Promise.resolve(false);
  const scope = window as Window & { closeSiftmarkSave?: () => void };
  scope.closeSiftmarkSave?.();
  return new Promise(resolve => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(close, 2500);
    function close() {
      clearTimeout(timeout);
      port1.close();
      document.removeEventListener('keydown', onEscape);
      host.remove();
      delete scope.closeSiftmarkSave;
      resolve(false);
    }
    // 卡片出现时焦点还在网页上：宿主页按 Esc 也交给内嵌页按自己的流程关闭（撤回收据）。
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) frame.contentWindow?.postMessage('dismiss', new URL(frameUrl).origin);
    }
    scope.closeSiftmarkSave = close;
    host.style.cssText = 'all: initial !important; position: fixed !important; right: 16px !important; bottom: 16px !important; z-index: 2147483647 !important;';
    frame.style.cssText = 'display: block; width: min(344px, 100vw - 32px); height: 0; max-height: calc(100vh - 32px); border: 0; border-radius: 14px; box-shadow: 0 10px 30px #101a2e2e, 0 2px 6px #101a2e1a;';
    frame.title = '收藏网页';
    frame.src = frameUrl;
    // 不把令牌、目录名、用途等放在宿主页的 DOM、网址或公开消息里。
    frame.addEventListener('load', () => {
      frame.contentWindow?.postMessage(token, new URL(frameUrl).origin, [port2]);
    }, { once: true });
    port1.onmessage = ({ data }) => {
      if (!Number.isFinite(data) || data <= 0) return close();
      frame.style.height = `${Math.ceil(data)}px`;
      document.addEventListener('keydown', onEscape);
      clearTimeout(timeout);
      resolve(true);
    };
    host.attachShadow({ mode: 'closed' }).append(frame);
    document.documentElement.append(host);
  });
}
