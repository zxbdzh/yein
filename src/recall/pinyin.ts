import { pinyin } from 'pinyin-pro';

const empty = { full: '', initials: '' };

export function pinyinKeys(text: string) {
  // 非汉字会被 nonZh 移除。纯英文标题和网址无需进入分词器。
  if (!/\p{Script=Han}/u.test(text)) return empty;
  const syllables = pinyin(text, { toneType: 'none', nonZh: 'removed', v: true, type: 'array' });
  return { full: syllables.join(''), initials: syllables.map((syllable) => syllable[0] ?? '').join('') };
}
