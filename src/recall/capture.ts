import { isIntranetHost } from '../capture/page-policy';

export function isSummaryUrlAllowed(url: string, excludedDomains: string[]): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
    if (isIntranetHost(host) || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (excludedDomains.some(domain => host === domain || host.endsWith('.' + domain))) return false;
    const path = decodeURIComponent(host + parsed.pathname + parsed.search + parsed.hash);
    return !/(?:^|[\W_])(?:log-?in|sign-?in|auth|oauth2?|sso|checkout|payment|billing|bank|wallet|pay|password|token|session|secret|api[-_]?key|2fa|mfa)(?:[\W_]|$)|登录|登陆|支付|收银台|密码/i.test(path);
  } catch {
    return false;
  }
}

// 浏览器会把此函数独立注入隔离环境，不能引用外部常量或工具函数。
export function captureAfterForegroundDwell(expectedUrl: string, dwellMs: number): Promise<string | null> {
  const allowed = () => document.URL === expectedUrl && document.visibilityState === 'visible'
    && document.hasFocus() && !document.querySelector('input[type="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]')
    && !/\b(?:log[ -]?in|sign[ -]?in|checkout|payment|banking|billing|password)\b|登录|登陆|支付|收银台|密码/i.test(document.title);
  if (!allowed()) return Promise.resolve(null);
  return new Promise(resolve => {
    const events = ['blur', 'pagehide', 'popstate', 'hashchange'];
    const stop = () => finish(null);
    const check = () => { if (!allowed()) stop(); };
    function finish(summary: string | null) {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      for (const event of events) window.removeEventListener(event, stop);
      document.removeEventListener('visibilitychange', check);
      resolve(summary);
    }
    for (const event of events) window.addEventListener(event, stop);
    document.addEventListener('visibilitychange', check);
    const interval = window.setInterval(check, 500);
    const timeout = window.setTimeout(() => {
      if (!allowed()) return stop();
      const el = document.querySelector('h1');
      const unsafe = '[contenteditable],input,textarea,select,script,style,[role="textbox"]';
      const heading = el && !el.closest(unsafe) && !el.querySelector(unsafe)
        ? el.textContent?.trim().replace(/\s+/g, ' ').slice(0, 160) : '';
      const meta = document.querySelector<HTMLMetaElement>('meta[name="description"], meta[property="og:description"]');
      const description = meta?.content.trim().replace(/\s+/g, ' ').slice(0, 240);
      finish([heading, description].filter(Boolean).join(' — ') || null);
    }, dwellMs);
  });
}
