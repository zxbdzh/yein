export interface KnowledgeDocument {
  bookmarkId: string;
  url: string;
  title: string;
  text: string;
  version: string;
  capturedAt: number;
  updatedAt: number;
  bytes: number;
  truncated: boolean;
  extractionVersion: 1;
}

export interface KnowledgeChunk {
  id: string;
  bookmarkId: string;
  documentVersion: string;
  ordinal: number;
  text: string;
  start: number;
  end: number;
  tokens: string[];
}

export interface KnowledgeVector {
  id: string;
  chunkId: string;
  bookmarkId: string;
  documentVersion: string;
  spaceKey: string;
  dimensions: number;
  vector: number[];
  revision: number;
}

export interface KnowledgeTombstone {
  id?: number;
  chunkId: string;
  bookmarkId: string;
  spaceKey: string;
  revision: number;
}

export interface KnowledgeState {
  id: 'state';
  revision: number;
  bytes: number;
  epoch: string;
}
