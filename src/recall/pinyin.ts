import { pinyin } from 'pinyin-pro';

// 拼音只用于匹配，不参与排序权重；按字段文字缓存，避免每次按键都重新转换整库。
const cache = new Map<string, { full: string; initials: string }>();

export function pinyinKeys(text: string) {
  let keys = cache.get(text);
  if (!keys) {
    const syllables = pinyin(text, { toneType: 'none', nonZh: 'removed', v: true, type: 'array' });
    keys = { full: syllables.join(''), initials: syllables.map((syllable) => syllable[0] ?? '').join('') };
    if (cache.size >= 20000) cache.clear();
    cache.set(text, keys);
  }
  return keys;
}
