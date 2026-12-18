export const SUMMARY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface SummaryRecord {
  url: string;
  summary: string;
  capturedAt: number;
  visitedAt: number;
  visitId: string;
}

export function isSummaryRecord(value: unknown): value is SummaryRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<SummaryRecord>;
  return typeof record.url === 'string' && typeof record.summary === 'string' && record.summary.length > 0 && record.summary.length <= 450 &&
    typeof record.capturedAt === 'number' && Number.isFinite(record.capturedAt) &&
    typeof record.visitedAt === 'number' && Number.isFinite(record.visitedAt) &&
    typeof record.visitId === 'string' && record.visitId.length > 0;
}

export function isSummaryExpired(record: SummaryRecord, now = Date.now()): boolean {
  return record.capturedAt > now || now - record.capturedAt >= SUMMARY_RETENTION_MS;
}

export function normalizeExcludedDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!domain || domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) return null;
  return domain;
}