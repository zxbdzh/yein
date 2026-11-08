export const CURRENT_SCHEMA_VERSION = 11;

export const versionEightStores = {
  organizationReviews: '&id, state, updatedAt',
  bookmarkMetadata: '&bookmarkId, updatedAt, confidence, health',
  thumbnails: '&bookmarkId, hash, createdAt, lastAccessedAt',
  operationLog: '&id, batchId, idempotencyKey, createdAt',
  tasks: '&id, type, state, updatedAt, idempotencyKey',
  searchIndex:
    '&id, kind, bookmarkId, [embeddingProfile+vectorVersion+dimensions], stale, updatedAt',
  notifications: '&id, read, type, createdAt',
  aiUsageLog: '&requestId, profileId, taskType, status, createdAt',
  softDeletedMetadata: '&bookmarkId, deletedAt',
  visitAggregates: '&bookmarkId, lastVisitedAt',
  analysisProposals: '&id, bookmarkId, state, createdAt',
  importRecoveryPoints: '&id, createdAt',
  syncStates: '&id',
  syncDownloadBuffers: '&id',
  specialFolderPlacements: '&bookmarkId, state, movedAt, [state+movedAt]',
  captureSessions:
    '&id, bookmarkId, state, createdAt, updatedAt, expiresAt, [state+updatedAt]',
  capturePreferences: '&id, kind, domain, updatedAt'
} as const;

export const versionNineStores = {
  ...versionEightStores,
  externalRequests: '&id, clientId, operationId, state, createdAt'
} as const;
export const versionTenStores = {
  ...versionNineStores,
  externalPlans: '&id, clientId, state, updatedAt'
} as const;
export const schemaStores = {
  ...versionTenStores,
  knowledgeDocuments: '&bookmarkId, url, updatedAt',
  knowledgeChunks: '&id, bookmarkId, [bookmarkId+documentVersion], *tokens',
  knowledgeVectors: '&id, chunkId, bookmarkId, spaceKey, [spaceKey+revision]',
  knowledgeTombstones: '++id, spaceKey, [spaceKey+revision]',
  knowledgeState: '&id'
} as const;

export const initialSchemaStores = {
  ...versionEightStores,
  searchIndex: '&bookmarkId, embeddingProfile, vectorVersion'
} as const;

export type SchemaStoreName = keyof typeof schemaStores;
