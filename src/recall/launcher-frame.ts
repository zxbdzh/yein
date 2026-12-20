// Chrome 在当前网页的隔离环境中序列化执行此函数，不能闭包引用扩展模块。
export function showLauncher(url: string, frameUrl: string, token: string, stamp: string): Promise<boolean> {
  const scope = window as Window & {
    closePageCue?: () => void; pageCueTriggeredAt?: number; pageCueHost?: HTMLElement; pageCueStamp?: string;
  };
  // 页面已跳转或当前不可见：不在这里硬画，返回 false 让后台退回原生弹窗，不能按了没反应。
  if (document.URL !== url || document.hidden) return Promise.resolve(false);
  const now = Date.now();
  if (scope.closePageCue) {
    // 只有本次扩展实例留下的层才算「开着」；旧版本或重载前的层已经死了，清掉后直接重开，不浪费这次按键。
    const live = scope.pageCueStamp === stamp && scope.pageCueHost?.isConnected === true;
    // 按住快捷键会重复触发：刚开或刚按过就忽略，间隔够长才收起；收起后随时可再开。
    if (live && now - (scope.pageCueTriggeredAt ?? 0) < 1000) { scope.pageCueTriggeredAt = now; return Promise.resolve(true); }
    try { scope.closePageCue(); } catch { /* 旧层的关闭逻辑可能已失效，下面直接清扫 */ }
    delete scope.closePageCue;
    delete scope.pageCueHost;
    delete scope.pageCueStamp;
    if (live) return Promise.resolve(true);
  }
  // 旧版本或上一轮实例可能残留的层：带本扩展标记的直接认；其余只认旧版写死的内联样式（铺满四边 + 最高层级 + 那一档遮罩色）。
  // 浏览器读回 style.cssText 时会把 all 展开成上百条长属性，按「all: initial」认不出来，所以按这几个具体属性认。
  for (const node of [...document.documentElement.children]) {
    const style = (node as HTMLElement).style;
    if (node.hasAttribute('data-pagecue')
      || (style.position === 'fixed' && style.top === '0px' && style.right === '0px' && style.bottom === '0px' && style.left === '0px'
        && style.zIndex === '2147483647' && style.backgroundColor === 'rgba(17, 28, 48, 0.1)')) node.remove();
  }
  scope.pageCueTriggeredAt = now;
  return new Promise(resolve => {
    const previous = document.activeElement as HTMLElement | null;
    const host = document.createElement('div');
    host.setAttribute('data-pagecue', '');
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
      delete scope.pageCueHost;
      delete scope.pageCueStamp;
      resolve(handled);
    }
    scope.closePageCue = () => cleanup();
    scope.pageCueHost = host;
    scope.pageCueStamp = stamp;
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', hide);
    // Ego 窗口里 <dialog> 顶层中的跨源 iframe 不上屏，改用最高层级固定层；尺寸和输入仍只在扩展内。
    // 遮罩把后面的网页模糊掉；遮罩色保持不变，旧版残留层仍能按样式认出。
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;background:rgb(17 28 48 / 10%)!important;backdrop-filter:blur(10px)!important;-webkit-backdrop-filter:blur(10px)!important;';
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
    // 模糊层淡入，不突然弹出；系统关闭动效或没有动画接口时直接显示。
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) host.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  });
}
