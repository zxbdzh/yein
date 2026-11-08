import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite';
import { getLoadablePath } from 'sqlite-vec';

// Vite 5 的内置模块表未识别 node:sqlite，直接取 Node 内置模块以避免错误解析为 npm 包。
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');

type BeginInput = {
  namespace: string;
  scopeKey: string;
  spaceKey: string;
  dimensions: number;
  revision: number;
  resumable?: boolean;
};

type Checkpoint = { afterRevision: number; complete: boolean };

type Delta = {
  upserts: { id: string; vector: number[] }[];
  deletes: string[];
};

type NamespaceRow = {
  namespace_id: number;
  scope_key: string;
  space_key: string;
  dimensions: number;
  committed_revision: number;
  target_revision: number;
  syncing: number;
  applied_revision: number | null;
  page_complete: number | null;
};

function tableFor(dimensions: number) {
  // 表名只由经过范围校验的整数生成，namespace 和 opaque ID 始终绑定参数。
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096) {
    throw new Error('dimensions must be an integer between 1 and 4096');
  }
  return `v_${dimensions}`;
}

function validateText(value: string, field: string): void {
  if (typeof value !== 'string' || !value.length || value.length > 256) {
    throw new Error(`${field} must be a nonempty string of at most 256 characters`);
  }
}

function validateRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('revision must be a nonnegative safe integer');
  }
}

function persistedCheckpoint(state: NamespaceRow): Checkpoint | undefined {
  const afterRevision = state.applied_revision;
  if (afterRevision === null || !Number.isSafeInteger(afterRevision) ||
    afterRevision < state.committed_revision || afterRevision > state.target_revision ||
    (state.page_complete !== 0 && state.page_complete !== 1) ||
    (state.page_complete === 1 && afterRevision !== state.target_revision)) {
    return undefined;
  }
  return { afterRevision, complete: state.page_complete === 1 };
}

function validatedVector(vector: number[], dimensions?: number): Float32Array {
  if (!Array.isArray(vector) || !vector.length || vector.length > 4096 ||
    (dimensions !== undefined && vector.length !== dimensions)) {
    throw new Error('Invalid vector dimensions');
  }
  let scale = 0;
  for (const component of vector) {
    if (typeof component !== 'number' || !Number.isFinite(component)) {
      throw new Error('Vector components must be finite numbers');
    }
    scale = Math.max(scale, Math.abs(component));
  }
  if (!scale) throw new Error('Vector must be nonzero');
  // 先缩放再单位化，避免有限 double 转 float32 时溢出或全部下溢成零。
  let squaredLength = 0;
  for (const component of vector) squaredLength += (component / scale) ** 2;
  const length = Math.sqrt(squaredLength);
  return Float32Array.from(vector, (component) => (component / scale) / length);
}

export class KnowledgeVectorStore {
  private readonly database: SQLiteDatabase;
  private closed = false;
  private readonly active = new Map<string, { failed: boolean; reuse: boolean; resumable: boolean }>();

  constructor(path: string, extensionPath?: string) {
    this.database = new DatabaseSync(path, { allowExtension: true });
    try {
      // extensionPath 仅供可信启动代码固定打包 DLL；不得接收 MCP/用户参数。
      this.database.loadExtension(extensionPath ?? getLoadablePath());
      this.database.enableLoadExtension(false);
      const schemaRevision = this.database.prepare('PRAGMA user_version').get()?.user_version;
      if (schemaRevision !== 0 && schemaRevision !== 1 && schemaRevision !== 2) {
        throw new Error(`Unsupported vector schema revision: ${schemaRevision}`);
      }
      this.database.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA busy_timeout = 5000;
        PRAGMA cache_size = -16384;
        CREATE TABLE IF NOT EXISTS vector_namespaces (
          namespace_id INTEGER PRIMARY KEY,
          namespace TEXT NOT NULL UNIQUE,
          scope_key TEXT NOT NULL,
          space_key TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          committed_revision INTEGER NOT NULL,
          target_revision INTEGER NOT NULL,
          syncing INTEGER NOT NULL,
          applied_revision INTEGER,
          page_complete INTEGER
        );
        CREATE TABLE IF NOT EXISTS vector_items (
          vector_id INTEGER PRIMARY KEY,
          namespace_id INTEGER NOT NULL REFERENCES vector_namespaces(namespace_id),
          opaque_id TEXT NOT NULL,
          UNIQUE(namespace_id, opaque_id)
        );
      `);
      this.transaction(() => {
        if (schemaRevision === 1) {
          // 旧缓存没有逐页进度，保留 NULL，避免把半成品误判为可恢复。
          this.database.exec(`
            ALTER TABLE vector_namespaces ADD COLUMN applied_revision INTEGER;
            ALTER TABLE vector_namespaces ADD COLUMN page_complete INTEGER;
          `);
        }
        this.database.exec('PRAGMA user_version = 2');
      });
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  begin(input: BeginInput): { sinceRevision: number; checkpoint?: Checkpoint } {
    validateText(input.namespace, 'namespace');
    validateText(input.scopeKey, 'scopeKey');
    validateText(input.spaceKey, 'spaceKey');
    validateRevision(input.revision);
    if (this.active.has(input.namespace)) throw new Error('Namespace sync is already active');
    const table = tableFor(input.dimensions);
    const existing = this.findNamespace(input.namespace);
    const savedCheckpoint = existing ? persistedCheckpoint(existing) : undefined;
    const resume = input.resumable === true && !!existing && !!existing.syncing &&
      existing.scope_key === input.scopeKey && existing.space_key === input.spaceKey &&
      existing.dimensions === input.dimensions && existing.target_revision === input.revision &&
      savedCheckpoint !== undefined;
    const reset = !!existing && (
      existing.scope_key !== input.scopeKey ||
      existing.space_key !== input.spaceKey ||
      existing.dimensions !== input.dimensions ||
      input.revision < existing.committed_revision ||
      (!!existing.syncing && !resume)
    );
    const sinceRevision = !existing || reset ? 0 : existing.committed_revision;
    const checkpoint = input.resumable === true
      ? resume ? savedCheckpoint
        : { afterRevision: sinceRevision, complete: input.revision === sinceRevision }
      : undefined;
    this.transaction(() => {
      this.database.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING vec0(
        vector_id INTEGER PRIMARY KEY,
        namespace_id INTEGER PARTITION KEY,
        embedding FLOAT[${input.dimensions}] DISTANCE_METRIC=cosine
      )`);
      if (existing) {
        // dirty 始终封锁查询；仅完全匹配的显式断点会话可保留已落盘的页面。
        if (reset) this.deleteVectors(existing);
        this.database
          .prepare(`UPDATE vector_namespaces SET scope_key = ?, space_key = ?, dimensions = ?,
            committed_revision = ?, target_revision = ?, syncing = 1,
            applied_revision = ?, page_complete = ? WHERE namespace_id = ?`)
          .run(input.scopeKey, input.spaceKey, input.dimensions, sinceRevision,
            input.revision, checkpoint?.afterRevision ?? null,
            checkpoint ? Number(checkpoint.complete) : null, existing.namespace_id);
      } else {
        this.database
          .prepare(`INSERT INTO vector_namespaces
            (namespace, scope_key, space_key, dimensions, committed_revision, target_revision, syncing,
              applied_revision, page_complete)
            VALUES (?, ?, ?, ?, 0, ?, 1, ?, ?)`)
          .run(input.namespace, input.scopeKey, input.spaceKey, input.dimensions, input.revision,
            checkpoint?.afterRevision ?? null, checkpoint ? Number(checkpoint.complete) : null);
      }
    });
    this.active.set(input.namespace, {
      failed: false,
      reuse: !!existing && !reset && input.revision === sinceRevision,
      resumable: input.resumable === true
    });
    return checkpoint ? { sinceRevision, checkpoint } : { sinceRevision };
  }

  apply(namespace: string, input: Delta, checkpoint?: Checkpoint): void {
    const sync = this.requireSync(namespace);
    try {
      if (!input || !Array.isArray(input.upserts) || !Array.isArray(input.deletes)) {
        throw new Error('Delta requires upserts and deletes arrays');
      }
      if (sync.resumable) {
        if (!checkpoint) throw new Error('Resumable sync requires a checkpoint for every page.');
      } else if (checkpoint !== undefined) {
        throw new Error('Checkpoint requires a resumable sync.');
      }
      if (sync.reuse && (input.upserts.length || input.deletes.length)) {
        throw new Error('A completed revision can only reuse its existing vectors');
      }
      const state = this.requireNamespace(namespace);
      if (sync.resumable && checkpoint) {
        if (typeof checkpoint !== 'object' || typeof checkpoint.complete !== 'boolean') {
          throw new Error('Checkpoint requires a boolean complete flag.');
        }
        validateRevision(checkpoint.afterRevision);
        const previous = persistedCheckpoint(state);
        if (!previous || checkpoint.afterRevision < previous.afterRevision ||
          checkpoint.afterRevision > state.target_revision ||
          (checkpoint.complete && checkpoint.afterRevision !== state.target_revision)) {
          throw new Error('Checkpoint revision must advance within the target and complete at the target.');
        }
        // 完成页只允许原游标的空重试，避免完成后追加数据或重新打开页面。
        if (previous.complete && (input.upserts.length || input.deletes.length ||
          !checkpoint.complete || checkpoint.afterRevision !== previous.afterRevision)) {
          throw new Error('Completed checkpoint only accepts an identical empty retry.');
        }
      }
      const table = tableFor(state.dimensions);
      const find = this.database.prepare(
        'SELECT vector_id FROM vector_items WHERE namespace_id = ? AND opaque_id = ?'
      );
      const insertItem = this.database.prepare(
        'INSERT INTO vector_items(namespace_id, opaque_id) VALUES (?, ?)'
      );
      const insertVector = this.database.prepare(
        `INSERT INTO ${table}(vector_id, namespace_id, embedding) VALUES (?, ?, ?)`
      );
      const deleteVector = this.database.prepare(`DELETE FROM ${table} WHERE vector_id = ?`);
      const deleteItem = this.database.prepare('DELETE FROM vector_items WHERE vector_id = ?');
      this.transaction(() => {
        for (const item of input.upserts) {
          validateText(item.id, 'id');
          const vector = validatedVector(item.vector, state.dimensions);
          const existing = find.get(state.namespace_id, item.id);
          const vectorId = existing
            ? BigInt(existing.vector_id as number)
            : BigInt(insertItem.run(state.namespace_id, item.id).lastInsertRowid);
          if (existing) deleteVector.run(vectorId);
          // node:sqlite 的 number 绑定为 FLOAT；vec0 的整数分区和主键必须显式绑定 bigint。
          insertVector.run(vectorId, BigInt(state.namespace_id), vector);
        }
        for (const id of input.deletes) {
          validateText(id, 'id');
          const existing = find.get(state.namespace_id, id);
          if (!existing) continue;
          const vectorId = BigInt(existing.vector_id as number);
          deleteVector.run(vectorId);
          deleteItem.run(vectorId);
        }
        if (checkpoint) {
          // 进度与本页向量共用事务，任何写入失败都不能让重试跳过此页。
          this.database.prepare(`UPDATE vector_namespaces
            SET applied_revision = ?, page_complete = ? WHERE namespace_id = ?`)
            .run(checkpoint.afterRevision, Number(checkpoint.complete), state.namespace_id);
        }
      });
    } catch (error) {
      // 单批事务回滚后仍封锁本轮提交，避免调用方忽略异常而推进游标。
      sync.failed = true;
      throw error;
    }
  }

  suspend(namespace: string): void {
    this.requireSync(namespace);
    // 只释放本进程占用；磁盘 dirty 和断点仍保留，恢复前后都不能查询。
    this.active.delete(namespace);
  }

  commit(namespace: string, revision: number): void {
    const sync = this.requireSync(namespace);
    validateRevision(revision);
    const state = this.requireNamespace(namespace);
    if (revision !== state.target_revision) throw new Error('Commit revision must match target revision');
    if (sync.resumable && !persistedCheckpoint(state)?.complete) {
      throw new Error('Cannot commit an incomplete checkpoint.');
    }
    this.database
      .prepare('UPDATE vector_namespaces SET committed_revision = ?, syncing = 0 WHERE namespace_id = ?')
      .run(revision, state.namespace_id);
    this.active.delete(namespace);
  }

  query(namespace: string, vector: number[], limit: number): { id: string; score: number }[] {
    validateText(namespace, 'namespace');
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('limit must be an integer between 1 and 100');
    }
    const state = this.findNamespace(namespace);
    const embedding = validatedVector(vector, state?.dimensions);
    if (!state) return [];
    if (state.syncing) throw new Error('Namespace sync is incomplete');
    const rows = this.database
      .prepare(`SELECT items.opaque_id AS id, vectors.distance
        FROM ${tableFor(state.dimensions)} AS vectors
        JOIN vector_items AS items ON items.vector_id = vectors.vector_id
        WHERE vectors.embedding MATCH ? AND k = ? AND vectors.namespace_id = ?
        ORDER BY vectors.distance`)
      .all(embedding, BigInt(limit), BigInt(state.namespace_id));
    return rows.map((row) => ({ id: row.id as string, score: 1 - (row.distance as number) }));
  }

  clear(namespace?: string): void {
    if (namespace !== undefined) validateText(namespace, 'namespace');
    const states = namespace === undefined
      ? this.database.prepare('SELECT * FROM vector_namespaces').all() as NamespaceRow[]
      : [this.findNamespace(namespace)].filter((state): state is NamespaceRow => !!state);
    this.transaction(() => {
      for (const state of states) {
        this.deleteVectors(state);
        this.database
          .prepare('DELETE FROM vector_namespaces WHERE namespace_id = ?')
          .run(state.namespace_id);
      }
    });
    if (namespace === undefined) this.active.clear();
    else this.active.delete(namespace);
  }

  close(): void {
    if (this.closed) return;
    this.database.close();
    this.closed = true;
  }

  private findNamespace(namespace: string): NamespaceRow | undefined {
    return this.database
      .prepare('SELECT * FROM vector_namespaces WHERE namespace = ?')
      .get(namespace) as NamespaceRow | undefined;
  }

  private requireNamespace(namespace: string): NamespaceRow {
    const state = this.findNamespace(namespace);
    if (!state) throw new Error('Unknown namespace');
    return state;
  }

  private requireSync(namespace: string) {
    validateText(namespace, 'namespace');
    const sync = this.active.get(namespace);
    if (!sync) throw new Error('No active namespace sync');
    if (sync.failed) throw new Error('Namespace sync failed; clear or reopen before retrying');
    return sync;
  }

  private deleteVectors(state: NamespaceRow): void {
    this.database
      .prepare(`DELETE FROM ${tableFor(state.dimensions)} WHERE namespace_id = ?`)
      .run(BigInt(state.namespace_id));
    this.database.prepare('DELETE FROM vector_items WHERE namespace_id = ?').run(state.namespace_id);
  }

  private transaction<Result>(operation: () => Result): Result {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.database.exec('COMMIT');
      return result;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
}
