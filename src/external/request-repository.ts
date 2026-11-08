import type { SiftmarkDatabase } from '../storage/database';
import Dexie from 'dexie';
import type { ExternalResult } from './contracts';

export interface ExternalRequestRecord {
  id: string;
  clientId: string;
  clientName: string;
  requestId: string;
  fingerprint: string;
  tool: string;
  state: 'pending' | 'succeeded' | 'failed' | 'outcome_unknown';
  createdAt: number;
  updatedAt: number;
  bookmarkId?: string;
  operationId?: string;
  planId?: string;
  result?: ExternalResult;
}

export type ExternalWriteAudit = Pick<ExternalRequestRecord,
  'id' | 'clientId' | 'clientName' | 'requestId' | 'tool' | 'state' |
  'createdAt' | 'bookmarkId' | 'operationId'>;

export class DexieExternalRequestRepository {
  private static readonly active = new Set<string>();
  constructor(private readonly database: SiftmarkDatabase) {}
  markActive(id: string) { DexieExternalRequestRepository.active.add(`${this.database.name}:${id}`); }
  clearActive(id: string) { DexieExternalRequestRepository.active.delete(`${this.database.name}:${id}`); }
  isActive(id: string) { return DexieExternalRequestRepository.active.has(`${this.database.name}:${id}`); }

  async get(clientId: string, requestId: string): Promise<ExternalRequestRecord | undefined> {
    return this.database.externalRequests.get(`${clientId}:${requestId}`);
  }

  async reserve(record: ExternalRequestRecord): Promise<boolean> {
    try {
      await this.database.externalRequests.add(record);
      return true;
    } catch (error) {
      if ((error as Error).name === 'ConstraintError') return false;
      throw error;
    }
  }

  async finish(record: ExternalRequestRecord): Promise<void> {
    await this.database.externalRequests.put(record);
  }

  async listRecent(): Promise<ExternalRequestRecord[]> {
    return this.database.externalRequests.orderBy('createdAt').reverse().limit(20).toArray();
  }

  async ownsOperation(clientId: string, operationId: string): Promise<boolean> {
    return Boolean(await this.database.externalRequests.where('operationId').equals(operationId)
      .filter(record => record.clientId === clientId && record.state === 'succeeded' &&
        record.tool !== 'siftmark_undo_operation').first());
  }

  async metadataTransaction<Result>(work: () => Promise<Result>): Promise<Result> {
    return this.database.transaction(
      'rw', this.database.bookmarkMetadata, this.database.softDeletedMetadata,
      this.database.operationLog, this.database.externalRequests, work
    );
  }

  async waitFor<Value>(work: Promise<Value>): Promise<Value> {
    return Dexie.waitFor(work);
  }
}
