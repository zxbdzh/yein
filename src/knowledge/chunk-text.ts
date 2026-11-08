import { tokenize } from '../search/tokenize';
import type { KnowledgeChunk } from './types';

export function chunkKnowledgeText(bookmarkId: string, text: string, version: string): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + 1000, text.length);
    if (end < text.length) {
      const paragraphEnd = text.lastIndexOf('\n\n', end - 2) + 2;
      // 重叠区域内的旧段落边界不能再次选中，否则下一块无法向前推进。
      if (paragraphEnd > start + 150) end = paragraphEnd;
    }
    end = safeBoundary(text, end);
    const chunkText = text.slice(start, end);
    const ordinal = chunks.length;
    chunks.push({
      id: `${bookmarkId}:${version}:${ordinal}`, bookmarkId,
      documentVersion: version, ordinal, text: chunkText, start, end,
      tokens: tokenize(chunkText)
    });
    if (end === text.length) break;
    start = safeBoundary(text, end - 150);
  }
  return chunks;
}

function safeBoundary(text: string, offset: number): number {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  // UTF16 偏移保持原文坐标；边界最多回退一码元以保留完整字符。
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
    ? offset - 1 : offset;
}
