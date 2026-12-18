import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { db } from '@/database/franky/franky';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory } from '@/libs/error/error.types';
import { PHOTO_JOURNAL_FIELD } from '@/pipes/commerce/import-image-phase';
import {
  DexieManifestStore,
  type HostImportManifest,
  type HostPlannedImportRow,
  type InventoryManifestStore,
  isManifestConflict,
  MANIFEST_CONFLICT,
} from '@/services/marketplace/marketplace-import-store';
import { MarketplaceShopClientService } from '@/services/marketplace/marketplace-shop-client';
import { useAuthStore } from '@/stores/auth/auth.store';

const SELLER = 'y'.repeat(52);

function plannedRow(index: number): HostPlannedImportRow {
  return {
    sourceRow: index + 2,
    sourceIdentity: `listing-${index}#variant:default`,
    rowIdentity: `row-${index}`,
    normalizedHash: index.toString(16).padStart(64, '0'),
    listingIdentity: `listing:listing-${index}`,
    listingId: `listing-${index}`,
    generatedListingId: null,
    variantId: 'default',
    sku: `sku-${index}`,
    intendedAction: 'create',
    idempotencyKey: `00000000-0000-5000-8000-${index.toString(16).padStart(12, '0')}`,
    checkpoint: 'planned',
  };
}

function manifestOf(manifestId: string, rowCount: number): HostImportManifest {
  return {
    schemaVersion: 2,
    kind: 'pubky-shop-import-manifest',
    manifestId,
    manifestVersion: 1,
    sourceSha256: 'a'.repeat(64),
    sourceByteLength: '1',
    rowCount,
    parserVersion: '1',
    mappingVersion: '1',
    recordSchemaVersion: '1',
    createdAt: '2026-10-16T00:00:00.000Z',
    rows: Array.from({ length: rowCount }, (_, index) => plannedRow(index)),
  };
}

/** Row-table operations, counted in rows touched: what a checkpoint costs in IndexedDB. */
function countRowTable() {
  const rows = db.commerce_import_rows;
  const counts = { put: 0, bulkPut: 0, get: 0, bulkGet: 0, where: 0 };
  const put = rows.put.bind(rows);
  const bulkPut = rows.bulkPut.bind(rows);
  const get = rows.get.bind(rows);
  const bulkGet = rows.bulkGet.bind(rows);
  const where = rows.where.bind(rows);
  vi.spyOn(rows, 'put').mockImplementation((...args: Parameters<typeof put>) => {
    counts.put += 1;
    return put(...args);
  });
  vi.spyOn(rows, 'bulkPut').mockImplementation(((items: readonly unknown[], ...rest: unknown[]) => {
    counts.bulkPut += items.length;
    return (bulkPut as (...args: unknown[]) => unknown)(items, ...rest);
  }) as typeof bulkPut);
  vi.spyOn(rows, 'get').mockImplementation(((...args: unknown[]) => {
    counts.get += 1;
    return (get as (...args: unknown[]) => unknown)(...args);
  }) as typeof get);
  vi.spyOn(rows, 'bulkGet').mockImplementation(((keys: readonly unknown[]) => {
    counts.bulkGet += keys.length;
    return (bulkGet as (...args: unknown[]) => unknown)(keys);
  }) as typeof bulkGet);
  vi.spyOn(rows, 'where').mockImplementation(((...args: unknown[]) => {
    counts.where += 1;
    return (where as (...args: unknown[]) => unknown)(...args);
  }) as typeof where);
  return counts;
}

async function oneCheckpointCost(rowCount: number) {
  const manifestId = `cost-${rowCount}`;
  const store = new DexieManifestStore(SELLER);
  await store.create(manifestOf(manifestId, rowCount));
  const counts = countRowTable();
  const snapshot = await store.loadRows(manifestId, ['row-7']);
  const result = await MarketplaceShopClientService.checkpointRow(
    store,
    manifestId,
    snapshot!.manifestVersion,
    'row-7',
    'publishing',
  );
  vi.restoreAllMocks();
  expect(result.ok).toBe(true);
  await store.deleteManifest(manifestId);
  return counts;
}

describe('DexieManifestStore incremental checkpoints', () => {
  beforeEach(async () => {
    await db.open();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.close();
  });

  // The assertion is on operation counts. The time is the fake-indexeddb setup of a 500-row
  // manifest before the one measured checkpoint, which exceeds 5 s on CI runners.
  it('costs the same row reads and writes per checkpoint for 50 rows as for 500', async () => {
    const small = await oneCheckpointCost(50);
    const large = await oneCheckpointCost(500);
    expect(small).toEqual({ put: 1, bulkPut: 0, get: 1, bulkGet: 1, where: 0 });
    expect(large).toEqual(small);
  }, 60_000);

  it('writes the one row and the header version, and leaves every other row record untouched', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('untouched', 4));
    await store.persistPayloads('untouched', new Map([['row-2', '{"title":"Boots"}']]));
    const before = await db.commerce_import_rows.where('manifestId').equals('untouched').toArray();
    vi.useFakeTimers({ now: Date.parse('2030-01-01T00:00:00.000Z'), toFake: ['Date'] });
    const patched = await store.patchRow('untouched', 1, 'row-2', (row) => ({ ...row, checkpoint: 'publishing' }));
    vi.useRealTimers();
    expect(patched.manifest).toMatchObject({ manifestId: 'untouched', manifestVersion: 2 });
    expect(patched.manifest).not.toHaveProperty('rows');
    const after = await db.commerce_import_rows.where('manifestId').equals('untouched').toArray();
    for (const record of after) {
      const prior = before.find((entry) => entry.rowIdentity === record.rowIdentity)!;
      if (record.rowIdentity === 'row-2') {
        expect(record).toMatchObject({ checkpoint: 'publishing', payload_json: '{"title":"Boots"}' });
        expect(record.updated_at).toBe(Date.parse('2030-01-01T00:00:00.000Z'));
      } else {
        expect(record).toEqual(prior);
      }
    }
    const loaded = await store.load('untouched');
    expect(loaded?.manifestVersion).toBe(2);
    expect(loaded?.rows.map((row) => row.checkpoint)).toEqual(['planned', 'planned', 'publishing', 'planned']);
    await store.deleteManifest('untouched');
  });

  it('lets exactly one of two writers checkpoint the same row at one version', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('same-row', 3));
    const results = await Promise.allSettled([
      store.patchRow('same-row', 1, 'row-1', (row) => ({ ...row, checkpoint: 'publishing' })),
      store.patchRow('same-row', 1, 'row-1', (row) => ({ ...row, checkpoint: 'failed' })),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as Error).message).toBe(MANIFEST_CONFLICT);
    const landed = (results.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<{
      row: HostPlannedImportRow;
    }>)!.value.row.checkpoint;
    const loaded = await store.load('same-row');
    expect(loaded?.manifestVersion).toBe(2);
    expect(loaded?.rows[1]?.checkpoint).toBe(landed);
    await store.deleteManifest('same-row');
  });

  it('conflicts a stale writer on a different row, and keeps both rows once it retries', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('two-rows', 3));
    const [first, stale] = await Promise.allSettled([
      store.patchRow('two-rows', 1, 'row-0', (row) => ({ ...row, checkpoint: 'publishing' })),
      store.patchRow('two-rows', 1, 'row-2', (row) => ({ ...row, checkpoint: 'publishing' })),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(stale.status).toBe('rejected');
    const fresh = await store.loadRows('two-rows', ['row-2']);
    expect(fresh?.manifestVersion).toBe(2);
    await store.patchRow('two-rows', fresh!.manifestVersion, 'row-2', (row) => ({ ...row, checkpoint: 'publishing' }));
    const loaded = await store.load('two-rows');
    expect(loaded?.manifestVersion).toBe(3);
    expect(loaded?.rows.map((row) => row.checkpoint)).toEqual(['publishing', 'planned', 'publishing']);
    await store.deleteManifest('two-rows');
  });

  it('shares one version guard with compareAndSwap, so neither writer can overwrite the other', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('mixed', 2));
    await store.patchRow('mixed', 1, 'row-0', (row) => ({ ...row, checkpoint: 'publishing' }));
    await expect(
      store.compareAndSwap('mixed', 1, (current) => ({
        ...current,
        manifestVersion: 2,
        rows: current.rows.map((row) => ({ ...row, checkpoint: 'failed' as const })),
      })),
    ).rejects.toThrow(MANIFEST_CONFLICT);
    const swapped = await store.compareAndSwap('mixed', 2, (current) => ({
      ...current,
      manifestVersion: 3,
      rows: current.rows.map((row) => (row.rowIdentity === 'row-1' ? { ...row, failureCode: 'note' } : row)),
    }));
    expect(swapped.rows[0]?.checkpoint).toBe('publishing');
    await expect(store.patchRow('mixed', 2, 'row-1', (row) => row)).rejects.toThrow(MANIFEST_CONFLICT);
    expect((await store.load('mixed'))?.manifestVersion).toBe(3);
    await store.deleteManifest('mixed');
  });

  it('rejects a missing row, a changed identity, and another seller, writing nothing', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('guarded', 2));
    await expect(store.patchRow('guarded', 1, 'row-9', (row) => row)).rejects.toThrow('manifest_store_error');
    await expect(store.patchRow('guarded', 1, 'row-0', (row) => ({ ...row, rowIdentity: 'row-1' }))).rejects.toThrow(
      'manifest_store_error',
    );
    await expect(new DexieManifestStore('z'.repeat(52)).patchRow('guarded', 1, 'row-0', (row) => row)).rejects.toThrow(
      MANIFEST_CONFLICT,
    );
    expect(await new DexieManifestStore('z'.repeat(52)).loadRows('guarded', ['row-0'])).toBeNull();
    const loaded = await store.load('guarded');
    expect(loaded?.manifestVersion).toBe(1);
    expect(loaded?.rows.every((row) => row.checkpoint === 'planned')).toBe(true);
    await store.deleteManifest('guarded');
  });

  it('reads the version with only the rows asked for, in the order asked', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('subset', 5));
    const snapshot = await store.loadRows('subset', ['row-3', 'row-0', 'no-such-row']);
    expect(snapshot?.manifestVersion).toBe(1);
    expect(snapshot?.rows.map((row) => row.rowIdentity)).toEqual(['row-3', 'row-0']);
    await store.deleteManifest('subset');
  });

  it('keeps the transition table: an illegal hop is refused and writes nothing', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('illegal', 1));
    const result = await MarketplaceShopClientService.checkpointRow(store, 'illegal', 1, 'row-0', 'complete');
    expect(result.ok).toBe(false);
    expect((await store.load('illegal'))?.manifestVersion).toBe(1);
    await store.deleteManifest('illegal');
  });

  it('parses each row planned_json exactly once during load instead of inside sort comparators', async () => {
    const store = new DexieManifestStore(SELLER);
    const rowCount = 40;
    await store.create(manifestOf('parse-once', rowCount));
    const parseSpy = vi.spyOn(JSON, 'parse');

    const loaded = await store.load('parse-once');

    expect(loaded?.rows).toHaveLength(rowCount);
    expect(loaded?.rows.map((entry) => entry.sourceRow)).toEqual(
      Array.from({ length: rowCount }, (_, index) => index + 2),
    );
    // 1 parse for header summary_json + 1 parse per row planned_json.
    expect(parseSpy).toHaveBeenCalledTimes(rowCount + 1);
    await store.deleteManifest('parse-once');
  });

  it('reads payloads in bulk via getPayloadsJson and batches multi-row updates in one patchRows transaction', async () => {
    const store = new DexieManifestStore(SELLER);
    await store.create(manifestOf('batch-ops', 6));
    await store.persistPayloads(
      'batch-ops',
      new Map([
        ['row-0', '{"title":"A"}'],
        ['row-1', '{"title":"B"}'],
        ['row-2', '{"title":"C"}'],
      ]),
    );
    const counts = countRowTable();

    const payloads = await store.getPayloadsJson('batch-ops', ['row-0', 'row-1', 'row-2', 'row-3']);
    expect(counts.bulkGet).toBe(4);
    expect(counts.get).toBe(0);
    expect(payloads.get('row-0')).toBe('{"title":"A"}');
    expect(payloads.get('row-2')).toBe('{"title":"C"}');
    expect(payloads.has('row-3')).toBe(false);

    const patched = await store.patchRows('batch-ops', 1, ['row-0', 'row-1', 'row-2'], (row) => ({
      ...row,
      checkpoint: 'publishing',
    }));
    expect(patched.manifest.manifestVersion).toBe(2);
    expect(patched.rows.every((row) => row.checkpoint === 'publishing')).toBe(true);
    expect(counts.put).toBe(0);
    expect(counts.bulkPut).toBe(3);

    const conflictError = await store
      .patchRows('batch-ops', 1, ['row-0', 'row-1'], (row) => ({ ...row, checkpoint: 'failed' }))
      .catch((caught: unknown) => caught);
    expect(conflictError).toMatchObject({
      name: 'AppError',
      category: ErrorCategory.Database,
      code: DatabaseErrorCode.TRANSACTION_FAILED,
    });
    expect(isManifestConflict(conflictError)).toBe(true);
    await store.deleteManifest('batch-ops');
  });

  it('serializes concurrent controller-level journalInventoryImportPhoto calls on the same row without dropping entries and fails closed on missing manifests', async () => {
    const store = new DexieManifestStore(SELLER);
    const otherStore = new DexieManifestStore('z'.repeat(52));
    await store.create(manifestOf('concurrent-journal', 2));
    await store.persistPayloads(
      'concurrent-journal',
      new Map([['row-0', JSON.stringify({ title: 'Boots', extraFields: {} })]]),
    );

    useAuthStore.setState({ currentUserPubky: SELLER });
    try {
      const urls = [
        'https://shop.example.com/p/1.jpg',
        'https://shop.example.com/p/2.jpg',
        'https://shop.example.com/p/3.jpg',
        'https://shop.example.com/p/4.jpg',
      ];
      await Promise.all(
        urls.map((url, index) =>
          CommerceController.journalInventoryImportPhoto(SELLER, 'concurrent-journal', 'row-0', url, {
            id: `media_${index}`,
            url: `pubky://${SELLER}/pub/pubky.app/marketplace/v1/media/media_${index}`,
          }),
        ),
      );

      const stored = await store.getPayloadJson('concurrent-journal', 'row-0');
      expect(stored).not.toBeNull();
      const parsed = JSON.parse(stored!) as { extraFields: Record<string, string> };
      const journal = JSON.parse(parsed.extraFields[PHOTO_JOURNAL_FIELD]!) as Array<{
        hash: string;
        media: { id: string };
      }>;
      expect(journal.map((entry) => entry.media.id).sort()).toEqual(['media_0', 'media_1', 'media_2', 'media_3']);

      // Cross-seller updatePayloads fails closed with a structured database error.
      await expect(
        otherStore.updatePayloads('concurrent-journal', ['row-0'], (_id, json) => json),
      ).rejects.toMatchObject({
        name: 'AppError',
        category: ErrorCategory.Database,
        code: DatabaseErrorCode.RECORD_NOT_FOUND,
      });

      // Discarded / missing manifest fails closed before commitCreateMedia can write an orphan.
      await expect(
        CommerceController.journalInventoryImportPhoto(
          SELLER,
          'concurrent-journal',
          'row-0',
          'https://shop.example.com/p/5.jpg',
          { id: 'media_5' },
        ),
      ).resolves.toBeUndefined();
      await store.deleteManifest('concurrent-journal');
      await expect(
        CommerceController.journalInventoryImportPhoto(
          SELLER,
          'concurrent-journal',
          'row-0',
          'https://shop.example.com/p/6.jpg',
          { id: 'media_6' },
        ),
      ).rejects.toMatchObject({
        name: 'AppError',
        category: ErrorCategory.Database,
        code: DatabaseErrorCode.RECORD_NOT_FOUND,
      });
    } finally {
      useAuthStore.setState({ currentUserPubky: null });
    }
  });

  it('checkpoints every rowIdentity sequentially when a store omits patchRows', async () => {
    const dexie = new DexieManifestStore(SELLER);
    await dexie.create(manifestOf('fallback-rows', 3));
    const singleRowOnlyStore: InventoryManifestStore = {
      create: (m) => dexie.create(m),
      load: (id) => dexie.load(id),
      compareAndSwap: (id, v, fn) => dexie.compareAndSwap(id, v, fn),
      loadRows: (id, ids) => dexie.loadRows(id, ids),
      patchRow: (id, v, rowId, fn) => dexie.patchRow(id, v, rowId, fn),
      persistPayloads: (id, p) => dexie.persistPayloads(id, p),
      getPayloadJson: (id, rowId) => dexie.getPayloadJson(id, rowId),
      pruneExpired: (now) => dexie.pruneExpired(now),
      listManifests: () => dexie.listManifests(),
      deleteManifest: (id) => dexie.deleteManifest(id),
    };

    const result = await MarketplaceShopClientService.checkpointRows(
      singleRowOnlyStore,
      'fallback-rows',
      1,
      ['row-0', 'row-1', 'row-2'],
      'publishing',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.manifest.manifestVersion).toBe(4);
      expect(result.value.rows.map((row) => [row.rowIdentity, row.checkpoint])).toEqual([
        ['row-0', 'publishing'],
        ['row-1', 'publishing'],
        ['row-2', 'publishing'],
      ]);
    }
    const loaded = await dexie.load('fallback-rows');
    expect(loaded?.rows.every((row) => row.checkpoint === 'publishing')).toBe(true);
    await dexie.deleteManifest('fallback-rows');
  });
});
