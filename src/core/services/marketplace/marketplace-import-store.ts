import { db } from '@/database/franky/franky';
import { isAppError } from '@/libs/error/error';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import {
  type CommerceImportManifestModelSchema,
  type CommerceImportRowModelSchema,
  IMPORT_MANIFEST_RETENTION_MS,
} from '@/models/commerce/commerce.schema';

/** Structural SDK `ImportAction` — this module must not import `@bitcoinerrorlog/pubky-shop`. */
export type HostImportAction = 'create' | 'update' | 'end' | 'unchanged' | 'conflict';

/** Structural SDK `ImportCheckpoint`. */
export type HostImportCheckpoint = 'planned' | 'publishing' | 'published_unsynced' | 'complete' | 'conflict' | 'failed';

/** Structural SDK `PlannedImportRow`. */
export type HostPlannedImportRow = {
  readonly sourceRow: number;
  readonly sourceIdentity: string;
  readonly rowIdentity: string;
  readonly normalizedHash: string;
  readonly listingIdentity: string;
  readonly listingId: string;
  readonly generatedListingId: string | null;
  readonly variantId: string;
  readonly sku: string;
  readonly intendedAction: HostImportAction;
  readonly idempotencyKey: string;
  readonly checkpoint: HostImportCheckpoint;
  readonly failureCode?: string;
};

/** Structural SDK `ImportManifest`. */
export type HostImportManifest = {
  readonly schemaVersion: 2;
  readonly kind: 'pubky-shop-import-manifest';
  readonly manifestId: string;
  readonly manifestVersion: number;
  readonly sourceSha256: string;
  readonly sourceByteLength: string;
  readonly rowCount: number;
  readonly parserVersion: string;
  readonly mappingVersion: string;
  readonly recordSchemaVersion: string;
  readonly createdAt: string;
  readonly rows: readonly HostPlannedImportRow[];
};

export type HostImportManifestSummary = Omit<HostImportManifest, 'rows'>;

/** Structural SDK `CheckpointImportResult`: what `patchRow` returns. */
export type HostRowPatchResult = {
  readonly manifest: HostImportManifestSummary;
  readonly row: HostPlannedImportRow;
};

/** What a batched multi-row `patchRows` call returns. */
export type HostRowsPatchResult = {
  readonly manifest: HostImportManifestSummary;
  readonly rows: readonly HostPlannedImportRow[];
};

/** The manifest version and some of its rows, read in one transaction. */
export type HostRowsSnapshot = {
  readonly manifestVersion: number;
  readonly rows: readonly HostPlannedImportRow[];
};

export const MANIFEST_CONFLICT = 'manifest_conflict';

export function isManifestConflict(error: unknown): boolean {
  if (isAppError(error)) {
    return (
      error.category === ErrorCategory.Database &&
      error.code === DatabaseErrorCode.TRANSACTION_FAILED &&
      error.context?.reason === MANIFEST_CONFLICT
    );
  }
  return error instanceof Error && error.message === MANIFEST_CONFLICT;
}

function cloneManifest(manifest: HostImportManifest): HostImportManifest {
  return structuredClone(manifest);
}

function summaryOf(manifest: HostImportManifest): HostImportManifestSummary {
  return {
    schemaVersion: manifest.schemaVersion,
    kind: manifest.kind,
    manifestId: manifest.manifestId,
    manifestVersion: manifest.manifestVersion,
    sourceSha256: manifest.sourceSha256,
    sourceByteLength: manifest.sourceByteLength,
    rowCount: manifest.rowCount,
    parserVersion: manifest.parserVersion,
    mappingVersion: manifest.mappingVersion,
    recordSchemaVersion: manifest.recordSchemaVersion,
    createdAt: manifest.createdAt,
  };
}

function createdAtMs(createdAt: string): number {
  const parsed = Date.parse(createdAt);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

type ImportDatabase = Pick<
  typeof db,
  'commerce_import_manifests' | 'commerce_import_rows' | 'commerce_import_mappings' | 'transaction'
>;

export type StoredImportSummary = { readonly manifestId: string; readonly createdAt: number };

/** Host-side ManifestStore plus payload persistence. No SDK types. */
export type InventoryManifestStore = {
  create(manifest: HostImportManifest): Promise<void>;
  load(manifestId: string): Promise<HostImportManifest | null>;
  compareAndSwap(
    manifestId: string,
    expectedVersion: number,
    update: (manifest: HostImportManifest) => HostImportManifest,
  ): Promise<HostImportManifest>;
  /** The manifest version and only the named rows, in the order asked; unknown rows are left out. */
  loadRows(manifestId: string, rowIdentities: readonly string[]): Promise<HostRowsSnapshot | null>;
  /**
   * Structural SDK `ManifestStore.patchRow`. While the stored version equals
   * `expectedVersion`, replaces one row with `update(row)` and sets the version
   * to `expectedVersion + 1`, atomically, without writing any other row. Throws
   * `Error('manifest_conflict')` on a version mismatch.
   */
  patchRow(
    manifestId: string,
    expectedVersion: number,
    rowIdentity: string,
    update: (row: HostPlannedImportRow) => HostPlannedImportRow,
  ): Promise<HostRowPatchResult>;
  /**
   * Optional batched atomic update of multiple rows under one manifest version
   * increment, avoiding N sequential IndexedDB transactions for multi-variant
   * listing groups.
   */
  patchRows?(
    manifestId: string,
    expectedVersion: number,
    rowIdentities: readonly string[],
    update: (row: HostPlannedImportRow) => HostPlannedImportRow,
  ): Promise<HostRowsPatchResult>;
  persistPayloads(manifestId: string, payloads: ReadonlyMap<string, string>): Promise<void>;
  /**
   * Optional atomic read-modify-write over one or more rows' `payload_json`
   * inside a single seller-scoped transaction. Fails closed with a structured
   * database `AppError` when the manifest or any named row (or its payload) is
   * missing or owned by another seller.
   */
  updatePayloads?(
    manifestId: string,
    rowIdentities: readonly string[],
    update: (rowIdentity: string, currentJson: string) => string | null,
  ): Promise<void>;
  getPayloadJson(manifestId: string, rowIdentity: string): Promise<string | null>;
  /** Optional bulk payload read via `bulkGet`, keyed by `rowIdentity`. */
  getPayloadsJson?(manifestId: string, rowIdentities: readonly string[]): Promise<Map<string, string>>;
  pruneExpired(now?: number): Promise<void>;
  /** The seller's stored imports, newest first: what a resume can offer after the dialog was closed or the page reloaded. */
  listManifests(): Promise<readonly StoredImportSummary[]>;
  /** Removes an import and its rows, for a seller who discards an unfinished import. */
  deleteManifest(manifestId: string): Promise<void>;
};

/**
 * Dexie host for the SDK browser planner. Structural `ManifestStore`:
 * `create` / `load` / `compareAndSwap`. Throws `Error('manifest_conflict')`,
 * never an SDK error type.
 */
export class DexieManifestStore implements InventoryManifestStore {
  constructor(
    private readonly sellerId: string,
    private readonly database: ImportDatabase = db,
  ) {}

  async create(manifest: HostImportManifest): Promise<void> {
    await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const existing = await this.database.commerce_import_manifests.get(manifest.manifestId);
        if (existing) {
          throw new Error(MANIFEST_CONFLICT);
        }
        const now = createdAtMs(manifest.createdAt);
        await this.database.commerce_import_manifests.put({
          id: manifest.manifestId,
          seller_id: this.sellerId,
          version: manifest.manifestVersion,
          created_at: now,
          summary_json: JSON.stringify(summaryOf(manifest)),
        });
        await this.database.commerce_import_rows.bulkPut(
          manifest.rows.map((row) => this.toRowRecord(manifest.manifestId, row, '', now)),
        );
      },
    );
  }

  async load(manifestId: string): Promise<HostImportManifest | null> {
    const header = await this.database.commerce_import_manifests.get(manifestId);
    if (!header || header.seller_id !== this.sellerId) {
      return null;
    }
    const storedRows = await this.database.commerce_import_rows.where('manifestId').equals(manifestId).toArray();
    const summary = JSON.parse(header.summary_json) as HostImportManifestSummary;
    return {
      ...summary,
      manifestVersion: header.version,
      rows: this.parseSortedRows(storedRows),
    };
  }

  async compareAndSwap(
    manifestId: string,
    expectedVersion: number,
    update: (manifest: HostImportManifest) => HostImportManifest,
  ): Promise<HostImportManifest> {
    return await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const current = await this.loadInTransaction(manifestId);
        if (current === null || current.manifestVersion !== expectedVersion) {
          throw new Error(MANIFEST_CONFLICT);
        }
        const payloads = await this.payloadMap(manifestId);
        const next = update(cloneManifest(current));
        if (next.manifestId !== manifestId) {
          throw new Error('manifest_store_error');
        }
        const now = Date.now();
        await this.database.commerce_import_manifests.put({
          id: manifestId,
          seller_id: this.sellerId,
          version: next.manifestVersion,
          created_at: createdAtMs(next.createdAt),
          summary_json: JSON.stringify(summaryOf(next)),
        });
        await this.database.commerce_import_rows.where('manifestId').equals(manifestId).delete();
        await this.database.commerce_import_rows.bulkPut(
          next.rows.map((row) => this.toRowRecord(manifestId, row, payloads.get(row.rowIdentity) ?? '', now)),
        );
        return cloneManifest(next);
      },
    );
  }

  async loadRows(manifestId: string, rowIdentities: readonly string[]): Promise<HostRowsSnapshot | null> {
    return await this.database.transaction(
      'r',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId) {
          return null;
        }
        const records = await this.database.commerce_import_rows.bulkGet(
          rowIdentities.map((rowIdentity): [string, string] => [manifestId, rowIdentity]),
        );
        return {
          manifestVersion: header.version,
          rows: records.flatMap((record) =>
            record && record.seller_id === this.sellerId
              ? [JSON.parse(record.planned_json) as HostPlannedImportRow]
              : [],
          ),
        };
      },
    );
  }

  /** One transaction: the header version compare-and-set plus a put of the one row record. */
  async patchRow(
    manifestId: string,
    expectedVersion: number,
    rowIdentity: string,
    update: (row: HostPlannedImportRow) => HostPlannedImportRow,
  ): Promise<HostRowPatchResult> {
    return await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId || header.version !== expectedVersion) {
          throw new Error(MANIFEST_CONFLICT);
        }
        const record = await this.database.commerce_import_rows.get([manifestId, rowIdentity]);
        if (!record || record.seller_id !== this.sellerId) {
          throw new Error('manifest_store_error');
        }
        const prior = JSON.parse(record.planned_json) as HostPlannedImportRow;
        const row = update(structuredClone(prior));
        if (row.rowIdentity !== rowIdentity || row.sourceRow !== prior.sourceRow) {
          throw new Error('manifest_store_error');
        }
        const manifestVersion = expectedVersion + 1;
        await this.database.commerce_import_manifests.update(manifestId, { version: manifestVersion });
        await this.database.commerce_import_rows.put({
          ...record,
          listingId: row.listingId,
          planned_json: JSON.stringify(row),
          checkpoint: row.checkpoint,
          updated_at: Date.now(),
        });
        const summary = JSON.parse(header.summary_json) as HostImportManifestSummary;
        return { manifest: { ...summary, manifestVersion }, row };
      },
    );
  }

  /** One transaction: version CAS plus bulkGet/bulkPut across all named rows of a listing group. */
  async patchRows(
    manifestId: string,
    expectedVersion: number,
    rowIdentities: readonly string[],
    update: (row: HostPlannedImportRow) => HostPlannedImportRow,
  ): Promise<HostRowsPatchResult> {
    if (rowIdentities.length === 0) {
      throw Err.database(DatabaseErrorCode.INTEGRITY_ERROR, 'At least one import manifest row identity is required.', {
        service: ErrorService.Local,
        operation: 'patchRows',
        context: { table: 'commerce_import_rows', manifestId },
      });
    }
    const uniqueIdentities = [...new Set(rowIdentities)];
    return await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId || header.version !== expectedVersion) {
          throw Err.database(DatabaseErrorCode.TRANSACTION_FAILED, MANIFEST_CONFLICT, {
            service: ErrorService.Local,
            operation: 'patchRows',
            context: { table: 'commerce_import_manifests', manifestId, expectedVersion, reason: MANIFEST_CONFLICT },
          });
        }
        const records = await this.database.commerce_import_rows.bulkGet(
          uniqueIdentities.map((rowIdentity): [string, string] => [manifestId, rowIdentity]),
        );
        const now = Date.now();
        const nextRecords: CommerceImportRowModelSchema[] = [];
        const nextRows: HostPlannedImportRow[] = [];
        for (let index = 0; index < uniqueIdentities.length; index += 1) {
          const rowIdentity = uniqueIdentities[index] as string;
          const record = records[index];
          if (!record || record.seller_id !== this.sellerId) {
            throw Err.database(DatabaseErrorCode.RECORD_NOT_FOUND, 'Import manifest row is missing.', {
              service: ErrorService.Local,
              operation: 'patchRows',
              context: { table: 'commerce_import_rows', manifestId, rowIdentity },
            });
          }
          const prior = JSON.parse(record.planned_json) as HostPlannedImportRow;
          const row = update(structuredClone(prior));
          if (row.rowIdentity !== rowIdentity || row.sourceRow !== prior.sourceRow) {
            throw Err.database(
              DatabaseErrorCode.INTEGRITY_ERROR,
              'Import manifest row identity or source row changed during patch.',
              {
                service: ErrorService.Local,
                operation: 'patchRows',
                context: { table: 'commerce_import_rows', manifestId, rowIdentity },
              },
            );
          }
          nextRows.push(row);
          nextRecords.push({
            ...record,
            listingId: row.listingId,
            planned_json: JSON.stringify(row),
            checkpoint: row.checkpoint,
            updated_at: now,
          });
        }
        const manifestVersion = expectedVersion + 1;
        await this.database.commerce_import_manifests.update(manifestId, { version: manifestVersion });
        await this.database.commerce_import_rows.bulkPut(nextRecords);
        const summary = JSON.parse(header.summary_json) as HostImportManifestSummary;
        return { manifest: { ...summary, manifestVersion }, rows: nextRows };
      },
    );
  }

  async persistPayloads(manifestId: string, payloads: ReadonlyMap<string, string>): Promise<void> {
    if (payloads.size === 0) return;
    await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId) {
          throw Err.database(DatabaseErrorCode.RECORD_NOT_FOUND, 'Import manifest is missing.', {
            service: ErrorService.Local,
            operation: 'persistPayloads',
            context: { table: 'commerce_import_manifests', manifestId },
          });
        }
        const entries = [...payloads.entries()];
        const rows = await this.database.commerce_import_rows.bulkGet(
          entries.map(([rowIdentity]): [string, string] => [manifestId, rowIdentity]),
        );
        const now = Date.now();
        const next: CommerceImportRowModelSchema[] = [];
        for (let index = 0; index < entries.length; index += 1) {
          const [, payload] = entries[index] as [string, string];
          const row = rows[index];
          if (!row || row.seller_id !== this.sellerId) continue;
          next.push({ ...row, payload_json: payload, updated_at: now });
        }
        if (next.length > 0) {
          await this.database.commerce_import_rows.bulkPut(next);
        }
      },
    );
  }

  async updatePayloads(
    manifestId: string,
    rowIdentities: readonly string[],
    update: (rowIdentity: string, currentJson: string) => string | null,
  ): Promise<void> {
    if (rowIdentities.length === 0) return;
    const uniqueIdentities = [...new Set(rowIdentities)];
    await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId) {
          throw Err.database(DatabaseErrorCode.RECORD_NOT_FOUND, 'Import manifest is missing.', {
            service: ErrorService.Local,
            operation: 'updatePayloads',
            context: { table: 'commerce_import_manifests', manifestId },
          });
        }
        const rows = await this.database.commerce_import_rows.bulkGet(
          uniqueIdentities.map((rowIdentity): [string, string] => [manifestId, rowIdentity]),
        );
        const now = Date.now();
        const next: CommerceImportRowModelSchema[] = [];
        for (let index = 0; index < uniqueIdentities.length; index += 1) {
          const rowIdentity = uniqueIdentities[index] as string;
          const row = rows[index];
          if (!row || row.seller_id !== this.sellerId || row.payload_json.length === 0) {
            throw Err.database(DatabaseErrorCode.RECORD_NOT_FOUND, 'Import manifest row payload is missing.', {
              service: ErrorService.Local,
              operation: 'updatePayloads',
              context: { table: 'commerce_import_rows', manifestId, rowIdentity },
            });
          }
          const updatedJson = update(rowIdentity, row.payload_json);
          if (updatedJson !== null) {
            next.push({ ...row, payload_json: updatedJson, updated_at: now });
          }
        }
        if (next.length > 0) {
          await this.database.commerce_import_rows.bulkPut(next);
        }
      },
    );
  }

  async getPayloadJson(manifestId: string, rowIdentity: string): Promise<string | null> {
    const row = await this.database.commerce_import_rows.get([manifestId, rowIdentity]);
    if (!row || row.seller_id !== this.sellerId || row.payload_json.length === 0) {
      return null;
    }
    return row.payload_json;
  }

  async getPayloadsJson(manifestId: string, rowIdentities: readonly string[]): Promise<Map<string, string>> {
    const payloads = new Map<string, string>();
    if (rowIdentities.length === 0) return payloads;
    const unique = [...new Set(rowIdentities)];
    const rows = await this.database.commerce_import_rows.bulkGet(
      unique.map((rowIdentity): [string, string] => [manifestId, rowIdentity]),
    );
    for (const row of rows) {
      if (row && row.seller_id === this.sellerId && row.payload_json.length > 0) {
        payloads.set(row.rowIdentity, row.payload_json);
      }
    }
    return payloads;
  }

  async pruneExpired(now = Date.now()): Promise<void> {
    const cutoff = now - IMPORT_MANIFEST_RETENTION_MS;
    await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const expired = await this.database.commerce_import_manifests
          .where('seller_id')
          .equals(this.sellerId)
          .filter((row) => row.created_at < cutoff)
          .toArray();
        for (const header of expired) {
          await this.database.commerce_import_rows.where('manifestId').equals(header.id).delete();
          await this.database.commerce_import_manifests.delete(header.id);
        }
      },
    );
  }

  async listManifests(): Promise<readonly StoredImportSummary[]> {
    const headers = await this.database.commerce_import_manifests.where('seller_id').equals(this.sellerId).toArray();
    return headers
      .map((header) => ({ manifestId: header.id, createdAt: header.created_at }))
      .sort((left, right) => right.createdAt - left.createdAt);
  }

  async deleteManifest(manifestId: string): Promise<void> {
    await this.database.transaction(
      'rw',
      this.database.commerce_import_manifests,
      this.database.commerce_import_rows,
      async () => {
        const header = await this.database.commerce_import_manifests.get(manifestId);
        if (!header || header.seller_id !== this.sellerId) return;
        await this.database.commerce_import_rows.where('manifestId').equals(manifestId).delete();
        await this.database.commerce_import_manifests.delete(manifestId);
      },
    );
  }

  private parseSortedRows(storedRows: readonly CommerceImportRowModelSchema[]): HostPlannedImportRow[] {
    return storedRows
      .map((row) => JSON.parse(row.planned_json) as HostPlannedImportRow)
      .sort((left, right) => left.sourceRow - right.sourceRow);
  }

  private async loadInTransaction(manifestId: string): Promise<HostImportManifest | null> {
    const header = await this.database.commerce_import_manifests.get(manifestId);
    if (!header || header.seller_id !== this.sellerId) {
      return null;
    }
    const storedRows = await this.database.commerce_import_rows.where('manifestId').equals(manifestId).toArray();
    const summary = JSON.parse(header.summary_json) as HostImportManifestSummary;
    return {
      ...summary,
      manifestVersion: header.version,
      rows: this.parseSortedRows(storedRows),
    };
  }

  private async payloadMap(manifestId: string): Promise<Map<string, string>> {
    const rows = await this.database.commerce_import_rows.where('manifestId').equals(manifestId).toArray();
    const payloads = new Map<string, string>();
    for (const row of rows) {
      if (row.payload_json.length > 0) {
        payloads.set(row.rowIdentity, row.payload_json);
      }
    }
    return payloads;
  }

  private toRowRecord(
    manifestId: string,
    row: HostPlannedImportRow,
    payloadJson: string,
    now: number,
  ): CommerceImportRowModelSchema {
    return {
      manifestId,
      rowIdentity: row.rowIdentity,
      seller_id: this.sellerId,
      listingId: row.listingId,
      planned_json: JSON.stringify(row),
      payload_json: payloadJson,
      checkpoint: row.checkpoint,
      updated_at: now,
    };
  }
}

export type { CommerceImportManifestModelSchema };
