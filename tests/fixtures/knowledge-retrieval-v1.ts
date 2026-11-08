export interface RetrievalQuery {
  text: string;
  vector: number[];
  relevant: Record<string, number>;
  rerankOrder: string[];
}

// 固定人工样本只验证检索链路；向量和重排顺序均为受控输入，不代表真实模型质量。
export const knowledgeRetrievalFixture: {
  version: 1;
  documents: { id: string; title: string; text: string; vector: number[] }[];
  queries: RetrievalQuery[];
  noAnswer: string;
} = {
  version: 1,
  documents: [
    {
      id: 'typescript', title: 'TypeScript 类型指南',
      text: 'TypeScript 使用控制流分析进行类型收窄。Discriminated unions narrow types using a shared literal property.',
      vector: [1, 0.1, 0.02, 0.03, 0.01, 0.04]
    },
    {
      id: 'rust-language', title: 'Rust ownership',
      text: 'Rust ownership transfers a value to one owner. Borrowing permits references without transferring ownership. 借用检查器避免悬垂引用。',
      vector: [0.03, 1, 0.1, 0.04, 0.02, 0.05]
    },
    {
      id: 'rust-oxidation', title: 'Rust and metal oxidation',
      text: 'Rust is iron oxide formed by oxygen and moisture. 铁锈是铁与氧气和水反应的产物。',
      vector: [0.01, 0.1, 1, 0.02, 0.04, 0.03]
    },
    {
      id: 'http-cache', title: 'HTTP cache validation',
      text: 'An ETag identifies a resource version. If-None-Match enables conditional requests and a 304 response when unchanged. 缓存协商可节约传输。',
      vector: [0.02, 0.04, 0.03, 1, 0.1, 0.01]
    },
    {
      id: 'vector', title: 'Cosine vector retrieval',
      text: 'Cosine similarity compares vector directions rather than their lengths. 向量检索使用相似度查找语义相关片段。',
      vector: [0.05, 0.02, 0.01, 0.1, 1, 0.03]
    },
    {
      id: 'private', title: '私人 TypeScript 笔记',
      text: 'TypeScript ownership ETag cosine：这篇正文处于未授权目录。',
      vector: [1, 1, 1, 1, 1, 1]
    }
  ],
  queries: [
    {
      text: 'TypeScript', vector: [1, 0.08, 0.01, 0.02, 0.01, 0.03],
      relevant: { typescript: 3 }, rerankOrder: ['typescript']
    },
    {
      text: '类型收窄', vector: [1, 0.09, 0.01, 0.03, 0.02, 0.04],
      relevant: { typescript: 3 }, rerankOrder: ['typescript']
    },
    {
      text: 'how to avoid dangling references', vector: [0.02, 1, 0.09, 0.03, 0.01, 0.04],
      relevant: { 'rust-language': 3 }, rerankOrder: ['rust-language']
    },
    {
      text: '借用检查器', vector: [0.01, 1, 0.1, 0.04, 0.03, 0.02],
      relevant: { 'rust-language': 3 }, rerankOrder: ['rust-language']
    },
    {
      text: 'rust', vector: [0.02, 0.1, 1, 0.03, 0.04, 0.01],
      relevant: { 'rust-oxidation': 3, 'rust-language': 1 },
      rerankOrder: ['rust-oxidation', 'rust-language']
    },
    {
      text: '铁为什么生锈', vector: [0.02, 0.09, 1, 0.04, 0.01, 0.03],
      relevant: { 'rust-oxidation': 3 }, rerankOrder: ['rust-oxidation']
    },
    {
      text: 'If-None-Match', vector: [0.03, 0.02, 0.04, 1, 0.09, 0.01],
      relevant: { 'http-cache': 3 }, rerankOrder: ['http-cache']
    },
    {
      text: '比较向量方向而不是长度', vector: [0.04, 0.02, 0.03, 0.09, 1, 0.01],
      relevant: { vector: 3 }, rerankOrder: ['vector']
    }
  ],
  noAnswer: 'orbital banana cookbook'
};
