import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TagKind } from '@/application/tag/tag.types';
import * as commerceConfig from '@/config/commerce';
import { NEXUS_LISTINGS_PER_PAGE } from '@/config/nexus';
import { setStoreStateForTests } from '@/config/store-mode';
import { buildMarketplaceCatalogItems } from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import { ClientErrorCode, ServerErrorCode, ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { CommerceCatalogEntryModel, CommerceListingModel, CommerceShopModel } from '@/models/commerce/commerce.models';
import { CommerceRecordNormalizer } from '@/pipes/commerce/commerce.normalizer';
import { CommerceHomeserverService } from '@/services/homeserver/commerce/commerce';
import { HomeserverService } from '@/services/homeserver/homeserver';
import { LocalCommerceService } from '@/services/local/commerce/commerce';
import { NexusMarketplaceService } from '@/services/nexus/marketplace/marketplace';
import type { NexusListingDetails } from '@/services/nexus/marketplace/marketplace.types';
import {
  COMMERCE_FIXTURE_SELLER,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { setStoreSeller } from '@/test-utils/store-mode';
import { CommerceApplication } from './commerce';

const SELLER_REFRESH_FIXTURE = JSON.parse(
  readFileSync(resolve(__dirname, '../../../test/fixtures/commerce/live/seller-dashboard-refresh-v23.json'), 'utf8'),
) as { nexus: NexusListingDetails[]; canonical: Array<{ record: unknown }> };

const SELLER = COMMERCE_FIXTURE_SELLER;
const OTHER_SELLER = 's'.repeat(52);
const LISTINGS_DIR = `pubky://${SELLER}/pub/pubky.app/marketplace/v1/listings/`;
const MAX_PAGES = 500;

const listing = (listingId: string, overrides: Partial<CommerceListingRecord> = {}) =>
  createCommerceListingFixture({ listingId, ...overrides });
const entryOf = (listingId: string, overrides: Partial<CommerceListingRecord> = {}) =>
  CommerceRecordNormalizer.catalogEntryFromListingRecord(listing(listingId, overrides));
const idsOf = (rows: ReadonlyArray<{ listing_id: string }>) => rows.map(({ listing_id }) => listing_id).sort();

function serveHomeserver(records: unknown[], raw: Record<string, unknown> = {}) {
  const byId = new Map<string, unknown>(Object.entries(raw));
  for (const record of records) byId.set((record as CommerceListingRecord).listingId, record);
  const urls = [...byId.keys()].sort().map((id) => `${LISTINGS_DIR}${id}`);
  const listPage = vi
    .spyOn(CommerceHomeserverService, 'listPage')
    .mockImplementation(async (directory, limit, cursor) => {
      if (directory !== LISTINGS_DIR) return [];
      const start = cursor === undefined ? 0 : urls.indexOf(cursor) + 1;
      return urls.slice(start, start + limit);
    });
  const fetchJsonIfFound = vi.spyOn(CommerceHomeserverService, 'fetchJsonIfFound').mockImplementation(async (url) => {
    const id = url.slice(url.lastIndexOf('/') + 1);
    return byId.has(id) ? { found: true, json: byId.get(id) } : { found: false };
  });
  return { listPage, fetchJsonIfFound };
}

function spyOnIndex() {
  return [
    vi.spyOn(NexusMarketplaceService, 'fetchListingStream'),
    vi.spyOn(NexusMarketplaceService, 'fetchListingDetails'),
    vi.spyOn(NexusMarketplaceService, 'fetchListingDetailsOnce'),
    vi.spyOn(NexusMarketplaceService, 'fetchListingTags'),
    vi.spyOn(NexusMarketplaceService, 'fetchShopTags'),
    vi.spyOn(NexusMarketplaceService, 'fetchShopReputation'),
    vi.spyOn(NexusMarketplaceService, 'fetchShopReviews'),
    vi.spyOn(NexusMarketplaceService, 'fetchListingReviews'),
  ];
}

describe('CommerceApplication store catalog', () => {
  let index: ReturnType<typeof spyOnIndex>;

  beforeEach(async () => {
    setStoreSeller(SELLER);
    vi.spyOn(commerceConfig, 'getCommerceAdapterMode').mockReturnValue('transaction-service');
    index = spyOnIndex();
    await CommerceCatalogEntryModel.table.clear();
    await CommerceListingModel.table.clear();
  });

  afterEach(() => {
    for (const spy of index) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    setStoreStateForTests(undefined);
    setStoreSeller(undefined);
  });

  it('builds from each canonical record the catalog entry the index served for it', () => {
    const indexed = CommerceRecordNormalizer.nexusListingStream(SELLER_REFRESH_FIXTURE.nexus);
    const fromRecords = SELLER_REFRESH_FIXTURE.canonical.map(({ record }) =>
      CommerceRecordNormalizer.catalogEntryFromListingRecord(CommerceRecordNormalizer.listing(record)),
    );
    expect(fromRecords).toHaveLength(indexed.length);
    for (const entry of fromRecords) {
      expect(entry).toEqual({
        ...indexed.find(({ id }) => id === entry.id),
        reputation: null,
        listing_reputation: null,
      });
    }
  });

  it("caches a shop's listings in every state from the seller's homeserver, sandbox included", async () => {
    vi.mocked(commerceConfig.getCommerceAdapterMode).mockReturnValue('sandbox');
    serveHomeserver([listing('boots_01'), listing('paused_01', { state: 'paused' }), listing('hat_01')]);

    const page = await CommerceApplication.fetchSellerCatalogListingsPage(SELLER);
    expect(page).toEqual({ fetchedCount: 3, hasMore: false, nextSkip: 3 });
    expect(await CommerceApplication.fetchSellerCatalogListingsPage(SELLER, { skip: 3 })).toEqual({
      fetchedCount: 0,
      hasMore: false,
      nextSkip: 3,
    });

    const entries = await CommerceCatalogEntryModel.table.toArray();
    expect(idsOf(entries)).toEqual(['boots_01', 'hat_01', 'paused_01']);
    expect(entries.find(({ listing_id }) => listing_id === 'paused_01')?.state).toBe('paused');
    expect(entries.find(({ listing_id }) => listing_id === 'boots_01')).toEqual(entryOf('boots_01'));
    expect(await CommerceListingModel.table.count()).toBe(0);
  });

  it('updates a paused listing and drops only unlisted cards for the store seller', async () => {
    const otherSellers = entryOf('gone_01', { ownerPubky: OTHER_SELLER });
    await LocalCommerceService.bulkUpsertCatalogEntries([
      entryOf('boots_01', { revision: 1 }),
      entryOf('gone_01'),
      entryOf('broken_01'),
      otherSellers,
    ]);
    serveHomeserver([listing('boots_01', { revision: 2, state: 'paused' })], {
      broken_01: { recordType: 'listing', title: 'Not a listing' },
    });

    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(await LocalCommerceService.getCatalogEntry(`${SELLER}:boots_01`)).toMatchObject({
      state: 'paused',
      revision: 2,
    });
    expect(idsOf(await LocalCommerceService.getCatalogEntriesBySeller(SELLER))).toEqual(['boots_01', 'broken_01']);
    expect(await LocalCommerceService.getCatalogEntry(otherSellers.id)).toEqual(otherSellers);
  });

  it('reads every directory page after the last URL of the one before', async () => {
    const records = Array.from({ length: NEXUS_LISTINGS_PER_PAGE + 2 }, (_, i) =>
      listing(`item_${String(i).padStart(3, '0')}`),
    );
    const { listPage } = serveHomeserver(records);

    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(listPage.mock.calls).toEqual([
      [LISTINGS_DIR, NEXUS_LISTINGS_PER_PAGE, undefined],
      [
        LISTINGS_DIR,
        NEXUS_LISTINGS_PER_PAGE,
        `${LISTINGS_DIR}item_${String(NEXUS_LISTINGS_PER_PAGE - 1).padStart(3, '0')}`,
      ],
    ]);
    expect(await CommerceCatalogEntryModel.table.count()).toBe(records.length);
  });

  it('skips a missing, invalid or misplaced record and keeps the rest of the shop', async () => {
    const { fetchJsonIfFound } = serveHomeserver([listing('boots_01')], {
      broken_01: { recordType: 'listing', title: 'Not a listing' },
      moved_01: listing('other_01'),
    });
    vi.mocked(CommerceHomeserverService.listPage).mockResolvedValueOnce([
      `${LISTINGS_DIR}boots_01`,
      `${LISTINGS_DIR}broken_01`,
      `${LISTINGS_DIR}gone_01`,
      `${LISTINGS_DIR}moved_01`,
      `${LISTINGS_DIR}not a listing id!`,
    ]);

    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01']);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(4);
  });

  it("refreshes the seller's own listings in every state but removed, committing only newer records", async () => {
    await LocalCommerceService.upsertListing(listing('boots_01', { revision: 2 }), 'synced');
    serveHomeserver([
      listing('boots_01', { revision: 2, title: 'Already cached boots' }),
      listing('paused_01', { state: 'paused' }),
      listing('ended_01', { state: 'ended' }),
      listing('removed_01', { state: 'removed' }),
    ]);

    await CommerceApplication.refreshListingsBySeller(SELLER);
    const listings = await LocalCommerceService.getListingsBySeller(SELLER);
    expect(idsOf(listings)).toEqual(['boots_01', 'ended_01', 'paused_01']);
    expect(listings.find(({ listing_id }) => listing_id === 'boots_01')?.record.title).toBe('Vintage leather boots');
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01', 'ended_01', 'paused_01']);
  });

  it("rejects the seller's refresh on a record naming another listing, before touching the cache", async () => {
    serveHomeserver([listing('boots_01')], { moved_01: listing('other_01') });

    await expect(CommerceApplication.refreshListingsBySeller(SELLER)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      service: ErrorService.Homeserver,
      message: 'Seller catalog contains an invalid listing identity.',
    });
    expect(await CommerceCatalogEntryModel.table.count()).toBe(0);
  });

  it('bounds the directory read: the refresh rejects past the page limit and a shop page keeps what it read', async () => {
    let page = 0;
    vi.spyOn(CommerceHomeserverService, 'listPage').mockImplementation(async (_directory, limit) => {
      page += 1;
      return Array.from({ length: limit }, (_, i) => `${LISTINGS_DIR}p${page}_${i}`);
    });
    vi.spyOn(CommerceHomeserverService, 'fetchJsonIfFound').mockResolvedValue({ found: false });

    await expect(CommerceApplication.refreshListingsBySeller(SELLER)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      service: ErrorService.Homeserver,
      message: 'Seller catalog refresh exceeded its bounded page limit.',
    });
    expect(page).toBe(MAX_PAGES);

    page = 0;
    const cached = entryOf('boots_01');
    await LocalCommerceService.bulkUpsertCatalogEntries([cached]);
    await expect(CommerceApplication.fetchSellerCatalogListings(SELLER)).resolves.toBeUndefined();
    expect(page).toBe(MAX_PAGES);
    expect(await LocalCommerceService.getCatalogEntry(cached.id)).toEqual(cached);
  });

  it('tolerates a single failed listing read on storefront sweep while rejecting directory or total-read failures', async () => {
    const cached = entryOf('gone_01');
    const unavailable = Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'Unavailable', {
      service: ErrorService.Homeserver,
      operation: 'list',
    });
    const records = Array.from({ length: NEXUS_LISTINGS_PER_PAGE + 1 }, (_, i) =>
      listing(`item_${String(i).padStart(3, '0')}`),
    );

    // 1. Directory page failure rejects and writes nothing.
    await LocalCommerceService.bulkUpsertCatalogEntries([cached]);
    const { listPage } = serveHomeserver(records);
    listPage.mockImplementationOnce(async (_directory, limit) =>
      records.slice(0, limit).map(({ listingId }) => `${LISTINGS_DIR}${listingId}`),
    );
    listPage.mockRejectedValueOnce(unavailable);
    await expect(CommerceApplication.fetchSellerCatalogListings(SELLER)).rejects.toBe(unavailable);
    expect(await CommerceCatalogEntryModel.table.toArray()).toEqual([cached]);

    // 2. One record read failing caches the healthy listing and withholds destructive pruning.
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const { fetchJsonIfFound } = serveHomeserver([listing('boots_01'), listing('hat_01')]);
    fetchJsonIfFound.mockRejectedValueOnce(unavailable);
    await expect(CommerceApplication.fetchSellerCatalogListings(SELLER)).resolves.toBeUndefined();
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['gone_01', 'hat_01']);
    expect(warn).toHaveBeenCalled();

    // 3. When every record read fails, reject and write nothing.
    await CommerceCatalogEntryModel.table.clear();
    await LocalCommerceService.bulkUpsertCatalogEntries([cached]);
    const { fetchJsonIfFound: failAll } = serveHomeserver([listing('boots_01')]);
    failAll.mockRejectedValue(unavailable);
    await expect(CommerceApplication.fetchSellerCatalogListings(SELLER)).rejects.toMatchObject({
      code: ServerErrorCode.SERVICE_UNAVAILABLE,
    });
    expect(await CommerceCatalogEntryModel.table.toArray()).toEqual([cached]);
    warn.mockRestore();
  });

  it("counts a directory the homeserver answers with 404 as an empty shop, dropping the seller's cards", async () => {
    await LocalCommerceService.bulkUpsertCatalogEntries([entryOf('gone_01')]);
    vi.spyOn(CommerceHomeserverService, 'listPage').mockResolvedValue([]);

    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(await LocalCommerceService.getCatalogEntriesBySeller(SELLER)).toEqual([]);
  });

  it("reads only the store seller's catalog, marks pagination exhausted, and skips unclaimed/unavailable claim mode", async () => {
    const { listPage } = serveHomeserver([listing('boots_01')]);

    expect(await CommerceApplication.fetchCatalogListingsPage({ saleFormat: 'auction' })).toEqual({
      fetchedCount: 1,
      hasMore: false,
      nextSkip: 1,
    });
    expect(await CommerceApplication.fetchCatalogListingsPage({ skip: 1 })).toEqual({
      fetchedCount: 0,
      hasMore: false,
      nextSkip: 1,
    });
    await CommerceApplication.fetchCatalogListings({ sellerId: OTHER_SELLER });
    await CommerceApplication.fetchSellerSetCatalogListings([OTHER_SELLER]);
    expect(listPage).toHaveBeenCalledOnce();
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01']);

    setStoreSeller(undefined);
    for (const state of [
      { kind: 'unclaimed', claimMode: true } as const,
      { kind: 'unavailable', claimMode: true } as const,
    ]) {
      setStoreStateForTests(state);
      expect(await CommerceApplication.fetchCatalogListingsPage()).toEqual({
        fetchedCount: 0,
        hasMore: false,
        nextSkip: 0,
      });
    }
    expect(listPage).toHaveBeenCalledOnce();
  });

  it("confirms a deletion from the homeserver's 404 alone", async () => {
    const mk404 = (service: ErrorService, context?: { statusCode: number }) =>
      Err.client(ClientErrorCode.NOT_FOUND, 'Not found', { service, operation: 'fetchJson', context });
    expect(
      await CommerceApplication.isListingConfirmedRemoved(
        SELLER,
        'boots_01',
        mk404(ErrorService.Homeserver, { statusCode: 404 }),
      ),
    ).toBe(true);
    expect(
      await CommerceApplication.isListingConfirmedRemoved(SELLER, 'boots_01', mk404(ErrorService.Marketplace)),
    ).toBe(false);
  });

  it("observes a watched listing on the seller's homeserver and returns unavailable for index-only reads", async () => {
    vi.mocked(commerceConfig.getCommerceAdapterMode).mockReturnValue('sandbox');
    const buyer = 'b'.repeat(52);
    serveHomeserver([listing('boots_01', { revision: 4 })]);
    vi.spyOn(LocalCommerceService, 'getFavorites').mockResolvedValue([
      { id: `${buyer}:${SELLER}:boots_01`, owner_id: buyer, listing_id: `${SELLER}:boots_01`, created_at: 1 },
    ]);
    vi.spyOn(LocalCommerceService, 'getWatchSnapshots').mockResolvedValue([]);
    const save = vi.spyOn(LocalCommerceService, 'saveWatchDetection').mockResolvedValue();

    await CommerceApplication.runWatchlistDetection(buyer);
    expect(save.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ listing_id: `${SELLER}:boots_01`, index_revision: 4, index_state: 'active' }),
    ]);
    expect(await LocalCommerceService.getCatalogEntry(`${SELLER}:boots_01`)).toEqual(
      entryOf('boots_01', { revision: 4 }),
    );

    const isCurrent = () => true;
    expect(await CommerceApplication.fetchMarketplaceTags({ kind: TagKind.SHOP, taggedId: SELLER, isCurrent })).toEqual(
      [],
    );
    expect(
      await CommerceApplication.fetchMarketplaceTags({
        kind: TagKind.LISTING,
        taggedId: `${SELLER}:boots_01`,
        isCurrent,
      }),
    ).toEqual([]);
    expect(await CommerceApplication.fetchListingRating(SELLER, 'boots_01')).toBe('unavailable');
    expect(await CommerceApplication.fetchSellerReputationOverview(SELLER)).toEqual({ status: 'unavailable' });
    expect(await CommerceApplication.fetchSellerReviews(SELLER)).toEqual({ status: 'unavailable' });
    expect(await CommerceApplication.fetchListingReviews(SELLER, 'boots_01')).toEqual({ status: 'unavailable' });
  });

  it('stops on stagnant or repeating cursors without amplification and ignores nested or foreign paths', async () => {
    await LocalCommerceService.bulkUpsertCatalogEntries([entryOf('cached_01'), entryOf('nested_gone')]);
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});

    // 1. Stagnant cursor: repeating page of 30 stops immediately without pruning cached_01 (complete=false).
    const fullPage = Array.from({ length: NEXUS_LISTINGS_PER_PAGE }, (_, i) => listing(`item_${i}`));
    const { listPage, fetchJsonIfFound } = serveHomeserver(fullPage);
    listPage.mockResolvedValue(fullPage.map(({ listingId }) => `${LISTINGS_DIR}${listingId}`));

    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(listPage).toHaveBeenCalledTimes(2);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(NEXUS_LISTINGS_PER_PAGE);
    expect(await LocalCommerceService.getCatalogEntry(`${SELLER}:cached_01`)).not.toBeNull();

    // 2. Rotating overlapping duplicate pages stop after MAX_CONSECUTIVE_ZERO_NEW_PAGES without pruning.
    listPage.mockReset();
    fetchJsonIfFound.mockClear();
    const pageA = fullPage.map(({ listingId }) => `${LISTINGS_DIR}${listingId}`);
    const pageB = [...pageA.slice(1), pageA[0]!];
    listPage
      .mockResolvedValueOnce(pageA)
      .mockResolvedValueOnce(pageB)
      .mockResolvedValueOnce(pageA)
      .mockResolvedValue(pageB);
    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(listPage).toHaveBeenCalledTimes(3);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(NEXUS_LISTINGS_PER_PAGE);

    // 3. Nested subdirectory paths and foreign-prefix URLs are ignored so deleted direct children are pruned.
    listPage.mockReset();
    fetchJsonIfFound.mockClear();
    listPage.mockResolvedValueOnce([
      `${LISTINGS_DIR}item_0`,
      `${LISTINGS_DIR}sub/nested_gone`,
      `pubky://${OTHER_SELLER}/pub/pubky.app/marketplace/v1/listings/cached_01`,
    ]);
    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(1);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['item_0']);
    warn.mockRestore();
  });

  it('refuses foreign sellers and unclaimed/unavailable claim mode across seller catalog, refresh, and watchlist', async () => {
    const { listPage, fetchJsonIfFound } = serveHomeserver([listing('boots_01')]);
    const buyer = 'b'.repeat(52);
    vi.spyOn(LocalCommerceService, 'getFavorites').mockResolvedValue([
      {
        id: `${buyer}:${OTHER_SELLER}:foreign_01`,
        owner_id: buyer,
        listing_id: `${OTHER_SELLER}:foreign_01`,
        created_at: 1,
      },
      { id: `${buyer}:${SELLER}:boots_01`, owner_id: buyer, listing_id: `${SELLER}:boots_01`, created_at: 2 },
    ]);
    vi.spyOn(LocalCommerceService, 'getWatchSnapshots').mockResolvedValue([]);
    const save = vi.spyOn(LocalCommerceService, 'saveWatchDetection').mockResolvedValue();

    // Foreign seller calls are no-ops on seller catalog & refresh endpoints.
    expect(await CommerceApplication.fetchSellerCatalogListingsPage(OTHER_SELLER)).toEqual({
      fetchedCount: 0,
      hasMore: false,
      nextSkip: 0,
    });
    await CommerceApplication.fetchSellerCatalogListings(OTHER_SELLER);
    await CommerceApplication.refreshListingsBySeller(OTHER_SELLER);
    expect(listPage).not.toHaveBeenCalled();

    // Watchlist detection only observes the store seller's favorites and never fetches foreign sellers.
    await CommerceApplication.runWatchlistDetection(buyer);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(1);
    expect(fetchJsonIfFound).toHaveBeenCalledWith(`${LISTINGS_DIR}boots_01`);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01']);
    expect(save).toHaveBeenCalledTimes(1);

    // Unclaimed / unavailable claim mode blocks seller catalog, refresh, and watchlist reads completely.
    fetchJsonIfFound.mockClear();
    setStoreSeller(undefined);
    for (const state of [
      { kind: 'unclaimed', claimMode: true } as const,
      { kind: 'unavailable', claimMode: true } as const,
    ]) {
      setStoreStateForTests(state);
      expect(await CommerceApplication.fetchSellerCatalogListingsPage(SELLER)).toEqual({
        fetchedCount: 0,
        hasMore: false,
        nextSkip: 0,
      });
      await CommerceApplication.fetchSellerCatalogListings(SELLER);
      await CommerceApplication.refreshListingsBySeller(SELLER);
      await CommerceApplication.runWatchlistDetection(buyer);
    }
    expect(listPage).not.toHaveBeenCalled();
    expect(fetchJsonIfFound).not.toHaveBeenCalled();
  });

  it('reconciles removed and deleted synced listings on refresh while preserving pending edits and partial-failure resilience', async () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    await LocalCommerceService.upsertListing(listing('removed_01', { revision: 1, state: 'active' }), 'synced');
    await LocalCommerceService.upsertListing(listing('deleted_01', { revision: 1, state: 'active' }), 'synced');
    await LocalCommerceService.upsertListing(listing('pending_01', { revision: 1, state: 'active' }), 'pending');
    await LocalCommerceService.bulkUpsertCatalogEntries([
      entryOf('removed_01', { revision: 1, state: 'active' }),
      entryOf('deleted_01', { revision: 1, state: 'active' }),
      entryOf('pending_01', { revision: 1, state: 'active' }),
    ]);

    // 1. Removed rev 2 + deleted_01 absent from complete directory -> both pruned; pending_01 preserved in both tables.
    serveHomeserver([
      listing('boots_01', { revision: 1, state: 'active' }),
      listing('removed_01', { revision: 2, state: 'removed' }),
    ]);
    await CommerceApplication.refreshListingsBySeller(SELLER);
    expect(idsOf(await LocalCommerceService.getListingsBySeller(SELLER))).toEqual(['boots_01', 'pending_01']);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01', 'pending_01']);

    // 2. Partial read failure commits healthy records and withholds deleted pruning.
    await LocalCommerceService.upsertListing(listing('keep_on_partial', { revision: 1, state: 'active' }), 'synced');
    const unavailable = Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'Unavailable', {
      service: ErrorService.Homeserver,
      operation: 'getJsonIfFound',
    });
    const { fetchJsonIfFound } = serveHomeserver([
      listing('boots_01', { revision: 2, title: 'Updated boots' }),
      listing('flaky_01', { revision: 1 }),
    ]);
    fetchJsonIfFound.mockImplementation(async (url) => {
      if (url.endsWith('/flaky_01')) throw unavailable;
      if (url.endsWith('/boots_01')) {
        return { found: true, json: listing('boots_01', { revision: 2, title: 'Updated boots' }) };
      }
      return { found: false };
    });
    await CommerceApplication.refreshListingsBySeller(SELLER);
    expect(idsOf(await LocalCommerceService.getListingsBySeller(SELLER))).toEqual([
      'boots_01',
      'keep_on_partial',
      'pending_01',
    ]);
    expect((await LocalCommerceService.getListing(`${SELLER}:boots_01`))?.revision).toBe(2);
    expect(warn).toHaveBeenCalled();

    // 3. When local cache is empty and every record read rejects, refresh rejects.
    await CommerceListingModel.table.clear();
    await CommerceCatalogEntryModel.table.clear();
    const { fetchJsonIfFound: failAll } = serveHomeserver([listing('flaky_01')]);
    failAll.mockRejectedValue(unavailable);
    await expect(CommerceApplication.refreshListingsBySeller(SELLER)).rejects.toMatchObject({
      code: ServerErrorCode.SERVICE_UNAVAILABLE,
    });
    warn.mockRestore();
  });

  it('deduplicates concurrent storefront catalog reads for the same seller', async () => {
    const { listPage, fetchJsonIfFound } = serveHomeserver([listing('boots_01')]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    listPage.mockImplementation(async () => {
      await gate;
      return [`${LISTINGS_DIR}boots_01`];
    });

    const first = CommerceApplication.fetchCatalogListingsPage();
    const second = CommerceApplication.fetchSellerCatalogListingsPage(SELLER);
    release();
    await Promise.all([first, second]);

    expect(listPage).toHaveBeenCalledTimes(1);
    expect(fetchJsonIfFound).toHaveBeenCalledTimes(1);
  });

  it('prunes buyer-cached synced listing rows when a complete storefront sweep confirms homeserver deletion', async () => {
    await LocalCommerceService.upsertListing(listing('boots_01', { revision: 1 }), 'synced');
    await LocalCommerceService.upsertListing(listing('gone_01', { revision: 1 }), 'synced');
    await LocalCommerceService.upsertListing(listing('vanished_01', { revision: 1 }), 'synced');
    await LocalCommerceService.upsertListing(listing('pending_01', { revision: 1, title: 'Unsynced' }), 'pending');
    await LocalCommerceService.bulkUpsertCatalogEntries([
      entryOf('boots_01'),
      entryOf('gone_01'),
      entryOf('vanished_01'),
      entryOf('pending_01', { title: 'Unsynced' }),
    ]);

    const { listPage, fetchJsonIfFound } = serveHomeserver([listing('boots_01', { revision: 1 })]);
    // Directory still lists vanished_01, whose file 404s before GET; gone_01 is absent from the directory.
    listPage.mockResolvedValueOnce([`${LISTINGS_DIR}boots_01`, `${LISTINGS_DIR}vanished_01`]);
    fetchJsonIfFound.mockImplementation(async (url) =>
      url.endsWith('/boots_01') ? { found: true, json: listing('boots_01', { revision: 1 }) } : { found: false },
    );

    await CommerceApplication.fetchSellerCatalogListings(SELLER);

    expect(idsOf(await LocalCommerceService.getListingsBySeller(SELLER))).toEqual(['boots_01', 'pending_01']);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual(['boots_01', 'pending_01']);
  });

  it('never overwrites pending, local, failed, or mid-flight staged seller edits during a homeserver refresh', async () => {
    await LocalCommerceService.upsertListing(listing('pending_01', { revision: 1, title: 'Local pending' }), 'pending');
    await LocalCommerceService.upsertListing(listing('local_01', { revision: 1, title: 'Local draft' }), 'local');
    await LocalCommerceService.upsertListing(listing('failed_01', { revision: 1, title: 'Local failed' }), 'failed');
    await LocalCommerceService.upsertListing(listing('raced_01', { revision: 1, title: 'Synced v1' }), 'synced');
    await LocalCommerceService.bulkUpsertCatalogEntries([
      entryOf('pending_01', { revision: 1, title: 'Local pending' }),
      entryOf('local_01', { revision: 1, title: 'Local draft' }),
      entryOf('failed_01', { revision: 1, title: 'Local failed' }),
      entryOf('raced_01', { revision: 1, title: 'Synced v1' }),
    ]);

    const remoteRecords = [
      listing('pending_01', { revision: 2, title: 'Remote v2' }),
      listing('local_01', { revision: 2, title: 'Remote v2' }),
      listing('failed_01', { revision: 2, title: 'Remote v2' }),
      listing('raced_01', { revision: 2, title: 'Remote v2' }),
      listing('synced_01', { revision: 2, title: 'Synced remote v2' }),
    ];
    serveHomeserver(remoteRecords);

    // Stage an unsynced edit to raced_01 AFTER the post-walk snapshot (2nd call) but BEFORE commit.
    const originalGetListings = LocalCommerceService.getListingsBySeller.bind(LocalCommerceService);
    let getCalls = 0;
    vi.spyOn(LocalCommerceService, 'getListingsBySeller').mockImplementation(async (seller) => {
      getCalls += 1;
      const snapshot = await originalGetListings(seller);
      if (getCalls === 2) {
        await LocalCommerceService.upsertListing(
          listing('raced_01', { revision: 1, title: 'Staged after snapshot' }),
          'pending',
        );
        await LocalCommerceService.bulkUpsertCatalogEntries([
          entryOf('raced_01', { revision: 1, title: 'Staged after snapshot' }),
        ]);
      }
      return snapshot;
    });

    await CommerceApplication.refreshListingsBySeller(SELLER);

    expect((await LocalCommerceService.getListing(`${SELLER}:pending_01`))?.record.title).toBe('Local pending');
    expect((await LocalCommerceService.getListing(`${SELLER}:local_01`))?.record.title).toBe('Local draft');
    expect((await LocalCommerceService.getListing(`${SELLER}:failed_01`))?.record.title).toBe('Local failed');
    expect((await LocalCommerceService.getListing(`${SELLER}:raced_01`))?.record.title).toBe('Staged after snapshot');
    expect((await LocalCommerceService.getCatalogEntry(`${SELLER}:raced_01`))?.title).toBe('Staged after snapshot');
    expect((await LocalCommerceService.getListing(`${SELLER}:synced_01`))?.record.title).toBe('Synced remote v2');
  });

  it('protects read-back-pending rows (with auction registration) and mid-walk publishes from pruning', async () => {
    // 1. Seed a synced listing still inside the read-back lag window with auction registration metadata.
    const readBackId = `${SELLER}:auction_lag_01`;
    await LocalCommerceService.upsertListing(listing('auction_lag_01', { revision: 1 }), 'synced');
    await CommerceListingModel.table.update(readBackId, {
      write_id: 'write-lag',
      read_back_pending_since: Date.now(),
      auction_registration: {
        command_id: 'cmd-1',
        issued_at: '2026-01-01T00:00:00.000Z',
        listing_revision: 1,
        reserve_price: { amountMinor: 5000, currency: 'USD', exponent: 2 },
        expected_service_revision: 0,
        expected_record_revision: 0,
        record_revision: 1,
      },
    });
    await LocalCommerceService.upsertListing(listing('old_gone_01', { revision: 1 }), 'synced');
    await CommerceListingModel.table.update(`${SELLER}:old_gone_01`, { write_id: 'write-old' });
    await LocalCommerceService.bulkUpsertCatalogEntries([entryOf('auction_lag_01'), entryOf('old_gone_01')]);

    // 2. Directory walk lists only boots_01 (missing auction_lag_01 & old_gone_01), and a brand-new
    // listing midwalk_01 finishes publishing BETWEEN listPage and fetchJsonIfFound.
    const { listPage, fetchJsonIfFound } = serveHomeserver([listing('boots_01', { revision: 1 })]);
    listPage.mockResolvedValueOnce([`${LISTINGS_DIR}boots_01`]);
    fetchJsonIfFound.mockImplementationOnce(async () => {
      await LocalCommerceService.upsertListing(
        listing('midwalk_01', { revision: 1, title: 'Mid-walk publish' }),
        'synced',
      );
      await CommerceListingModel.table.update(`${SELLER}:midwalk_01`, { write_id: 'write-midwalk' });
      await LocalCommerceService.bulkUpsertCatalogEntries([
        entryOf('midwalk_01', { revision: 1, title: 'Mid-walk publish' }),
      ]);
      return { found: true, json: listing('boots_01', { revision: 1 }) };
    });

    await CommerceApplication.refreshListingsBySeller(SELLER);

    // old_gone_01 is pruned, while auction_lag_01 (with its reserve state!) and midwalk_01 survive in both tables.
    expect(idsOf(await LocalCommerceService.getListingsBySeller(SELLER))).toEqual([
      'auction_lag_01',
      'boots_01',
      'midwalk_01',
    ]);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual([
      'auction_lag_01',
      'boots_01',
      'midwalk_01',
    ]);
    expect((await LocalCommerceService.getListing(readBackId))?.auction_registration?.reserve_price?.amountMinor).toBe(
      5000,
    );

    // Same protection holds on the buyer storefront sweep (`fetchSellerCatalogListings`).
    const { listPage: sweepList, fetchJsonIfFound: sweepGet } = serveHomeserver([listing('boots_01', { revision: 1 })]);
    sweepList.mockResolvedValueOnce([`${LISTINGS_DIR}boots_01`]);
    sweepGet.mockImplementationOnce(async () => {
      await LocalCommerceService.upsertListing(listing('midwalk_02', { revision: 1 }), 'synced');
      await CommerceListingModel.table.update(`${SELLER}:midwalk_02`, { write_id: 'write-midwalk-2' });
      await LocalCommerceService.bulkUpsertCatalogEntries([entryOf('midwalk_02', { revision: 1 })]);
      return { found: true, json: listing('boots_01', { revision: 1 }) };
    });
    await CommerceApplication.fetchSellerCatalogListings(SELLER);
    expect(idsOf(await LocalCommerceService.getListingsBySeller(SELLER))).toEqual([
      'auction_lag_01',
      'boots_01',
      'midwalk_02',
    ]);
    expect(idsOf(await CommerceCatalogEntryModel.table.toArray())).toEqual([
      'auction_lag_01',
      'boots_01',
      'midwalk_02',
    ]);
  });

  it('withholds all absence-based pruning (including missingIds) when pagination terminates on a stagnant short page', async () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const page0Records = Array.from({ length: NEXUS_LISTINGS_PER_PAGE }, (_, index) =>
      listing(`item_${String(index).padStart(3, '0')}`),
    );
    const lastUrl = `${LISTINGS_DIR}item_${String(NEXUS_LISTINGS_PER_PAGE - 1).padStart(3, '0')}`;
    await LocalCommerceService.upsertListing(listing('unseen_01', { revision: 1 }), 'synced');
    await CommerceListingModel.table.update(`${SELLER}:unseen_01`, { write_id: 'w-unseen' });
    await LocalCommerceService.upsertListing(listing('item_000', { revision: 1 }), 'synced');
    await CommerceListingModel.table.update(`${SELLER}:item_000`, { write_id: 'w-0' });
    await LocalCommerceService.bulkUpsertCatalogEntries([entryOf('unseen_01'), entryOf('item_000')]);

    // Page 0 returns a full page; page 1 returns a short terminal page repeating the cursor (`[lastUrl]`).
    // Meanwhile item_000 404s during GET. Because the walk is NOT complete, NEITHER unseen_01 NOR item_000 may be pruned.
    vi.spyOn(CommerceHomeserverService, 'listPage')
      .mockResolvedValueOnce(page0Records.map(({ listingId }) => `${LISTINGS_DIR}${listingId}`))
      .mockResolvedValueOnce([lastUrl]);
    vi.spyOn(CommerceHomeserverService, 'fetchJsonIfFound').mockImplementation(async (url) => {
      if (url.endsWith('/item_000')) return { found: false };
      const id = url.slice(LISTINGS_DIR.length);
      const record = page0Records.find((item) => item.listingId === id);
      return record ? { found: true, json: record } : { found: false };
    });

    await CommerceApplication.refreshListingsBySeller(SELLER);

    expect(await LocalCommerceService.getListing(`${SELLER}:unseen_01`)).not.toBeNull();
    expect(await LocalCommerceService.getCatalogEntry(`${SELLER}:unseen_01`)).not.toBeNull();
    expect(await LocalCommerceService.getListing(`${SELLER}:item_000`)).not.toBeNull();
    expect(await LocalCommerceService.getCatalogEntry(`${SELLER}:item_000`)).not.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('rejects a shop whose payload ownerPubky does not match the requested seller without poisoning either cache', async () => {
    await CommerceShopModel.table.clear();
    const validOtherShop = createCommerceShopFixture({ ownerPubky: OTHER_SELLER, name: 'Foreign Shop' });
    vi.spyOn(CommerceHomeserverService, 'fetchJsonIfFound').mockResolvedValue({
      found: true,
      json: validOtherShop,
    });

    await expect(CommerceApplication.refreshShopOrGetCached(SELLER)).rejects.toMatchObject({
      code: ValidationErrorCode.INVALID_INPUT,
    });
    expect(await LocalCommerceService.getShop(SELLER)).toBeNull();
    expect(await LocalCommerceService.getShop(OTHER_SELLER)).toBeNull();
  });

  it('rejects oversized shop and listing existence probes instead of treating them as 404', async () => {
    const tooLarge = Err.client(
      ClientErrorCode.PAYLOAD_TOO_LARGE,
      'The homeserver returned more bytes than expected.',
      {
        service: ErrorService.Homeserver,
        operation: 'readResponseBytes',
      },
    );
    vi.spyOn(HomeserverService, 'getJsonIfFound').mockImplementation(async ({ rejectTooLarge }) => {
      if (rejectTooLarge) throw tooLarge;
      return { found: false, tooLarge: true };
    });

    await expect(CommerceApplication.fetchShop(SELLER)).rejects.toMatchObject({
      code: ClientErrorCode.PAYLOAD_TOO_LARGE,
    });
    await expect(CommerceApplication['hasPublishedListingRecord'](listing('boots_01'))).rejects.toMatchObject({
      code: ClientErrorCode.PAYLOAD_TOO_LARGE,
    });
  });

  it('preserves optimistic catalog cards for pending, local, and failed edits during a partial storefront refresh', async () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const unsyncedCases = [
      { id: 'pending_boots', status: 'pending' as const },
      { id: 'local_boots', status: 'local' as const },
      { id: 'failed_boots', status: 'failed' as const },
    ];
    for (const { id, status } of unsyncedCases) {
      await LocalCommerceService.upsertListing(listing(id, { revision: 1, title: 'Local boots' }), status);
    }
    await LocalCommerceService.upsertListing(listing('keep_01', { revision: 1, title: 'Cached keep' }), 'synced');
    await LocalCommerceService.bulkUpsertCatalogEntries([
      ...unsyncedCases.map(({ id }) => entryOf(id, { revision: 1, title: 'Local boots' })),
      entryOf('keep_01', { revision: 1, title: 'Cached keep' }),
    ]);

    const unavailable = Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'Unavailable', {
      service: ErrorService.Homeserver,
      operation: 'getJsonIfFound',
    });
    const remoteRecords = [
      ...unsyncedCases.map(({ id }) => listing(id, { revision: 2, title: 'Remote boots' })),
      listing('healthy_01', { revision: 1, title: 'Healthy remote' }),
    ];
    const { listPage, fetchJsonIfFound } = serveHomeserver(remoteRecords);
    listPage.mockResolvedValueOnce([
      ...unsyncedCases.map(({ id }) => `${LISTINGS_DIR}${id}`),
      `${LISTINGS_DIR}healthy_01`,
      `${LISTINGS_DIR}flaky_01`,
    ]);
    fetchJsonIfFound.mockImplementation(async (url) => {
      if (url.endsWith('/flaky_01')) throw unavailable;
      const id = url.slice(LISTINGS_DIR.length);
      const record = remoteRecords.find((item) => item.listingId === id);
      return record ? { found: true, json: record } : { found: false };
    });

    await CommerceApplication.fetchCatalogListingsPage();

    const listings = await LocalCommerceService.getListingsBySeller(SELLER);
    const catalogEntries = await LocalCommerceService.getCatalogEntriesBySeller(SELLER);
    const cardsById = new Map(
      buildMarketplaceCatalogItems(listings, catalogEntries).map((item) => [item.listingId, item]),
    );

    for (const { id, status } of unsyncedCases) {
      expect((await LocalCommerceService.getListing(`${SELLER}:${id}`))?.sync_status).toBe(status);
      expect((await LocalCommerceService.getCatalogEntry(`${SELLER}:${id}`))?.title).toBe('Local boots');
      expect(cardsById.get(id)?.title).toBe('Local boots');
    }
    expect(cardsById.get('healthy_01')?.title).toBe('Healthy remote');
    expect(cardsById.get('keep_01')?.title).toBe('Cached keep');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
