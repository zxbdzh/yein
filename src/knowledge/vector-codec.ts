export const KNOWLEDGE_VECTOR_ENCODING = 'float32-base64' as const;

export function encodeKnowledgeVector(vector: number[]): string {
  if (vector.length < 1 || vector.length > 4096) throw new Error('Invalid compact vector');
  const bytes = new Uint8Array(vector.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < vector.length; index++) {
    const value = vector[index]!;
    if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) throw new Error('Invalid compact vector');
    // SQLite 最终使用 float32；显式小端避免不同运行时的字节序影响派生索引。
    view.setFloat32(index * 4, value, true);
  }
  // 最大 16 KiB，固定维度上限内直接构造字符串，避免每个字节追加临时字符串。
  return btoa(String.fromCharCode(...bytes));
}

export function decodeKnowledgeVector(encoded: string, dimensions: number): number[] {
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096 ||
      encoded.length !== 4 * Math.ceil(dimensions * 4 / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid compact vector');
  const binary = atob(encoded);
  if (binary.length !== dimensions * 4) throw new Error('Invalid compact vector');
  const remainder = binary.length % 3;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  // 验证末尾填充位即可拒绝非规范 base64，避免逐条再编码整段向量。
  if ((remainder === 1 && (!encoded.endsWith('==') || (alphabet.indexOf(encoded.at(-3)!) & 15) !== 0)) ||
      (remainder === 2 && (!encoded.endsWith('=') || (alphabet.indexOf(encoded.at(-2)!) & 3) !== 0)) ||
      (remainder === 0 && encoded.endsWith('='))) throw new Error('Invalid compact vector');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const view = new DataView(bytes.buffer);
  const vector: number[] = [];
  let nonzero = false;
  for (let index = 0; index < dimensions; index++) {
    const value = view.getFloat32(index * 4, true);
    if (!Number.isFinite(value)) throw new Error('Invalid compact vector');
    nonzero ||= value !== 0;
    vector.push(value);
  }
  if (!nonzero) throw new Error('Invalid compact vector');
  return vector;
}
