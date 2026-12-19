// Chrome 在当前网页的隔离环境中序列化执行此函数，不能闭包引用扩展模块。
export function showLauncher(url: string, frameUrl: string, token: string): Promise<boolean> {
  const scope = window as Window & { closePageCue?: () => void; pageCueTriggeredAt?: number };
  if (document.URL !== url || document.hidden) return Promise.resolve(true);
  const now = Date.now();
  if (scope.closePageCue) {
    // 按住快捷键会重复触发：刚开或刚按过就忽略，间隔够长才收起；收起后随时可再开。
    if (now - (scope.pageCueTriggeredAt ?? 0) < 1000) { scope.pageCueTriggeredAt = now; return Promise.resolve(true); }
    scope.closePageCue();
    return Promise.resolve(true);
  }
  scope.pageCueTriggeredAt = now;
  return new Promise(resolve => {
    const previous = document.activeElement as HTMLElement | null;
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => close(false), 2500);
    const cleanup = () => close(true);
    const hide = () => { if (document.hidden) cleanup(); };
    const onPageHide = () => cleanup();
    // 没有原生模态层：焦点被 Tab 键带出面板时拉回内嵌页。
    const keepFocus = (event: FocusEvent) => { if (!event.composedPath().includes(host)) frame.focus({ preventScroll: true }); };
    function close(handled: boolean) {
      clearTimeout(timer);
      port1.close();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('focusin', keepFocus);
      host.remove();
      // 固定层没有原生模态层的焦点归还，关闭后把焦点还给打开前的元素。
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      delete scope.closePageCue;
      resolve(handled);
    }
    scope.closePageCue = () => cleanup();
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', hide);
    // Ego 窗口里 <dialog> 顶层中的跨源 iframe 不上屏，改用最高层级固定层；尺寸和输入仍只在扩展内。
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;background:rgb(17 28 48 / 10%)!important;';
    frame.title = '页引 · PageCue 搜索';
    // Chromium 给两端配色方案不同的透明 iframe 补不透明底色，整页会被盖白；两端显式用宿主页正在用的那套方案。
    const declared = getComputedStyle(document.documentElement).colorScheme;
    const scheme = !declared || declared === 'normal'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : declared.split(' ')[0];
    frame.style.cssText = `display:block;border:0;width:100%;height:100%;color-scheme:${scheme};background:transparent;`;
    frame.src = frameUrl;
    frame.addEventListener('load', () => {
      frame.contentWindow?.postMessage({ token, scheme }, new URL(frameUrl).origin, [port2]);
    }, { once: true });
    port1.onmessage = ({ data }) => {
      if (data !== 'ready') return close(data === 'close');
      clearTimeout(timer);
      frame.focus({ preventScroll: true });
      document.addEventListener('focusin', keepFocus);
      resolve(true);
    };
    host.attachShadow({ mode: 'closed' }).append(frame);
    document.documentElement.append(host);
  });
}
