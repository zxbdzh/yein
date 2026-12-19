import type { ThemePreference } from '../src/ui/theme/theme-store';
import './theme.css';

// 不改写旧版的外观与密度。三个扩展页面共享这一项，不把选择挂在宿主网页上。
const key = 'siftmark.recall.theme';
export const themeNames = { system: '跟随系统', light: '浅色', dark: '深色' } as const;

export function saveTheme(theme: ThemePreference) {
  return chrome.storage.local.set({ [key]: theme });
}

export function watchTheme(onChange?: (theme: ThemePreference) => void) {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const storage = chrome.storage?.local;
  let theme: ThemePreference = 'system';
  function apply() {
    document.documentElement.dataset.theme = theme === 'system' ? (media?.matches ? 'dark' : 'light') : theme;
  }
  apply();
  if (!storage) return;
  function update(value: unknown) {
    theme = value === 'light' || value === 'dark' ? value : 'system';
    apply();
    onChange?.(theme);
  }
  let initial = true;
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (!changes[key]) return;
    initial = false;
    update(changes[key].newValue);
  }
  media?.addEventListener('change', apply);
  storage.onChanged.addListener(changed);
  void storage.get(key).then(values => {
    if (initial) update(values[key]);
  }).catch(() => { /* 无法读取偏好时继续跟随系统。 */ });
  return () => {
    initial = false;
    media?.removeEventListener('change', apply);
    storage.onChanged.removeListener(changed);
  };
}
