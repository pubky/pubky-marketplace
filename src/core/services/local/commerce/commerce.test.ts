import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/database/franky/franky';
import { clearDatabase } from '@/database/franky/franky.helpers';
import { UNIDENTIFIED_VARIANT_IDENTITY, variantIdentityKey } from '@/libs/commerce/listing-variants';
import { createCommerceSandboxCatalog } from '@/libs/commerce/sandbox-catalog';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { isAppError } from '@/libs/error/error.utils';
import { sanitizeForSentry } from '@/libs/observability/sentry.utils';
import {
  CommerceActivityCheckpointModel,
  CommerceCartItemModel,
  CommerceCatalogEntryModel,
  CommerceDeliveryAddressModel,
  CommerceFavoriteModel,
  CommerceListingDraftModel,
  CommerceListingModel,
  CommerceListingProjectionModel,
  CommerceSavedSearchModel,
  CommerceShippingPresetModel,
  CommerceShopFollowModel,
  CommerceShopModel,
  CommerceSyncJobModel,
  CommerceWatchAlertModel,
  CommerceWatchSnapshotModel,
} from '@/models/commerce/commerce.models';
import type {
  CommerceWatchAlertModelSchema,
  CommerceWatchSnapshotModelSchema,
} from '@/models/commerce/commerce.schema';
import {
  COMMERCE_FIXTURE_BUYER,
  COMMERCE_FIXTURE_SELLER,
  createCommerceCatalogEntryFixture,
  createCommerceListingFixture,
  createCommerceProjectionFixture,
  createCommerceShopFixture,
  createCommerceSyncJobFixture,
} from '@/test/fixtures/commerce/commerce';
import { LocalCommerceService } from './commerce';

describe('LocalCommerceService', () => {
  beforeEach(async () => {
    await db.initialize();
    await Promise.all([
      CommerceShopModel.table.clear(),
      CommerceListingModel.table.clear(),
      CommerceCatalogEntryModel.table.clear(),
      CommerceListingDraftModel.table.clear(),
      CommerceListingProjectionModel.table.clear(),
      CommerceSyncJobModel.table.clear(),
      CommerceFavoriteModel.table.clear(),
      CommerceShopFollowModel.table.clear(),
      CommerceCartItemModel.table.clear(),
      CommerceWatchSnapshotModel.table.clear(),
      CommerceWatchAlertModel.table.clear(),
      CommerceSavedSearchModel.table.clear(),
      CommerceDeliveryAddressModel.table.clear(),
      CommerceShippingPresetModel.table.clear(),
      CommerceActivityCheckpointModel.table.clear(),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('seeds the deterministic sandbox catalog once', async () => {
    const catalog = createCommerceSandboxCatalog();

    await expect(LocalCommerceService.seedSandboxCatalog(catalog)).resolves.toBe(true);
    await expect(LocalCommerceService.seedSandboxCatalog(catalog)).resolves.toBe(false);

    expect(await LocalCommerceService.getAllShops()).toHaveLength(10);
    expect(await LocalCommerceService.getAllListings()).toHaveLength(10);
    expect(await CommerceListingProjectionModel.table.count()).toBe(10);
  });

  it('persists normalized shop and listing cache fields', async () => {
    const shop = createCommerceShopFixture();
    const listing = createCommerceListingFixture();

    await LocalCommerceService.upsertShop(shop, 'pending');
    await LocalCommerceService.upsertListing(listing, 'synced');

    const storedShop = await LocalCommerceService.getShop(COMMERCE_FIXTURE_SELLER);
    const storedListing = await LocalCommerceService.getListing(`${COMMERCE_FIXTURE_SELLER}:boots_01`);

    expect(storedShop).toMatchObject({
      owner_id: COMMERCE_FIXTURE_SELLER,
      revision: 1,
      sync_status: 'pending',
    });
    expect(storedListing).toMatchObject({
      seller_id: COMMERCE_FIXTURE_SELLER,
      category_id: 'fashion-shoes-boots',
      format: 'fixed_price',
      currency: 'USD',
      price_minor: 12_500,
      sync_status: 'synced',
    });
  });

  it('deletes a listing from the record, projection, and catalog caches at once', async () => {
    const listing = createCommerceListingFixture();
    const compositeId = `${COMMERCE_FIXTURE_SELLER}:boots_01`;
    await LocalCommerceService.upsertListing(listing, 'synced');
    await CommerceListingProjectionModel.upsert(createCommerceProjectionFixture());
    await LocalCommerceService.bulkUpsertCatalogEntries([createCommerceCatalogEntryFixture()]);

    await LocalCommerceService.deleteListing(compositeId);

    expect(await LocalCommerceService.getListing(compositeId)).toBeNull();
    expect(await LocalCommerceService.getListingProjection(compositeId)).toBeNull();
    expect(await LocalCommerceService.getCatalogEntry(compositeId)).toBeNull();
  });

  it('bulk-upserts discovered catalog entries and reads them back newest first, by seller, and by id', async () => {
    const older = createCommerceCatalogEntryFixture({
      updated_at: Date.parse('2026-08-19T20:00:00.000Z'),
    });
    const newerOtherSeller = createCommerceCatalogEntryFixture({
      id: `${COMMERCE_FIXTURE_BUYER}:jacket_01`,
      seller_id: COMMERCE_FIXTURE_BUYER,
      listing_id: 'jacket_01',
      title: 'Selvedge denim jacket',
      updated_at: Date.parse('2026-08-19T22:00:00.000Z'),
    });

    await LocalCommerceService.bulkUpsertCatalogEntries([older, newerOtherSeller]);
    // A rediscovery of the same listing replaces the row instead of duplicating it.
    const reindexed = { ...older, revision: 2, title: 'Vintage leather boots (reindexed)' };
    await LocalCommerceService.bulkUpsertCatalogEntries([reindexed]);

    const all = await LocalCommerceService.getAllCatalogEntries();
    expect(all.map(({ id }) => id)).toEqual([newerOtherSeller.id, older.id]);

    const bySeller = await LocalCommerceService.getCatalogEntriesBySeller(COMMERCE_FIXTURE_SELLER);
    expect(bySeller).toEqual([reindexed]);

    const byId = await LocalCommerceService.getCatalogEntry(older.id);
    expect(byId).toMatchObject({ revision: 2, title: 'Vintage leather boots (reindexed)' });
  });

  it('stages public records and their retry jobs in the same local transaction', async () => {
    const shop = createCommerceShopFixture();
    const listing = createCommerceListingFixture();
    const shopJob = createCommerceSyncJobFixture({
      id: '018f47d2-6a27-7c23-a49d-6b21bb770125',
      entity_type: 'shop',
      entity_id: COMMERCE_FIXTURE_SELLER,
      operation: 'publish',
    });
    const listingJob = createCommerceSyncJobFixture();

    await LocalCommerceService.stageShopSync(shop, shopJob);
    await LocalCommerceService.stageListingSync(listing, listingJob);

    expect(await LocalCommerceService.getShop(COMMERCE_FIXTURE_SELLER)).toMatchObject({ sync_status: 'pending' });
    expect(await LocalCommerceService.getListing(`${COMMERCE_FIXTURE_SELLER}:boots_01`)).toMatchObject({
      sync_status: 'pending',
    });
    expect(await CommerceSyncJobModel.findById(shopJob.id)).toMatchObject({ entity_type: 'shop' });
    expect(await CommerceSyncJobModel.findById(listingJob.id)).toMatchObject({ entity_type: 'listing' });
  });

  it('discards a staged shop and its job after a failed write', async () => {
    const shop = createCommerceShopFixture();
    const job = createCommerceSyncJobFixture({
      id: '018f47d2-6a27-7c23-a49d-6b21bb770126',
      entity_type: 'shop',
      entity_id: COMMERCE_FIXTURE_SELLER,
      operation: 'publish',
    });
    await LocalCommerceService.stageShopSync(shop, job);

    await LocalCommerceService.discardStagedShopSync(shop, job.id);

    expect(await LocalCommerceService.getShop(COMMERCE_FIXTURE_SELLER)).toBeNull();
    expect(await CommerceSyncJobModel.findById(job.id)).toBeNull();
  });

  it('keeps a shop saved since the failed write was staged', async () => {
    const staged = createCommerceShopFixture();
    const saved = { ...staged, name: 'Saved meanwhile', revision: staged.revision + 1 };
    const job = createCommerceSyncJobFixture({
      id: '018f47d2-6a27-7c23-a49d-6b21bb770127',
      entity_type: 'shop',
      entity_id: COMMERCE_FIXTURE_SELLER,
      operation: 'publish',
    });
    await LocalCommerceService.stageShopSync(staged, job);
    await LocalCommerceService.upsertShop(saved, 'synced');

    await LocalCommerceService.discardStagedShopSync(staged, job.id);

    expect(await LocalCommerceService.getShop(COMMERCE_FIXTURE_SELLER)).toMatchObject({ record: saved });
    expect(await CommerceSyncJobModel.findById(job.id)).toBeNull();
  });

  it('preserves a pending registration marker during seller catalog refresh', async () => {
    const listing = createCommerceListingFixture();
    const listingId = `${listing.ownerPubky}:${listing.listingId}`;
    await LocalCommerceService.upsertListing(listing, 'synced');
    await expect(
      LocalCommerceService.settleListingRegistration(
        listingId,
        await LocalCommerceService.getListingRowGeneration(listingId),
        { status: 'unregistered' },
      ),
    ).resolves.toBe(true);

    const refreshed = { ...listing, revision: listing.revision + 1, title: 'Refreshed boots' };
    await LocalCommerceService.commitSellerCatalogRefresh(
      [createCommerceCatalogEntryFixture({ revision: refreshed.revision })],
      [refreshed],
    );

    await expect(LocalCommerceService.getListing(`${listing.ownerPubky}:${listing.listingId}`)).resolves.toMatchObject({
      revision: refreshed.revision,
      registration_status: 'unregistered',
    });
  });

  it('applies a registration outcome read after an overlapping refresh, keeping the refreshed record', async () => {
    const listing = createCommerceListingFixture();
    const listingId = `${listing.ownerPubky}:${listing.listingId}`;
    await LocalCommerceService.upsertListing(listing, 'synced');

    const refreshed = { ...listing, revision: listing.revision + 1, title: 'Refreshed boots' };
    await LocalCommerceService.commitSellerCatalogRefresh(
      [createCommerceCatalogEntryFixture({ revision: refreshed.revision })],
      [refreshed],
    );
    const observed = await LocalCommerceService.getListingRowGeneration(listingId);

    await expect(
      LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'registered' }),
    ).resolves.toBe(true);
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: refreshed,
      revision: refreshed.revision,
      registration_status: 'registered',
    });
  });

  describe('settleListingRegistration compares the generation read before the attempt', () => {
    const listing = createCommerceListingFixture();
    const listingId = `${listing.ownerPubky}:${listing.listingId}`;

    it('drops an outcome read before an overlapping refresh', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      await LocalCommerceService.settleListingRegistration(
        listingId,
        await LocalCommerceService.getListingRowGeneration(listingId),
        { status: 'registered' },
      );
      const stale = await LocalCommerceService.getListingRowGeneration(listingId);

      const refreshed = { ...listing, revision: listing.revision + 1, title: 'Refreshed boots' };
      await LocalCommerceService.commitSellerCatalogRefresh(
        [createCommerceCatalogEntryFixture({ revision: refreshed.revision })],
        [refreshed],
      );

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, stale, { status: 'not_found' }),
      ).resolves.toBe(false);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
        revision: refreshed.revision,
        registration_status: 'registered',
      });
    });

    it('drops an outcome read before a newer staged edit, keeping the edit and its retry job', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);
      const staged = { ...listing, revision: listing.revision + 1, title: 'Newer staged title' };
      const job = createCommerceSyncJobFixture({ id: '018f47d2-6a27-7c23-a49d-6b21bb770126' });
      await LocalCommerceService.stageListingSync(staged, job, 'unregistered');

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
      ).resolves.toBe(false);
      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'registered' }),
      ).resolves.toBe(false);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
        record: staged,
        sync_status: 'pending',
        registration_status: 'unregistered',
      });
      await expect(CommerceSyncJobModel.findById(job.id)).resolves.toMatchObject({ status: 'pending' });
    });

    it('does not re-create a row deleted after the attempt read it', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);
      await LocalCommerceService.deleteListing(listingId);

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'unregistered' }),
      ).resolves.toBe(false);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toBeNull();
    });

    it('refuses an outcome read against no row after a create and a delete (absent, then absent again)', async () => {
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);
      expect(observed).toBeNull();
      await LocalCommerceService.upsertListing(listing, 'synced');
      await LocalCommerceService.deleteListing(listingId);

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'registered' }),
      ).resolves.toBe(false);
      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
      ).resolves.toBe(false);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toBeNull();
    });

    it('refuses an outcome read against no row while a row now exists', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, null, { status: 'not_found' }),
      ).resolves.toBe(false);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
        registration_status: undefined,
      });
    });

    it('deletes a synced cache with no sync job, with its projection and catalog entry', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      await CommerceListingProjectionModel.upsert(createCommerceProjectionFixture());
      await LocalCommerceService.bulkUpsertCatalogEntries([createCommerceCatalogEntryFixture()]);
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
      ).resolves.toBe(true);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toBeNull();
      expect(await CommerceListingProjectionModel.table.get(listingId)).toBeUndefined();
      expect(await CommerceCatalogEntryModel.table.get(listingId)).toBeUndefined();
    });

    it('keeps a pending publication row and its sync job, marking the row not_found', async () => {
      const job = createCommerceSyncJobFixture({ id: '018f47d2-6a27-7c23-a49d-6b21bb770127' });
      await LocalCommerceService.stageListingSync(listing, job, 'unregistered');
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
      ).resolves.toBe(true);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
        record: listing,
        sync_status: 'pending',
        registration_status: 'not_found',
      });
      await expect(CommerceSyncJobModel.findById(job.id)).resolves.toMatchObject({ status: 'pending' });
    });

    it('keeps a synced row that still has a sync job, marking it not_found', async () => {
      const job = createCommerceSyncJobFixture({ id: '018f47d2-6a27-7c23-a49d-6b21bb770128' });
      await LocalCommerceService.stageListingSync(listing, job, 'unregistered');
      await LocalCommerceService.upsertListing(listing, 'synced');
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);

      await expect(
        LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
      ).resolves.toBe(true);
      await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
        sync_status: 'synced',
        registration_status: 'not_found',
      });
      await expect(CommerceSyncJobModel.findById(job.id)).resolves.toMatchObject({ status: 'pending' });
    });

    describe('a publish acked but never read back', () => {
      const stagePublishReadBackPending = async () => {
        const job = createCommerceSyncJobFixture({ id: '018f47d2-6a27-7c23-a49d-6b21bb770129' });
        const staged = await LocalCommerceService.stageListingSync(listing, job, 'unregistered');
        return await LocalCommerceService.markPublishedListingSynced(listing, staged, true);
      };

      it('refuses a deletion or a not_found, keeping the row pending and marked', async () => {
        const observed = await stagePublishReadBackPending();
        await expect(LocalCommerceService.getListingRegistrationState(listingId)).resolves.toMatchObject({
          readBackPending: true,
        });

        await expect(
          LocalCommerceService.settleListingRegistration(listingId, observed, { recordDeleted: true }),
        ).resolves.toBe(false);
        await expect(
          LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'not_found' }),
        ).resolves.toBe(false);
        await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
          sync_status: 'synced',
          registration_status: 'unregistered',
          read_back_pending_since: expect.any(Number),
        });
      });

      it('clears the marker once registered', async () => {
        const observed = await stagePublishReadBackPending();

        await expect(
          LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'registered' }),
        ).resolves.toBe(true);
        const registered = await LocalCommerceService.getListing(listingId);
        expect(registered).toMatchObject({ registration_status: 'registered' });
        expect(registered?.read_back_pending_since).toBeUndefined();
      });

      it('clears the marker when a successful homeserver read rewrites the row', async () => {
        await stagePublishReadBackPending();

        await LocalCommerceService.upsertListing(listing, 'synced');
        const observed = await LocalCommerceService.getListingRowGeneration(listingId);
        await expect(LocalCommerceService.getListingRegistrationState(listingId)).resolves.toMatchObject({
          readBackPending: false,
        });
        await expect(
          LocalCommerceService.settleListingRegistration(listingId, observed, { status: 'not_found' }),
        ).resolves.toBe(true);
      });
    });
  });

  describe('the persisted auction registration command', () => {
    const listing = createCommerceListingFixture();
    const listingId = `${listing.ownerPubky}:${listing.listingId}`;
    const command = {
      command_id: '018f47d2-6a27-7c23-a49d-6b21bb770140',
      issued_at: '2026-09-30T10:00:00.000Z',
      listing_revision: listing.revision,
      reserve_price: { amountMinor: 8_000, currency: 'USD', exponent: 2 },
      expected_service_revision: 0,
      expected_record_revision: 0,
      record_revision: 1,
    };
    const persist = async () => {
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);
      return await LocalCommerceService.persistAuctionRegistration(listingId, observed, command);
    };

    it('is stored only on the observed generation and advances it', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);
      const stored = await LocalCommerceService.persistAuctionRegistration(listingId, observed, command);

      expect(stored).not.toBeNull();
      expect(stored?.writeId).not.toBe(observed?.writeId);
      await expect(LocalCommerceService.persistAuctionRegistration(listingId, observed, command)).resolves.toBeNull();
      await expect(LocalCommerceService.persistAuctionRegistration(listingId, null, command)).resolves.toBeNull();
      await expect(LocalCommerceService.getListingRegistrationState(listingId)).resolves.toEqual({
        generation: stored,
        auctionRegistration: command,
        readBackPending: false,
        registrationStatus: undefined,
      });
    });

    it('survives every whole-row write of the listing', async () => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      await persist();
      const edited = { ...listing, revision: listing.revision + 1, title: 'Edited boots' };

      await LocalCommerceService.stageListingSync(edited, createCommerceSyncJobFixture(), 'unregistered');
      expect((await LocalCommerceService.getListing(listingId))?.auction_registration).toEqual(command);
      await LocalCommerceService.upsertListing(edited, 'synced');
      expect((await LocalCommerceService.getListing(listingId))?.auction_registration).toEqual(command);
      await LocalCommerceService.commitSellerCatalogRefresh(
        [createCommerceCatalogEntryFixture({ revision: edited.revision })],
        [edited],
      );
      expect((await LocalCommerceService.getListing(listingId))?.auction_registration).toEqual(command);
    });

    it.each([
      ['a NOT_FOUND refusal', { status: 'not_found' as const }],
      ['a deleted record on a row with pending publication', { recordDeleted: true as const }],
    ])('is cleared by %s in the same compare-and-write', async (_name, outcome) => {
      await LocalCommerceService.stageListingSync(listing, createCommerceSyncJobFixture(), 'unregistered');
      await persist();
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);

      await expect(LocalCommerceService.settleListingRegistration(listingId, observed, outcome)).resolves.toBe(true);
      const row = await LocalCommerceService.getListing(listingId);
      expect(row).toMatchObject({ registration_status: 'not_found' });
      expect(row?.auction_registration).toBeUndefined();
    });

    it.each(['registered', 'unregistered'] as const)('is kept by a %s outcome, for replay', async (status) => {
      await LocalCommerceService.upsertListing(listing, 'synced');
      await persist();
      const observed = await LocalCommerceService.getListingRowGeneration(listingId);

      await LocalCommerceService.settleListingRegistration(listingId, observed, { status });
      expect((await LocalCommerceService.getListing(listingId))?.auction_registration).toEqual(command);
    });
  });

  it('rejects a sync job scoped to a different public record', async () => {
    const listing = createCommerceListingFixture();
    const mismatchedJob = createCommerceSyncJobFixture({ entity_id: 'other_listing' });

    await expect(LocalCommerceService.stageListingSync(listing, mismatchedJob)).rejects.toMatchObject({
      name: 'AppError',
      code: 'INVALID_INPUT',
      category: 'validation',
    });
    expect(await CommerceListingModel.table.count()).toBe(0);
    expect(await CommerceSyncJobModel.table.count()).toBe(0);
  });

  it('keeps listing drafts account-scoped and preserves their creation timestamp', async () => {
    await LocalCommerceService.upsertDraft({
      ownerId: COMMERCE_FIXTURE_SELLER,
      listingId: 'boots_01',
      data: { ownerPubky: COMMERCE_FIXTURE_SELLER, listingId: 'boots_01', title: 'First title' },
      now: 100,
    });
    await LocalCommerceService.upsertDraft({
      ownerId: COMMERCE_FIXTURE_SELLER,
      listingId: 'boots_01',
      data: { ownerPubky: COMMERCE_FIXTURE_SELLER, listingId: 'boots_01', title: 'Updated title' },
      now: 200,
    });
    await LocalCommerceService.upsertDraft({
      ownerId: COMMERCE_FIXTURE_BUYER,
      listingId: 'private',
      data: { ownerPubky: COMMERCE_FIXTURE_BUYER, listingId: 'private', title: 'Other account' },
      now: 300,
    });

    const sellerDrafts = await LocalCommerceService.getDraftsByOwner(COMMERCE_FIXTURE_SELLER);

    expect(sellerDrafts).toHaveLength(1);
    expect(sellerDrafts[0]).toMatchObject({
      created_at: 100,
      updated_at: 200,
      data: { title: 'Updated title' },
    });
  });

  it('rejects a draft whose embedded identity does not match its storage scope', async () => {
    await expect(
      LocalCommerceService.upsertDraft({
        ownerId: COMMERCE_FIXTURE_SELLER,
        listingId: 'boots_01',
        data: { ownerPubky: COMMERCE_FIXTURE_BUYER, listingId: 'other', title: 'Cross-account draft' },
        now: 100,
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'INVALID_INPUT',
      category: 'validation',
    });

    expect(await CommerceListingDraftModel.table.count()).toBe(0);
  });

  it("stores photo blobs on the draft row and never returns another identity's drafts", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    await LocalCommerceService.upsertDraft({
      ownerId: COMMERCE_FIXTURE_SELLER,
      listingId: 'boots_01',
      data: {
        ownerPubky: COMMERCE_FIXTURE_SELLER,
        listingId: 'boots_01',
        form: {
          title: 'First title',
          mediaRefs: [
            { kind: 'new', key: 'p1', altText: 'Front', name: 'front.jpg', type: 'image/jpeg', lastModified: 1 },
          ],
        },
      },
      now: 100,
      mediaBlobs: { p1: blob },
    });
    await LocalCommerceService.upsertDraft({
      ownerId: COMMERCE_FIXTURE_BUYER,
      listingId: 'private',
      data: { ownerPubky: COMMERCE_FIXTURE_BUYER, listingId: 'private', form: { title: 'Other account' } },
      now: 300,
    });

    const sellerDrafts = await LocalCommerceService.getDraftsByOwner(COMMERCE_FIXTURE_SELLER);
    expect(sellerDrafts).toHaveLength(1);
    expect(sellerDrafts[0].media_blobs?.p1).toBeInstanceOf(Blob);
    expect(sellerDrafts[0].media_blobs?.p1.size).toBe(3);
    const raw = await CommerceListingDraftModel.table.get(`${COMMERCE_FIXTURE_SELLER}:boots_01`);
    expect(raw?.media_blobs?.p1).not.toBeInstanceOf(Blob);
    expect(raw?.media_blobs?.p1).toEqual(expect.objectContaining({ type: 'image/jpeg' }));
    expect(ArrayBuffer.isView((raw?.media_blobs?.p1 as { bytes?: unknown } | undefined)?.bytes)).toBe(true);
    expect(await LocalCommerceService.getDraftsByOwner(COMMERCE_FIXTURE_BUYER)).toHaveLength(1);
    expect((await LocalCommerceService.getDraftsByOwner(COMMERCE_FIXTURE_BUYER))[0].listing_id).toBe('private');
  });

  it('completes a staged sync job by removing it', async () => {
    const job = createCommerceSyncJobFixture();
    await LocalCommerceService.stageListingSync(createCommerceListingFixture(), job);
    expect(await CommerceSyncJobModel.findById(job.id)).toMatchObject({ status: 'pending' });

    await LocalCommerceService.completeSyncJob(job.id);
    expect(await CommerceSyncJobModel.findById(job.id)).toBeNull();
  });

  it('persists idempotent favorites and shop follows per owner', async () => {
    const listingId = `${COMMERCE_FIXTURE_BUYER}:boots_01`;

    await LocalCommerceService.createFavorite(COMMERCE_FIXTURE_SELLER, listingId, 100);
    await LocalCommerceService.createFavorite(COMMERCE_FIXTURE_SELLER, listingId, 200);
    await LocalCommerceService.createShopFollow(COMMERCE_FIXTURE_SELLER, COMMERCE_FIXTURE_BUYER, 300);

    expect(await LocalCommerceService.isFavorite(COMMERCE_FIXTURE_SELLER, listingId)).toBe(true);
    expect(await LocalCommerceService.getFavorites(COMMERCE_FIXTURE_SELLER)).toHaveLength(1);
    expect(await LocalCommerceService.isShopFollowed(COMMERCE_FIXTURE_SELLER, COMMERCE_FIXTURE_BUYER)).toBe(true);

    await LocalCommerceService.deleteFavorite(COMMERCE_FIXTURE_SELLER, listingId, 400);
    await LocalCommerceService.deleteShopFollow(COMMERCE_FIXTURE_SELLER, COMMERCE_FIXTURE_BUYER);

    expect(await LocalCommerceService.isFavorite(COMMERCE_FIXTURE_SELLER, listingId)).toBe(false);
    expect(await LocalCommerceService.isShopFollowed(COMMERCE_FIXTURE_SELLER, COMMERCE_FIXTURE_BUYER)).toBe(false);
    // The unwatch left a mergeable tombstone; re-watching clears it again.
    expect(await LocalCommerceService.getWatchTombstones(COMMERCE_FIXTURE_SELLER)).toEqual([
      expect.objectContaining({ listing_id: listingId, removed_at: 400 }),
    ]);
    await LocalCommerceService.createFavorite(COMMERCE_FIXTURE_SELLER, listingId, 500);
    expect(await LocalCommerceService.getWatchTombstones(COMMERCE_FIXTURE_SELLER)).toEqual([]);
  });

  it('persists account-scoped cart quantities against real listing variants', async () => {
    const listing = createCommerceListingFixture();
    listing.variants[0].quantity = 3;
    await LocalCommerceService.upsertListing(listing, 'synced');
    const listingId = `${COMMERCE_FIXTURE_SELLER}:${listing.listingId}`;

    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_01', 2, 100);
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_01', 3, 200);

    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([
      expect.objectContaining({ listing_id: listingId, variant_id: 'variant_01', quantity: 3, added_at: 100 }),
    ]);
    await expect(
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_01', 4, 300),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await LocalCommerceService.clearCart(COMMERCE_FIXTURE_BUYER);
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
  });

  it('prevents an older synced listing write from replacing a newer synced revision while still rolling back a higher pending row', async () => {
    const rev2 = createCommerceListingFixture({ revision: 2, title: 'Older synced' });
    const rev3 = createCommerceListingFixture({ revision: 3, title: 'Newer synced' });
    const rev4Pending = createCommerceListingFixture({ revision: 4, title: 'Staged pending' });
    const listingId = `${COMMERCE_FIXTURE_SELLER}:${rev3.listingId}`;

    await LocalCommerceService.upsertListing(rev3, 'synced');
    await LocalCommerceService.upsertListing(rev2, 'synced');
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      revision: 3,
      record: rev3,
      sync_status: 'synced',
    });

    await LocalCommerceService.upsertListing(rev4Pending, 'pending');
    await LocalCommerceService.upsertListing(rev3, 'synced');
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      revision: 3,
      record: rev3,
      sync_status: 'synced',
    });
  });

  it('preserves typed AppError details when reads, writes, or the transaction fail inside upsertListing', async () => {
    const record = createCommerceListingFixture({ revision: 2 });

    // 1. Failed write (e.g. QuotaExceededError) surfaces as WRITE_FAILED AppError with operation context.
    const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');
    const putSpy = vi.spyOn(CommerceListingModel.table, 'put').mockRejectedValueOnce(quotaError);
    const writeErr = await LocalCommerceService.upsertListing(record, 'synced').catch((error: unknown) => error);
    expect(isAppError(writeErr)).toBe(true);
    expect(writeErr).toMatchObject({
      code: DatabaseErrorCode.WRITE_FAILED,
      service: ErrorService.Local,
      operation: 'upsert',
      cause: quotaError,
    });
    putSpy.mockRestore();

    // 2. Failed read inside the transaction surfaces as QUERY_FAILED AppError with operation context.
    const readError = new DOMException('Read failed', 'UnknownError');
    const getSpy = vi.spyOn(CommerceListingModel.table, 'get').mockRejectedValueOnce(readError);
    const caughtRead = await LocalCommerceService.upsertListing(record, 'synced').catch((error: unknown) => error);
    expect(isAppError(caughtRead)).toBe(true);
    expect(caughtRead).toMatchObject({
      code: DatabaseErrorCode.QUERY_FAILED,
      service: ErrorService.Local,
      operation: 'findById',
      cause: readError,
    });
    getSpy.mockRestore();

    // 3. Transaction-level raw failure (e.g. QuotaExceededError on commit) is wrapped as WRITE_FAILED AppError.
    const txQuotaError = new DOMException('Transaction quota exceeded', 'QuotaExceededError');
    const txSpy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(txQuotaError);
    const caughtTx = await LocalCommerceService.upsertListing(record, 'synced').catch((error: unknown) => error);
    expect(isAppError(caughtTx)).toBe(true);
    expect(caughtTx).toMatchObject({
      code: DatabaseErrorCode.WRITE_FAILED,
      service: ErrorService.Local,
      operation: 'upsertListing',
      cause: txQuotaError,
    });
    txSpy.mockRestore();

    // 4. Existing AppError instances raised inside the transaction are preserved untouched.
    const existingAppError = Err.database(DatabaseErrorCode.WRITE_FAILED, 'Already typed', {
      service: ErrorService.Local,
      operation: 'customOp',
    });
    const findSpy = vi.spyOn(CommerceListingModel, 'findById').mockRejectedValueOnce(existingAppError);
    await expect(LocalCommerceService.upsertListing(record, 'synced')).rejects.toBe(existingAppError);
    findSpy.mockRestore();
  });

  it('reports QUERY_FAILED when commitSellerCatalogRefresh fails to read existing listings and WRITE_FAILED on write errors', async () => {
    const record = createCommerceListingFixture({ revision: 2 });
    const entry = createCommerceCatalogEntryFixture({ listing_id: record.listingId, revision: 2 });

    const readError = new DOMException('Bulk read failed', 'UnknownError');
    const bulkGetSpy = vi.spyOn(CommerceListingModel.table, 'bulkGet').mockRejectedValueOnce(readError);
    const caughtRead = await LocalCommerceService.commitSellerCatalogRefresh([entry], [record]).catch(
      (error: unknown) => error,
    );
    expect(isAppError(caughtRead)).toBe(true);
    expect(caughtRead).toMatchObject({
      code: DatabaseErrorCode.QUERY_FAILED,
      service: ErrorService.Local,
      operation: 'findByIdsPreserveOrder',
      cause: readError,
    });
    bulkGetSpy.mockRestore();

    const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');
    const bulkPutSpy = vi.spyOn(CommerceListingModel.table, 'bulkPut').mockRejectedValueOnce(quotaError);
    const caughtWrite = await LocalCommerceService.commitSellerCatalogRefresh([entry], [record]).catch(
      (error: unknown) => error,
    );
    expect(isAppError(caughtWrite)).toBe(true);
    expect(caughtWrite).toMatchObject({
      code: DatabaseErrorCode.WRITE_FAILED,
      service: ErrorService.Local,
      operation: 'commitSellerCatalogRefresh',
      cause: { name: 'QuotaExceededError' },
    });
    bulkPutSpy.mockRestore();
  });

  it('fences upsertListing against pending rows and mid-flight local writes when preservePending is set', async () => {
    const rev1 = createCommerceListingFixture({
      revision: 1,
      variants: [{ id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const rev2 = createCommerceListingFixture({
      revision: 2,
      variants: [{ id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;

    // 1. Preserve a pending row when preservePending is true, while default upsertListing still allows rollback.
    await LocalCommerceService.upsertListing(rev2, 'pending');
    const pendingRow = await LocalCommerceService.getListing(listingId);
    await LocalCommerceService.upsertListing(rev1, 'synced', { preservePending: true });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: rev2,
      revision: 2,
      sync_status: 'pending',
      write_id: pendingRow?.write_id,
    });

    // 2. Preserve a row whose write_id changed after expectedGeneration was observed (mid-flight publish or edit).
    await LocalCommerceService.upsertListing(rev1, 'synced');
    const observedGen = await LocalCommerceService.getListingRowGeneration(listingId);
    await LocalCommerceService.upsertListing(rev2, 'pending');
    const midFlightGen = await LocalCommerceService.getListingRowGeneration(listingId);
    const syncedGen = await LocalCommerceService.markPublishedListingSynced(rev2, midFlightGen, true);
    expect(syncedGen).not.toBeNull();

    // Even a same-revision rev2 synced write with stale observedGen must not clobber write_id or read_back_pending_since.
    await LocalCommerceService.upsertListing(rev2, 'synced', {
      preservePending: true,
      expectedGeneration: observedGen,
    });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: rev2,
      revision: 2,
      sync_status: 'synced',
      write_id: syncedGen?.writeId,
      read_back_pending_since: expect.any(Number),
    });

    // 3. Matching expectedGeneration on a synced row permits updating to a newer revision.
    const rev3 = createCommerceListingFixture({ revision: 3, title: 'Rev 3' });
    await LocalCommerceService.upsertListing(rev3, 'synced', {
      preservePending: true,
      expectedGeneration: syncedGen,
    });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: rev3,
      revision: 3,
      sync_status: 'synced',
    });

    // 4. Mid-flight deletion is not resurrected when expectedGeneration expected a present row.
    const rev3Gen = await LocalCommerceService.getListingRowGeneration(listingId);
    await CommerceListingModel.table.delete(listingId);
    await LocalCommerceService.upsertListing(rev3, 'synced', {
      preservePending: true,
      expectedGeneration: rev3Gen,
    });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toBeNull();

    // 5. Observing an absent row (expectedGeneration: null) persists while still absent,
    //    and skips if a row was created mid-flight.
    await LocalCommerceService.upsertListing(rev1, 'synced', {
      preservePending: true,
      expectedGeneration: null,
    });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: rev1,
      revision: 1,
      sync_status: 'synced',
    });

    await LocalCommerceService.upsertListing(rev2, 'synced', {
      preservePending: true,
      expectedGeneration: null,
    });
    await expect(LocalCommerceService.getListing(listingId)).resolves.toMatchObject({
      record: rev1,
      revision: 1,
      sync_status: 'synced',
    });
  });

  it('keeps award rows distinct and preserves them when ordinary checkout clears', async () => {
    const listing = createCommerceListingFixture();
    await LocalCommerceService.upsertListing(listing, 'synced');
    const listingId = `${COMMERCE_FIXTURE_SELLER}:${listing.listingId}`;

    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_01', 1, 100);
    await LocalCommerceService.upsertAwardCartItem(
      COMMERCE_FIXTURE_BUYER,
      listingId,
      'variant_01',
      2,
      'award-1',
      200,
      200,
    );

    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ quantity: 1 }),
        expect.objectContaining({ pricing_source: 'offer', award_id: 'award-1', quantity: 2 }),
      ]),
    );

    await LocalCommerceService.clearCart(COMMERCE_FIXTURE_BUYER);
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([
      expect.objectContaining({ pricing_source: 'offer', award_id: 'award-1' }),
    ]);

    await LocalCommerceService.deleteCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_01', 'award-1');
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
  });

  it('clears only one seller ordinary cart lines when sellerPubky is given, keeping other sellers and offer awards', async () => {
    const otherSeller = 'z'.repeat(52);
    const storeListing = createCommerceListingFixture({ ownerPubky: COMMERCE_FIXTURE_SELLER, listingId: 'item_store' });
    const otherListing = createCommerceListingFixture({ ownerPubky: otherSeller, listingId: 'item_other' });
    otherListing.variants[0].quantity = 3;
    await LocalCommerceService.upsertListing(storeListing, 'synced');
    await LocalCommerceService.upsertListing(otherListing, 'synced');
    const storeCompositeId = `${COMMERCE_FIXTURE_SELLER}:${storeListing.listingId}`;
    const otherCompositeId = `${otherSeller}:${otherListing.listingId}`;

    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, storeCompositeId, 'variant_01', 1, 100);
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, otherCompositeId, 'variant_01', 2, 150);
    await LocalCommerceService.upsertAwardCartItem(
      COMMERCE_FIXTURE_BUYER,
      storeCompositeId,
      'variant_01',
      1,
      'award-store',
      200,
      200,
    );

    await LocalCommerceService.clearCart(COMMERCE_FIXTURE_BUYER, COMMERCE_FIXTURE_SELLER);
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ listing_id: otherCompositeId, quantity: 2 }),
        expect.objectContaining({ listing_id: storeCompositeId, pricing_source: 'offer', award_id: 'award-store' }),
      ]),
    );
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toHaveLength(2);
  });

  it('captures variant identity on cart writes and stamps legacy cart lines before listing refreshes reuse a variant ID', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'tee_01',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_3', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'tee_01',
      revision: 2,
      variants: [
        { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const unchangedListing = createCommerceListingFixture({
      listingId: 'mug_01',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'MUG-BLK', options: { color: 'Black' }, quantity: 4, mediaIds: [], enabled: true },
      ],
    });
    const teeId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const mugId = `${unchangedListing.ownerPubky}:${unchangedListing.listingId}`;
    const smallIdentity = variantIdentityKey(rev1.variants[0]);
    const mediumIdentity = variantIdentityKey(rev2.variants[0]);
    const mugIdentity = variantIdentityKey(unchangedListing.variants[0]);

    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertListing(unchangedListing, 'synced');

    // 1. Fresh cart write persists variant_identity and variant_label.
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 1, 100);
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, mugId, 'variant_1', 2, 110);

    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          listing_id: teeId,
          variant_id: 'variant_1',
          variant_identity: smallIdentity,
          variant_label: ['S'],
        }),
        expect.objectContaining({
          listing_id: mugId,
          variant_id: 'variant_1',
          variant_identity: mugIdentity,
          variant_label: ['Black'],
        }),
      ]),
    );

    // 2. Legacy cart row (written without variant_identity) is stamped atomically before rev 2 replaces rev 1.
    const legacyBuyer = 'd'.repeat(52);
    const legacyRowId = `${legacyBuyer}|${teeId}|variant_1`;
    await CommerceCartItemModel.upsert({
      id: legacyRowId,
      owner_id: legacyBuyer,
      listing_id: teeId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 50,
      updated_at: 50,
    });

    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });

    // New buyer's line keeps S identity; unchanged mug line stays untouched.
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          listing_id: teeId,
          variant_id: 'variant_1',
          variant_identity: smallIdentity,
          variant_label: ['S'],
        }),
        expect.objectContaining({
          listing_id: mugId,
          variant_id: 'variant_1',
          variant_identity: mugIdentity,
          variant_label: ['Black'],
          quantity: 2,
          added_at: 110,
          updated_at: 110,
        }),
      ]),
    );

    // Legacy buyer's line was stamped with S identity & label while preserving original timestamps.
    expect(await LocalCommerceService.getCartItems(legacyBuyer)).toEqual([
      expect.objectContaining({
        id: legacyRowId,
        variant_id: 'variant_1',
        variant_identity: smallIdentity,
        variant_label: ['S'],
        added_at: 50,
        updated_at: 50,
      }),
    ]);

    // 3. Updating a flagged line without proving the new identity (or with the stale S identity) rejects atomically.
    await expect(
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 2, 250),
    ).rejects.toThrow();
    await expect(
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 2, 250, smallIdentity),
    ).rejects.toThrow();
    expect(
      (await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).find((row) => row.listing_id === teeId),
    ).toEqual(
      expect.objectContaining({
        quantity: 1,
        variant_identity: smallIdentity,
        variant_label: ['S'],
      }),
    );

    // 4. Stale cart.add race (new buyer sends S identity after rev 2 committed M in variant_1) rejects without writing.
    const racingBuyer = 'f'.repeat(52);
    await expect(
      LocalCommerceService.upsertCartItem(racingBuyer, teeId, 'variant_1', 1, 260, smallIdentity),
    ).rejects.toThrow();
    expect(await LocalCommerceService.getCartItems(racingBuyer)).toEqual([]);

    // 5. Explicit re-add on rev 2 with M's identity replaces the stale identity with M's new identity.
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 1, 300, mediumIdentity);
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          listing_id: teeId,
          variant_id: 'variant_1',
          variant_identity: mediumIdentity,
          variant_label: ['M'],
          added_at: 100,
          updated_at: 300,
        }),
      ]),
    );

    // 6. Seller catalog bulk refresh also stamps legacy cart lines before replacing cached listings.
    const rev3 = createCommerceListingFixture({
      listingId: 'tee_01',
      revision: 3,
      variants: [{ id: 'variant_1', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const catalogBuyer = 'e'.repeat(52);
    const catalogLegacyId = `${catalogBuyer}|${teeId}|variant_1`;
    await CommerceCartItemModel.upsert({
      id: catalogLegacyId,
      owner_id: catalogBuyer,
      listing_id: teeId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 75,
      updated_at: 75,
    });
    await LocalCommerceService.commitSellerCatalogRefresh(
      [createCommerceCatalogEntryFixture({ listing_id: rev3.listingId, revision: 3 })],
      [rev3],
    );
    expect(await LocalCommerceService.getCartItems(catalogBuyer)).toEqual([
      expect.objectContaining({
        id: catalogLegacyId,
        variant_id: 'variant_1',
        variant_identity: mediumIdentity,
        variant_label: ['M'],
        added_at: 75,
        updated_at: 75,
      }),
    ]);
  });

  it('stamps unstamped legacy cart rows before deleting a cached listing via deleteListing or settleListingRegistration', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'deleted_tee',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const smallIdentity = variantIdentityKey(rev1.variants[0]);

    // 1. deleteListing stamps legacy rows before removing the listing row.
    await LocalCommerceService.upsertListing(rev1, 'synced');
    const deleteBuyer = 'g'.repeat(52);
    const deleteRowId = `${deleteBuyer}|${listingId}|variant_1`;
    await CommerceCartItemModel.upsert({
      id: deleteRowId,
      owner_id: deleteBuyer,
      listing_id: listingId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 40,
      updated_at: 40,
    });
    await LocalCommerceService.deleteListing(listingId);
    expect(await LocalCommerceService.getListing(listingId)).toBeNull();
    expect(await LocalCommerceService.getCartItems(deleteBuyer)).toEqual([
      expect.objectContaining({
        id: deleteRowId,
        variant_identity: smallIdentity,
        variant_label: ['S'],
        added_at: 40,
        updated_at: 40,
      }),
    ]);

    // 2. settleListingRegistration({ recordDeleted: true }) also stamps legacy rows before deletion.
    await LocalCommerceService.upsertListing(rev1, 'synced');
    const generation = await LocalCommerceService.getListingRowGeneration(listingId);
    const settleBuyer = 'h'.repeat(52);
    const settleRowId = `${settleBuyer}|${listingId}|variant_1`;
    await CommerceCartItemModel.upsert({
      id: settleRowId,
      owner_id: settleBuyer,
      listing_id: listingId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 45,
      updated_at: 45,
    });
    expect(await LocalCommerceService.settleListingRegistration(listingId, generation, { recordDeleted: true })).toBe(
      true,
    );
    expect(await LocalCommerceService.getListing(listingId)).toBeNull();
    expect(await LocalCommerceService.getCartItems(settleBuyer)).toEqual([
      expect.objectContaining({
        id: settleRowId,
        variant_identity: smallIdentity,
        variant_label: ['S'],
        added_at: 45,
        updated_at: 45,
      }),
    ]);
  });

  it('stamps missing, disabled, and orphaned legacy cart rows with UNIDENTIFIED_VARIANT_IDENTITY so reused IDs stay blocked across refreshes', async () => {
    const rev1OnlySM = createCommerceListingFixture({
      listingId: 'legacy_missing_tee',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_4', sku: 'TEE-XS', options: { size: 'XS' }, quantity: 2, mediaIds: [], enabled: false },
      ],
    });
    const rev2BringsXL = createCommerceListingFixture({
      listingId: 'legacy_missing_tee',
      revision: 2,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_3', sku: 'TEE-XL', options: { size: 'XL' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_4', sku: 'TEE-XXL', options: { size: 'XXL' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev3Restock = createCommerceListingFixture({
      listingId: 'legacy_missing_tee',
      revision: 3,
      variants: rev2BringsXL.variants.map((variant) => ({ ...variant, quantity: 5 })),
    });
    const listingId = `${rev1OnlySM.ownerPubky}:${rev1OnlySM.listingId}`;
    const xlIdentity = variantIdentityKey(rev2BringsXL.variants[2]);

    // 1. Seed cached rev 1 (S, M, disabled XS) and unstamped legacy cart rows for missing variant_3 and disabled variant_4.
    await LocalCommerceService.upsertListing(rev1OnlySM, 'synced');
    const missingRowId = `${COMMERCE_FIXTURE_BUYER}|${listingId}|variant_3`;
    const disabledRowId = `${COMMERCE_FIXTURE_BUYER}|${listingId}|variant_4`;
    await CommerceCartItemModel.upsert({
      id: missingRowId,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: listingId,
      variant_id: 'variant_3',
      quantity: 1,
      added_at: 50,
      updated_at: 50,
    });
    await CommerceCartItemModel.upsert({
      id: disabledRowId,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: listingId,
      variant_id: 'variant_4',
      quantity: 1,
      added_at: 60,
      updated_at: 60,
    });

    // Automatic refresh brings back variant_3 as XL and re-enables variant_4 as XXL.
    await LocalCommerceService.upsertListing(rev2BringsXL, 'synced', { preservePending: true });
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: missingRowId,
          variant_identity: UNIDENTIFIED_VARIANT_IDENTITY,
          added_at: 50,
          updated_at: 50,
        }),
        expect.objectContaining({
          id: disabledRowId,
          variant_identity: UNIDENTIFIED_VARIANT_IDENTITY,
          variant_label: ['XS'],
          added_at: 60,
          updated_at: 60,
        }),
      ]),
    );

    // Subsequent refresh keeps UNIDENTIFIED_VARIANT_IDENTITY intact.
    await LocalCommerceService.upsertListing(rev3Restock, 'synced', { preservePending: true });
    expect(
      (await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).find((row) => row.id === missingRowId)
        ?.variant_identity,
    ).toBe(UNIDENTIFIED_VARIANT_IDENTITY);

    // Unverified upsertCartItem cannot clear the sentinel; only explicit XL reselection clears it.
    await expect(
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_3', 2, 200),
    ).rejects.toThrow();
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_3', 1, 300, xlIdentity);
    expect(
      (await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).find((row) => row.id === missingRowId),
    ).toEqual(
      expect.objectContaining({
        id: missingRowId,
        variant_identity: xlIdentity,
        variant_label: ['XL'],
        added_at: 50,
        updated_at: 300,
      }),
    );

    // 2. Orphaned legacy row with no prior cached listing in Dexie is also stamped UNIDENTIFIED_VARIANT_IDENTITY on arrival.
    const orphanListing = createCommerceListingFixture({
      listingId: 'orphan_tee',
      revision: 2,
      variants: [{ id: 'variant_3', sku: 'TEE-XL', options: { size: 'XL' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const orphanListingId = `${orphanListing.ownerPubky}:${orphanListing.listingId}`;
    const orphanBuyer = 'i'.repeat(52);
    const orphanRowId = `${orphanBuyer}|${orphanListingId}|variant_3`;
    await CommerceCartItemModel.upsert({
      id: orphanRowId,
      owner_id: orphanBuyer,
      listing_id: orphanListingId,
      variant_id: 'variant_3',
      quantity: 1,
      added_at: 80,
      updated_at: 80,
    });
    await LocalCommerceService.upsertListing(orphanListing, 'synced');
    expect(await LocalCommerceService.getCartItems(orphanBuyer)).toEqual([
      expect.objectContaining({
        id: orphanRowId,
        variant_identity: UNIDENTIFIED_VARIANT_IDENTITY,
        added_at: 80,
        updated_at: 80,
      }),
    ]);
  });

  it('omits serialized SKU and option values from both upsertCartItem mismatch validation error contexts', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'privacy_tee',
      revision: 1,
      variants: [
        {
          id: 'variant_1',
          sku: 'SECRET-SKU-S',
          options: { fit: 'TailoredSmall' },
          quantity: 2,
          mediaIds: [],
          enabled: true,
        },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'privacy_tee',
      revision: 2,
      variants: [
        {
          id: 'variant_1',
          sku: 'SECRET-SKU-M',
          options: { fit: 'TailoredMedium' },
          quantity: 2,
          mediaIds: [],
          enabled: true,
        },
      ],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const smallIdentity = variantIdentityKey(rev1.variants[0]);

    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 1, 100, smallIdentity);
    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });

    const captureError = async (call: () => Promise<void>) => {
      try {
        await call();
      } catch (error) {
        return error;
      }
      throw new Error('Expected upsertCartItem to reject');
    };

    const mismatchError = await captureError(() =>
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 2, 200, smallIdentity),
    );
    const reselectError = await captureError(() =>
      LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 2, 200),
    );

    for (const [error, expectedReason] of [
      [mismatchError, 'variant_identity_mismatch'],
      [reselectError, 'variant_reselection_required'],
    ] as const) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) continue;
      expect(error.context).toEqual({ reason: expectedReason, identityChanged: true });
      const rawJson = JSON.stringify(error.context);
      const sanitizedJson = JSON.stringify(sanitizeForSentry(error.context));
      for (const serialized of [rawJson, sanitizedJson]) {
        expect(serialized).not.toContain('SECRET-SKU-S');
        expect(serialized).not.toContain('SECRET-SKU-M');
        expect(serialized).not.toContain('TailoredSmall');
        expect(serialized).not.toContain('TailoredMedium');
        expect(serialized).not.toContain('privacy_tee');
      }
    }
  });

  const watchListingId = `${COMMERCE_FIXTURE_SELLER}:boots_01`;

  function watchSnapshotFixture(
    overrides: Partial<CommerceWatchSnapshotModelSchema> = {},
  ): CommerceWatchSnapshotModelSchema {
    return {
      id: `${COMMERCE_FIXTURE_BUYER}|${watchListingId}`,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: watchListingId,
      title: 'Vintage boots',
      index_revision: 3,
      index_state: 'active',
      price_minor: 12_000,
      price_currency: 'USD',
      price_exponent: 2,
      auction_ends_at: null,
      server_revision: null,
      projection_state: null,
      bid_count: null,
      bid_amount_minor: null,
      leader_pubky: null,
      ending_soon_alerted_ends_at: null,
      checked_at: 100,
      ...overrides,
    };
  }

  function watchAlertFixture(overrides: Partial<CommerceWatchAlertModelSchema> = {}): CommerceWatchAlertModelSchema {
    const kind = overrides.kind ?? 'price_change';
    const dedupe = overrides.observed_revision ?? 4;
    return {
      id: `${COMMERCE_FIXTURE_BUYER}|${watchListingId}|${kind}|${dedupe}`,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: watchListingId,
      seller_id: COMMERCE_FIXTURE_SELLER,
      kind,
      title: 'Vintage boots',
      source: 'index',
      observed_revision: 4,
      ends_at: null,
      previous_amount_minor: 12_000,
      current_amount_minor: 9_000,
      currency: 'USD',
      exponent: 2,
      bid_count: null,
      previous_state: null,
      next_state: null,
      created_at: 200,
      seen_at: null,
      ...overrides,
    };
  }

  it('persists a detection pass atomically and never resets seen state on re-detection', async () => {
    const snapshot = watchSnapshotFixture();
    const alert = watchAlertFixture();

    await LocalCommerceService.saveWatchDetection(COMMERCE_FIXTURE_BUYER, [snapshot], [alert]);
    await LocalCommerceService.markWatchAlertsSeen(COMMERCE_FIXTURE_BUYER, 999);

    // A re-detection producing the same deterministic alert id must not
    // overwrite the row (that would resurrect it as unseen).
    await LocalCommerceService.saveWatchDetection(
      COMMERCE_FIXTURE_BUYER,
      [watchSnapshotFixture({ checked_at: 300 })],
      [watchAlertFixture()],
    );

    const alerts = await LocalCommerceService.getWatchAlerts(COMMERCE_FIXTURE_BUYER);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].seen_at).toBe(999);
    expect(await LocalCommerceService.getWatchSnapshots(COMMERCE_FIXTURE_BUYER)).toEqual([
      expect.objectContaining({ checked_at: 300 }),
    ]);
  });

  it('prunes the oldest watch alerts beyond the per-owner cap', async () => {
    const { COMMERCE_WATCH_ALERTS_MAX_PER_OWNER } = await import('./commerce');
    const alerts = Array.from({ length: COMMERCE_WATCH_ALERTS_MAX_PER_OWNER + 5 }, (_, index) =>
      watchAlertFixture({
        id: `${COMMERCE_FIXTURE_BUYER}|${watchListingId}|price_change|${index}`,
        observed_revision: index,
        created_at: index,
      }),
    );

    await LocalCommerceService.saveWatchDetection(COMMERCE_FIXTURE_BUYER, [], alerts);

    const stored = await LocalCommerceService.getWatchAlerts(COMMERCE_FIXTURE_BUYER);
    expect(stored).toHaveLength(COMMERCE_WATCH_ALERTS_MAX_PER_OWNER);
    // Newest-first read; the oldest five were pruned.
    expect(stored[stored.length - 1].created_at).toBe(5);
  });

  it('advances a saved search watermark only on acknowledgement', async () => {
    await LocalCommerceService.createSavedSearch({
      id: 'search-1',
      owner_id: COMMERCE_FIXTURE_BUYER,
      name: 'Boots under $150',
      params: {
        query: 'boots',
        categoryId: null,
        saleFormat: 'all',
        conditions: [],
        minimumPriceMinor: null,
        maximumPriceMinor: 15_000,
        sort: 'newest',
      },
      watermark_updated_at: 1_000,
      latest_match_updated_at: 1_000,
      new_count: 0,
      last_checked_at: null,
      created_at: 100,
    });

    await LocalCommerceService.recordSavedSearchCheck('search-1', {
      newCount: 3,
      latestMatchUpdatedAt: 5_000,
      checkedAt: 6_000,
    });
    let [search] = await LocalCommerceService.getSavedSearches(COMMERCE_FIXTURE_BUYER);
    expect(search).toMatchObject({ new_count: 3, latest_match_updated_at: 5_000, watermark_updated_at: 1_000 });

    await LocalCommerceService.acknowledgeSavedSearch('search-1');
    [search] = await LocalCommerceService.getSavedSearches(COMMERCE_FIXTURE_BUYER);
    expect(search).toMatchObject({ new_count: 0, watermark_updated_at: 5_000 });

    await LocalCommerceService.deleteSavedSearch('search-1');
    expect(await LocalCommerceService.getSavedSearches(COMMERCE_FIXTURE_BUYER)).toEqual([]);
  });

  it('replays a search saved with the removed Recommended sort as Newest', async () => {
    await CommerceSavedSearchModel.table.put({
      id: 'legacy-search',
      owner_id: COMMERCE_FIXTURE_BUYER,
      name: 'Old search',
      params: {
        query: 'boots',
        categoryId: null,
        saleFormat: 'all',
        conditions: [],
        minimumPriceMinor: null,
        maximumPriceMinor: null,
        sort: 'recommended',
      } as never,
      watermark_updated_at: 1_000,
      latest_match_updated_at: 1_000,
      new_count: 0,
      last_checked_at: null,
      created_at: 100,
    });

    const [search] = await LocalCommerceService.getSavedSearches(COMMERCE_FIXTURE_BUYER);
    expect(search?.params.sort).toBe('newest');
  });

  describe('delivery address book', () => {
    const addressInput = (label: string) => ({
      label,
      name: 'Satoshi Buyer',
      line1: '1 Main Street',
      line2: '',
      city: 'Lisbon',
      region: 'Lisboa',
      postalCode: '1000-001',
      countryCode: 'PT',
    });

    it('creates, updates, and deletes account-scoped addresses', async () => {
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1', addressInput('Home'), 100);

      let addresses = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      expect(addresses).toEqual([
        expect.objectContaining({
          id: `${COMMERCE_FIXTURE_BUYER}:addr1`,
          owner_id: COMMERCE_FIXTURE_BUYER,
          label: 'Home',
          postal_code: '1000-001',
          country_code: 'PT',
          created_at: 100,
          updated_at: 100,
          last_used_at: null,
        }),
      ]);

      await LocalCommerceService.upsertDeliveryAddress(
        COMMERCE_FIXTURE_BUYER,
        'addr1',
        { ...addressInput('Home office'), line1: '2 Other Street' },
        200,
      );
      addresses = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      expect(addresses).toEqual([
        expect.objectContaining({ label: 'Home office', line1: '2 Other Street', created_at: 100, updated_at: 200 }),
      ]);

      await LocalCommerceService.deleteDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1');
      expect(await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    });

    it('makes the first saved address the default and keeps defaults exclusive', async () => {
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1', addressInput('Home'), 100);
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr2', addressInput('Work'), 200);

      let addresses = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      expect(addresses.map(({ label, is_default }) => ({ label, is_default }))).toEqual([
        { label: 'Home', is_default: true },
        { label: 'Work', is_default: false },
      ]);

      await LocalCommerceService.setDefaultDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr2', 300);
      addresses = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      expect(addresses.map(({ label, is_default }) => ({ label, is_default }))).toEqual([
        { label: 'Work', is_default: true },
        { label: 'Home', is_default: false },
      ]);

      await expect(
        LocalCommerceService.setDefaultDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'missing', 400),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });

    it('orders the picker default-first, then by most recent use', async () => {
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1', addressInput('Home'), 100);
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr2', addressInput('Work'), 200);
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr3', addressInput('Parents'), 300);

      await LocalCommerceService.markDeliveryAddressUsed(COMMERCE_FIXTURE_BUYER, 'addr2', 400);

      const addresses = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      // addr1 is the default; among the rest, addr2 was used most recently.
      expect(addresses.map(({ label }) => label)).toEqual(['Home', 'Work', 'Parents']);
      expect(addresses[1].last_used_at).toBe(400);

      // Marking an unknown address used is a silent no-op (the order already
      // succeeded; there is nothing to update).
      await LocalCommerceService.markDeliveryAddressUsed(COMMERCE_FIXTURE_BUYER, 'missing', 500);
    });

    it('keeps address books account-scoped', async () => {
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1', addressInput('Home'), 100);
      expect(await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_SELLER)).toEqual([]);
    });

    it('keeps each identity’s address book through a device identity-switch wipe', async () => {
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_BUYER, 'addr1', addressInput('Home'), 100);
      await LocalCommerceService.upsertDeliveryAddress(COMMERCE_FIXTURE_SELLER, 'addr2', addressInput('Studio'), 200);

      await clearDatabase();

      const buyer = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_BUYER);
      const seller = await LocalCommerceService.getDeliveryAddresses(COMMERCE_FIXTURE_SELLER);
      expect(buyer).toHaveLength(1);
      expect(buyer[0]).toMatchObject({ owner_id: COMMERCE_FIXTURE_BUYER, label: 'Home' });
      expect(seller).toHaveLength(1);
      expect(seller[0]).toMatchObject({ owner_id: COMMERCE_FIXTURE_SELLER, label: 'Studio' });
    });
  });

  describe('shipping presets', () => {
    const presetInput = (label: string, priceMinor = 1_200) => ({
      label,
      priceMinor,
      currency: 'USD' as const,
      estimatedMinDays: 2,
      estimatedMaxDays: 6,
    });

    it('creates, updates, lists, and deletes account-scoped presets', async () => {
      await LocalCommerceService.upsertShippingPreset(COMMERCE_FIXTURE_SELLER, 'p1', presetInput('Standard'), 100);
      await LocalCommerceService.upsertShippingPreset(
        COMMERCE_FIXTURE_SELLER,
        'p2',
        presetInput('Express', 2_500),
        200,
      );

      let presets = await LocalCommerceService.getShippingPresets(COMMERCE_FIXTURE_SELLER);
      expect(presets.map(({ label }) => label)).toEqual(['Express', 'Standard']);
      expect(presets[0]).toMatchObject({
        id: `${COMMERCE_FIXTURE_SELLER}:p2`,
        price_minor: 2_500,
        estimated_min_days: 2,
        estimated_max_days: 6,
      });

      await LocalCommerceService.upsertShippingPreset(
        COMMERCE_FIXTURE_SELLER,
        'p1',
        presetInput('Standard tracked', 1_500),
        300,
      );
      presets = await LocalCommerceService.getShippingPresets(COMMERCE_FIXTURE_SELLER);
      expect(presets.map(({ label }) => label)).toEqual(['Standard tracked', 'Express']);
      expect(presets[0]).toMatchObject({ created_at: 100, updated_at: 300 });

      await LocalCommerceService.deleteShippingPreset(COMMERCE_FIXTURE_SELLER, 'p1');
      await LocalCommerceService.deleteShippingPreset(COMMERCE_FIXTURE_SELLER, 'p2');
      expect(await LocalCommerceService.getShippingPresets(COMMERCE_FIXTURE_SELLER)).toEqual([]);
    });

    it('stores a preset in its own currency and leaves an existing US dollar preset untouched', async () => {
      await CommerceShippingPresetModel.table.put({
        id: `${COMMERCE_FIXTURE_SELLER}:legacy`,
        owner_id: COMMERCE_FIXTURE_SELLER,
        label: 'Saved before currencies',
        price_minor: 1_200,
        currency: 'USD',
        estimated_min_days: 2,
        estimated_max_days: 6,
        created_at: 10,
        updated_at: 10,
      });
      await LocalCommerceService.upsertShippingPreset(
        COMMERCE_FIXTURE_SELLER,
        'chf',
        { ...presetInput('Swiss post', 990), currency: 'CHF' },
        200,
      );

      const presets = await LocalCommerceService.getShippingPresets(COMMERCE_FIXTURE_SELLER);

      expect(presets.map(({ label, currency, price_minor }) => ({ label, currency, price_minor }))).toEqual([
        { label: 'Swiss post', currency: 'CHF', price_minor: 990 },
        { label: 'Saved before currencies', currency: 'USD', price_minor: 1_200 },
      ]);
    });

    it('keeps presets account-scoped', async () => {
      await LocalCommerceService.upsertShippingPreset(COMMERCE_FIXTURE_SELLER, 'p1', presetInput('Standard'), 100);
      expect(await LocalCommerceService.getShippingPresets(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    });
  });

  describe('activity read checkpoint', () => {
    it('defaults to zero for an account this device never opened an activity surface for', async () => {
      expect(await LocalCommerceService.getActivityReadCheckpoint(COMMERCE_FIXTURE_BUYER)).toBe(0);
    });

    it('advances on visit and never moves backward', async () => {
      await LocalCommerceService.markActivityRead(COMMERCE_FIXTURE_BUYER, 1_000);
      expect(await LocalCommerceService.getActivityReadCheckpoint(COMMERCE_FIXTURE_BUYER)).toBe(1_000);

      await LocalCommerceService.markActivityRead(COMMERCE_FIXTURE_BUYER, 2_000);
      expect(await LocalCommerceService.getActivityReadCheckpoint(COMMERCE_FIXTURE_BUYER)).toBe(2_000);

      // A stale clock (or an out-of-order call) must not resurrect "new" rows.
      await LocalCommerceService.markActivityRead(COMMERCE_FIXTURE_BUYER, 500);
      expect(await LocalCommerceService.getActivityReadCheckpoint(COMMERCE_FIXTURE_BUYER)).toBe(2_000);
    });

    it('keeps checkpoints account-scoped', async () => {
      await LocalCommerceService.markActivityRead(COMMERCE_FIXTURE_BUYER, 1_000);
      expect(await LocalCommerceService.getActivityReadCheckpoint(COMMERCE_FIXTURE_SELLER)).toBe(0);
    });
  });
});
