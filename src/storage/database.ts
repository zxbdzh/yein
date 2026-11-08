import Dexie, { type Table } from 'dexie';
import type { SpecialFolderPlacement } from '../bookmarks/recycle-service';
import type { OrganizationReviewRecord } from '../bookmarks/organization-review';
import type { BookmarkMetadata } from './types';
import type { ExternalRequestRecord } from '../external/request-repository';
import type { ExternalPlanRecord } from '../external/plan-service';
import type { KnowledgeDocument, KnowledgeChunk, KnowledgeVector, KnowledgeTombstone, KnowledgeState } from '../knowledge/types';
import type {
  AnalysisProposalRecord,
  AiUsageLogRecord,
  CapturePreferenceRecord,
  CaptureSessionRecord,
  ImportRecoveryPointRecord,
  NotificationRecord,
  OperationLogRecord,
  SearchIndexRecord,
  SoftDeletedMetadata,
  TaskRecord,
  ThumbnailRecord,
  VisitAggregate,
  SyncDownloadBufferRecord,
  SyncStateRecord,
} from './schema';
import {
  CURRENT_SCHEMA_VERSION,
  initialSchemaStores,
  schemaStores,
  versionEightStores,
  versionNineStores,
  versionTenStores
} from './migrations';

export class SiftmarkDatabase extends Dexie {
  knowledgeDocuments!: Table<KnowledgeDocument, string>;
  knowledgeChunks!: Table<KnowledgeChunk, string>;
  knowledgeVectors!: Table<KnowledgeVector, string>;
  knowledgeTombstones!: Table<KnowledgeTombstone, number>;
  knowledgeState!: Table<KnowledgeState, string>;
  externalPlans!: Table<ExternalPlanRecord, string>;
  externalRequests!: Table<ExternalRequestRecord, string>;
  bookmarkMetadata!: Table<BookmarkMetadata, string>;
  thumbnails!: Table<ThumbnailRecord, string>;
  operationLog!: Table<OperationLogRecord, string>;
  tasks!: Table<TaskRecord, string>;
  searchIndex!: Table<SearchIndexRecord, string>;
  notifications!: Table<NotificationRecord, string>;
  aiUsageLog!: Table<AiUsageLogRecord, string>;
  softDeletedMetadata!: Table<SoftDeletedMetadata, string>;
  visitAggregates!: Table<VisitAggregate, string>;
  analysisProposals!: Table<AnalysisProposalRecord, string>;
  importRecoveryPoints!: Table<ImportRecoveryPointRecord, string>;
  syncStates!: Table<SyncStateRecord, string>;
  syncDownloadBuffers!: Table<SyncDownloadBufferRecord, string>;
  specialFolderPlacements!: Table<SpecialFolderPlacement, string>;
  captureSessions!: Table<CaptureSessionRecord, string>;
  capturePreferences!: Table<CapturePreferenceRecord, string>;
  organizationReviews!: Table<OrganizationReviewRecord, string>;

  constructor(name = 'siftmark') {
    super(name);
    this.version(1).stores(initialSchemaStores);
    this.version(8).stores(versionEightStores);
    this.version(9).stores(versionNineStores);
    this.version(10).stores(versionTenStores);
    this.version(CURRENT_SCHEMA_VERSION).stores(schemaStores);
  }
}

export function openSiftmarkDatabase(name = 'siftmark'): SiftmarkDatabase {
  return new SiftmarkDatabase(name);
}
