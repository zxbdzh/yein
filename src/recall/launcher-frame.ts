// Chrome 在当前网页的隔离环境中序列化执行此函数，不能闭包引用扩展模块。
export function showLauncher(url: string, frameUrl: string, token: string): Promise<boolean> {
  const scope = window as Window & { closePageCue?: () => void };
  if (document.URL !== url || document.hidden) return Promise.resolve(true);
  if (scope.closePageCue) {
    scope.closePageCue();
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const host = document.createElement('div');
    const dialog = document.createElement('dialog');
    const frame = document.createElement('iframe');
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => close(false), 2500);
    const cleanup = () => close(true);
    const hide = () => { if (document.hidden) cleanup(); };
    function close(handled: boolean) {
      clearTimeout(timer);
      port1.close();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', cleanup);
      dialog.close();
      host.remove();
      delete scope.closePageCue;
      resolve(handled);
    }
    scope.closePageCue = cleanup;
    window.addEventListener('pagehide', cleanup);
    document.addEventListener('visibilitychange', hide);
    // 原生模态层阻止点击穿透并负责还原焦点。透明边缘也在扩展内，网页拿不到面板尺寸或输入。
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;';
    dialog.style.cssText = 'padding:0;border:0;margin:0;max-width:none;max-height:none;width:100%;height:100%;background:transparent;pointer-events:auto;overflow:hidden;';
    dialog.addEventListener('cancel', cleanup);
    frame.title = '页引 · PageCue 搜索';
    frame.style.cssText = 'display:block;border:0;width:100%;height:100%;color-scheme:normal;';
    frame.src = frameUrl;
    frame.addEventListener('load', () => {
      frame.contentWindow?.postMessage(token, new URL(frameUrl).origin, [port2]);
    }, { once: true });
    port1.onmessage = ({ data }) => {
      if (data !== 'ready') return close(data === 'close');
      clearTimeout(timer);
      frame.focus({ preventScroll: true });
      resolve(true);
    };
    host.attachShadow({ mode: 'closed' }).append(dialog);
    dialog.append(frame);
    document.documentElement.append(host);
    dialog.showModal();
  });
}
