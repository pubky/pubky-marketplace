import { CommerceAttestorApplication, type CommerceAttestorOrderRef } from '@/application/commerce/attestor';
import {
  CommerceApplication,
  type CommerceCatalogPageResult,
  type CommerceCatalogStreamFilters,
  type CommerceCheckoutFulfillmentInput,
  type CommerceListingRefreshOptions,
  type CommerceReviewsPage,
  type CommerceWatchlistSyncStatus,
} from '@/application/commerce/commerce';
import {
  type CheckoutDeliveryKeysResolution,
  CommerceDeliveryKeysApplication,
  type OrderDeliveryAddressResult,
} from '@/application/commerce/delivery-keys';
import { CommerceInventoryApplication, type InventoryBoardRow } from '@/application/commerce/inventory';
import { CommerceInventoryAutomationsApplication } from '@/application/commerce/inventory-automations';
import {
  CommerceInventoryImportApplication,
  type InventoryImportListingProgress,
} from '@/application/commerce/inventory-import';
import { CommercePrivKeyringApplication } from '@/application/commerce/priv-keyring';
import { CommerceShippingApplication } from '@/application/commerce/shipping';
import { CommerceShippingProfilesApplication } from '@/application/commerce/shipping-profiles';
import { ProfileApplication } from '@/application/profile/profile';
import { TagKind } from '@/application/tag/tag.types';
import { UserApplication } from '@/application/user/user';
import {
  COMMERCE_SAVED_SEARCH_NAME_MAX_CHARS,
  getCommerceAdapterMode,
  isDurableCommerceMode,
  isTransactionalCommerceMode,
} from '@/config/commerce';
import { IMAGE_MAX_UPLOAD_SIZE } from '@/config/images';
import { getStoreState } from '@/config/store-mode';
import { readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope, captureAuthWriteGuard } from '@/controllers/auth/auth-scope';
import { captureTagViewer } from '@/controllers/commerce/tag-viewer';
import { StoreSellerGate } from '@/controllers/store-seller-gate/store-seller-gate';
import type { SellerDeliveryKey } from '@/libs/commerce/delivery-envelope';
import {
  type MarketplaceDigitalDeliveryCapability,
  marketplaceDigitalDeliveryChannelSchema,
  type MarketplaceDigitalDeliveryInput,
} from '@/libs/commerce/digital';
import { parseListingAggregateId } from '@/libs/commerce/listing-aggregate';
import type { CommerceDigitalLock, CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { resolveSellerPaymentBadges, type SellerPaymentBadge } from '@/libs/commerce/payment-badges';
import { PAYMENT_METHOD_DISCOVERY_SELLER_CAP, type PaymentMethodFilter } from '@/libs/commerce/payment-method-filter';
import type { BindDeliveryAddress, PaymentMethodKind } from '@/libs/commerce/payment-methods';
import { resolveCheckoutFulfillment } from '@/libs/commerce/pickup';
import type { CommerceDeliveryAddressValue } from '@/libs/commerce/postal-address';
import { SELLER_AUTO_CONFIRM_PASS_TIMEOUT_MS } from '@/libs/commerce/seller-auto-confirm';
import type { ShipFromAddress, ShippingParcel, ShippoRate } from '@/libs/commerce/shipping';
import {
  buildMarketplaceListingAggregateId,
  buildMarketplaceOrderAggregateId,
  compositeListingIdFromAggregateId,
} from '@/libs/commerce/transaction-commands';
import { commercePositiveMoneySchema } from '@/libs/commerce/transaction-contracts';
import { isAppError } from '@/libs/error/error';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { getRetryAfter } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import { getMarketplaceGrantSessionEnabled, getRegionPolicy } from '@/libs/runtime-config/runtime-config';
import type { CommerceIndexedReview, CommerceListingProjectionModelSchema } from '@/models/commerce/commerce.schema';
import type { Pubky } from '@/models/models.types';
import { CommerceRecordNormalizer } from '@/pipes/commerce/commerce.normalizer';
import {
  isSellerInStore,
  scopeListingRowsToStore,
  scopeNotificationsToStore,
  scopeSellerRowsToStore,
  sellerOfListingCompositeId,
} from '@/pipes/commerce/store-scope';
import {
  isSaleSubject,
  type StoreNotificationRoles,
  storeNotificationSubjects,
  subjectOfAggregate,
  withoutSalesNotificationsOutsideStoreSeller,
  withoutSalesOutsideStoreSeller,
} from '@/pipes/commerce/store-seller-side';
import { MarketplaceNotificationNormalizer } from '@/pipes/marketplaceNotification/marketplaceNotification.normalizer';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';
import { isRecognizedMarketplaceNotification } from '@/services/marketplace/marketplace-projections';
import type { MarketplaceSessionEndedEvent, MarketplaceSessionInfo } from '@/services/marketplace/marketplace-session';
import { readPersistedAuthIdentity, readPersistedGrantSessionRecordId } from '@/stores/auth/auth.persisted';
import { useAuthStore } from '@/stores/auth/auth.store';
import { buyerCountryFor, useBuyerCountryStore } from '@/stores/buyer-country/buyer-country.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import type { CommerceConditionFilter, CommerceSaleFormatFilter, CommerceSort } from '@/stores/commerce/commerce.types';
import { useNotificationStore } from '@/stores/notification/notification.store';
import { SELLER_PAYMENT_CONFIRM_PERSIST_KEY } from '@/stores/persistedKeys';
import { useSellerPaymentConfirmStore } from '@/stores/seller-payment-confirm/seller-payment-confirm.store';

/** Rates for an order, or why this device could not open the address to quote against. */
export type ShippingRatesResult =
  | { kind: 'rates'; rates: ShippoRate[] }
  | Exclude<OrderDeliveryAddressResult, { kind: 'address' }>;

/** The catalog filter state a refresh maps onto the Nexus stream. */
export interface CommerceCatalogUiFilters {
  saleFormat: CommerceSaleFormatFilter;
  conditions: CommerceConditionFilter[];
  sort: CommerceSort;
  countryCode?: string | null;
}

const GRANT_SESSION_TRANSIENT_COOLDOWN_MS = 15_000;
const GRANT_SESSION_MAX_TRANSIENT_COOLDOWN_MS = 60_000;
const MAX_GRANT_SESSION_AUTO_RETRIES = 3;
const MAX_TIMEOUT_MS = 2_147_483_647;

type GrantSessionFailure = { permanent: boolean; retryAfterMs: number; attempts: number };

type GrantSessionMintOutcome =
  | { ok: true; session: MarketplaceSessionInfo | null; source: 'none' | 'restored' | 'minted' }
  | { ok: false; error: unknown };

function isTransientGrantSessionFailure(error: unknown): boolean {
  if (isAppError(error)) {
    if (error.context?.ambiguousCommit === true) return false;
    const statusCode = error.context?.statusCode;
    if (typeof statusCode === 'number') {
      return statusCode >= 500 || statusCode === 408 || statusCode === 429;
    }
    return (
      error.category === ErrorCategory.Network ||
      error.category === ErrorCategory.Server ||
      error.category === ErrorCategory.Timeout
    );
  }
  return (
    error instanceof TypeError ||
    ((error instanceof Error || error instanceof DOMException) && error.name === 'AbortError')
  );
}

export class CommerceController {
  private constructor() {}

  /** Sellers whose default storefront check ran (or runs) in this session. */
  private static defaultShopSession = new Map<string, Promise<void>>();

  private static sessionEndedUnbind: (() => void) | null = null;
  private static grantSessionMint: {
    session: object;
    isCurrent: () => boolean;
    promise: Promise<GrantSessionMintOutcome>;
  } | null = null;
  private static grantSessionFailures = new WeakMap<object, GrantSessionFailure>();
  /** The grant-minted session this tab installed, to recognise its rejection. */
  private static grantSessionInstalled: { authSession: object; issuedAt: string } | null = null;
  private static sessionAdoptedUnbind: (() => void) | null = null;
  private static inventorySessionEndedUnbind: (() => void) | null = null;
  /** What the detail page's projection poll last cached per listing, to spot a sale it did not cause. */
  private static cachedListingAvailability = new Map<string, string>();
  /** The viewer check for the latest community tag request on each listing or shop. */
  private static tagReads = new Map<string, () => boolean>();
  /** The order states already seen this session; a new or moved order can change a listing's availability. */
  private static observedOrderStates = new Map<string, string>();

  /**
   * Subscribe once at app coordinator start. Every `clearSession` then nulls
   * the store — including gateway paths that never return through command
   * wrappers. Idempotent. Inventory uses a second bearer; identity 401 must
   * not wipe it.
   */
  static bindMarketplaceSessionStore(): void {
    if (!this.sessionEndedUnbind) {
      this.sessionEndedUnbind = CommerceApplication.onMarketplaceSessionEnded((event) => {
        this.onMarketplaceSessionEnded(event);
      });
    }
    if (!this.sessionAdoptedUnbind) {
      this.sessionAdoptedUnbind = CommerceApplication.onMarketplaceSessionAdopted((session) => {
        const auth = useAuthStore.getState();
        if (auth.currentUserPubky !== session.pubky || auth.isLoggingOut) return;
        this.writeMarketplaceSessionStore(session);
      });
    }
    if (!this.inventorySessionEndedUnbind) {
      this.inventorySessionEndedUnbind = CommerceApplication.onInventorySessionEnded((event) => {
        this.onInventorySessionEnded(event);
      });
    }
  }

  static unbindMarketplaceSessionStore(): void {
    this.sessionEndedUnbind?.();
    this.sessionEndedUnbind = null;
    this.sessionAdoptedUnbind?.();
    this.sessionAdoptedUnbind = null;
    this.inventorySessionEndedUnbind?.();
    this.inventorySessionEndedUnbind = null;
  }

  static async getShop(ownerPubky: unknown) {
    return await CommerceApplication.getShop(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async fetchShippingProfile(ownerPubky: unknown, profileId: unknown) {
    return await CommerceShippingProfilesApplication.fetch(
      CommerceRecordNormalizer.pubky(ownerPubky),
      CommerceRecordNormalizer.entityId(profileId),
    );
  }

  static async listShippingProfiles(ownerPubky: unknown) {
    return await CommerceShippingProfilesApplication.list(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async countListingsUsingShippingProfile(ownerPubky: unknown, profileId: unknown) {
    return await CommerceShippingProfilesApplication.countListingsUsing(
      CommerceRecordNormalizer.pubky(ownerPubky),
      CommerceRecordNormalizer.entityId(profileId),
    );
  }

  static async putShippingProfile(record: unknown, expectedSha256: string | null) {
    this.assertSellsHere();
    return await CommerceShippingProfilesApplication.put(
      CommerceRecordNormalizer.shippingProfile(record),
      expectedSha256,
      captureAuthWriteGuard(),
    );
  }

  static async deleteShippingProfile(ownerPubky: unknown, profileId: unknown) {
    this.assertSellsHere();
    await CommerceShippingProfilesApplication.delete(
      CommerceRecordNormalizer.pubky(ownerPubky),
      CommerceRecordNormalizer.entityId(profileId),
      captureAuthWriteGuard(),
    );
  }

  static async getAllShops() {
    return await CommerceApplication.getAllShops();
  }

  static async refreshShop(ownerPubky: unknown) {
    return await CommerceApplication.refreshShop(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async refreshShopOrGetCached(ownerPubky: unknown) {
    return await CommerceApplication.refreshShopOrGetCached(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async getOrFetchShop(ownerPubky: unknown) {
    return await CommerceApplication.getOrFetchShop(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async subscribeShopEvents(ownerPubky: unknown, cursor: string | null = null) {
    return await CommerceApplication.subscribeShopEvents(CommerceRecordNormalizer.pubky(ownerPubky), cursor);
  }

  static async latestShopEventCursor(ownerPubky: unknown) {
    return await CommerceApplication.latestShopEventCursor(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async getListing(ownerPubky: unknown, listingId: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.getListing(`${owner}:${id}`);
  }

  static async getManyListings(listingCompositeIds: unknown[]) {
    const ids = listingCompositeIds.map((listingCompositeId) =>
      CommerceRecordNormalizer.listingCompositeId(listingCompositeId),
    );
    return await CommerceApplication.getManyListings(ids);
  }

  /**
   * Network, then local: reads the canonical record the owner's homeserver
   * publishes, updates the local cache conditionally (monotonic for synced
   * rows, and pending/generation-fenced when `options.preservePending` is set),
   * and always returns the actual homeserver record.
   */
  static async refreshListing(ownerPubky: unknown, listingId: unknown, options?: CommerceListingRefreshOptions) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return options
      ? await CommerceApplication.refreshListing(owner, id, options)
      : await CommerceApplication.refreshListing(owner, id);
  }

  static async getOrFetchListing(ownerPubky: unknown, listingId: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.getOrFetchListing(owner, id);
  }

  /** An existing order can outlive its listing; missing optional metadata is returned as null. */
  static async getOrFetchListingIfFound(ownerPubky: unknown, listingId: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.getOrFetchListingIfFound(owner, id);
  }

  static async isListingConfirmedRemoved(ownerPubky: unknown, listingId: unknown, fetchError: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.isListingConfirmedRemoved(owner, id, fetchError);
  }

  static async getListingsBySeller(sellerPubky: unknown) {
    return await CommerceApplication.getListingsBySeller(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  static async refreshListingsBySeller(sellerPubky: unknown): Promise<void> {
    await CommerceApplication.refreshListingsBySeller(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  /**
   * Caches a polled listing projection. When it differs from the one cached
   * before (a unit sold, held or released), the listing's catalog cards are
   * told to re-read, so a card never keeps offering "Buy now" for a sold item.
   */
  static async cacheMarketplaceListingProjection(projection: CommerceListingProjectionModelSchema): Promise<void> {
    await CommerceApplication.cacheMarketplaceListingProjection(projection);
    const availability = `${projection.state}|${projection.available_quantity}`;
    const previous = this.cachedListingAvailability.get(projection.id);
    this.cachedListingAvailability.set(projection.id, availability);
    if (previous !== undefined && previous !== availability) {
      useCommerceStore.getState().refreshListingCards([projection.id]);
    }
  }

  /**
   * An order the buyer or seller just read: the first time this session it is
   * seen, and each time its state moves (reserved, paid, cancelled), the
   * listings on its lines may have sold or come back, so their cards re-read.
   */
  private static noteOrderListings(orders: readonly MarketplaceOrder[]): void {
    const stale = new Set<string>();
    for (const order of orders) {
      const observed = `${order.revision}|${order.state}`;
      if (this.observedOrderStates.get(order.id) === observed) continue;
      this.observedOrderStates.set(order.id, observed);
      for (const line of order.lines) {
        const composite = compositeListingIdFromAggregateId(line.listingAggregateId);
        if (composite) stale.add(composite);
      }
    }
    if (stale.size > 0) useCommerceStore.getState().refreshListingCards([...stale]);
  }

  /**
   * Reads locally cached community tags for a listing (viewer write-through included).
   */
  static async getListingTags(sellerPubky: unknown, listingId: unknown) {
    const seller = CommerceRecordNormalizer.pubky(sellerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.getMarketplaceTags(TagKind.LISTING, `${seller}:${id}`);
  }

  /** Refreshes the listing's community tags for the current viewer. */
  static async fetchListingTags(sellerPubky: unknown, listingId: unknown, viewerId?: string) {
    const seller = CommerceRecordNormalizer.pubky(sellerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return this.refreshMarketplaceTags(TagKind.LISTING, `${seller}:${id}`, viewerId);
  }

  /** Reads locally cached community tags for a shop (viewer write-through included). */
  static async getShopTags(ownerPubky: unknown) {
    return await CommerceApplication.getMarketplaceTags(TagKind.SHOP, CommerceRecordNormalizer.pubky(ownerPubky));
  }

  /** Refreshes the shop's community tags for the current viewer. */
  static async fetchShopTags(ownerPubky: unknown, viewerId?: string) {
    return this.refreshMarketplaceTags(TagKind.SHOP, CommerceRecordNormalizer.pubky(ownerPubky), viewerId);
  }

  /** Only the latest read may update this target, including after another read finishes. */
  private static async refreshMarketplaceTags(
    kind: TagKind.LISTING | TagKind.SHOP,
    taggedId: string,
    viewerId?: string,
  ) {
    const viewerIsCurrent = captureTagViewer(viewerId);
    if (!viewerIsCurrent()) return [];
    const key = `${kind}:${taggedId}`;
    this.tagReads.set(key, viewerIsCurrent);
    try {
      return await CommerceApplication.fetchMarketplaceTags({
        kind,
        taggedId,
        viewerId,
        isCurrent: () => this.tagReads.get(key) === viewerIsCurrent && viewerIsCurrent(),
      });
    } finally {
      if (this.tagReads.get(key) === viewerIsCurrent) this.tagReads.delete(key);
    }
  }

  static async getAllListings() {
    return await CommerceApplication.getAllListings();
  }

  static async getAllCatalogEntries() {
    return await CommerceApplication.getAllCatalogEntries();
  }

  static async getCatalogEntriesBySeller(sellerPubky: unknown) {
    return await CommerceApplication.getCatalogEntriesBySeller(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  /**
   * Refreshes the catalog cache from the Nexus marketplace index.
   *
   * Maps the catalog filter state onto what Nexus can evaluate server-side:
   * sale format (when not 'all'), condition (only when exactly one is
   * selected — Nexus accepts a single condition), and the ending-soon sort
   * (served by the auction end-time stream, `sorting=ends_at`). Everything
   * else (text query, hierarchical category prefix, minor-unit price range,
   * the remaining sorts) stays client-side in `filterMarketplaceCatalog`, so
   * server-side filters only narrow what gets fetched, never what renders.
   */
  static async fetchCatalogListings(filters: CommerceCatalogUiFilters): Promise<void> {
    // Read the attestor profiles alongside the stream, not before it: cards re-render when one narrows the trust list.
    void CommerceAttestorApplication.loadKeyWindows();
    await CommerceApplication.fetchCatalogListings(this.catalogStreamFilters(filters));
  }

  /** Fetches one paginated slice of the Nexus catalog stream for incremental "Load more" browsing. */
  static async fetchCatalogListingsPage(
    filters: CommerceCatalogUiFilters,
    options: { skip?: number } = {},
  ): Promise<CommerceCatalogPageResult> {
    void CommerceAttestorApplication.loadKeyWindows();
    const skip = options.skip && options.skip > 0 ? options.skip : undefined;
    return await CommerceApplication.fetchCatalogListingsPage({
      ...this.catalogStreamFilters(filters),
      ...(skip !== undefined ? { skip } : {}),
    });
  }

  /** The catalog UI filters Nexus can apply server-side. */
  private static catalogStreamFilters(filters: CommerceCatalogUiFilters): CommerceCatalogStreamFilters {
    return {
      ...(filters.saleFormat === 'fixed_price' || filters.saleFormat === 'auction'
        ? { saleFormat: filters.saleFormat }
        : {}),
      ...(filters.conditions.length === 1 ? { condition: filters.conditions[0] } : {}),
      ...(filters.sort === 'ending_soon' ? { endingSoonest: true } : {}),
      ...(filters.countryCode ? { country: filters.countryCode } : {}),
    };
  }

  static async fetchSellerCatalogListings(sellerPubky: unknown): Promise<void> {
    await CommerceApplication.fetchSellerCatalogListings(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  /** Fetches one paginated slice of a seller's active Nexus catalog for storefront "Load more" browsing. */
  static async fetchSellerCatalogListingsPage(
    sellerPubky: unknown,
    options: { skip?: number } = {},
  ): Promise<CommerceCatalogPageResult> {
    return await CommerceApplication.fetchSellerCatalogListingsPage(
      CommerceRecordNormalizer.pubky(sellerPubky),
      options,
    );
  }

  static async initializeSandboxCatalog(): Promise<boolean> {
    return await CommerceApplication.initializeSandboxCatalog();
  }

  /**
   * Gives a grant-backed sign-in its marketplace session without a signer
   * approval: adopts a persisted bearer when one is on the device, otherwise
   * mints one from the sign-in grant. Concurrent callers share one attempt.
   * Resolves null when the flag is off, the sign-in is not grant-backed, or
   * the service refused; the caller then offers the approval flow. A failed
   * attempt, or a minted session the service later rejected, is not repeated
   * for the same sign-in unless `retryAfterFailure` or `forceFresh` (an
   * explicit retry or forced refresh).
   */
  static async ensureMarketplaceSessionFromGrant(
    options: { retryAfterFailure?: boolean; throwOnFailure?: boolean; forceFresh?: boolean } = {},
  ): Promise<MarketplaceSessionInfo | null> {
    if (!getMarketplaceGrantSessionEnabled()) return null;
    const auth = useAuthStore.getState();
    const session = auth.session;
    const grant = session?.grant;
    if (!session || !grant || auth.isLoggingOut) return null;
    const pubky = session.info.publicKey.z32();
    const current = useCommerceStore.getState().marketplaceSession;
    if (!options.forceFresh && CommerceApplication.hasActiveMarketplaceSession() && current?.pubky === pubky) {
      return current;
    }
    const applyOutcome = (outcome: GrantSessionMintOutcome): MarketplaceSessionInfo | null => {
      if (outcome.ok) return outcome.session;
      if (options.throwOnFailure) throw outcome.error;
      return null;
    };
    const inFlight = this.grantSessionMint;
    if (inFlight?.session === session) {
      const outcome = await inFlight.promise;
      // Only a restore skipped minting. A failed POST may already have issued a bearer.
      if (options.forceFresh && outcome.ok && outcome.source === 'restored') {
        if (!inFlight.isCurrent()) return null;
        return this.ensureMarketplaceSessionFromGrant(options);
      }
      return applyOutcome(outcome);
    }
    const priorFailure = this.grantSessionFailures.get(session);
    if (priorFailure && !options.retryAfterFailure && !options.forceFresh) {
      if (priorFailure.permanent || Date.now() < priorFailure.retryAfterMs) return null;
      this.grantSessionFailures.delete(session);
    }
    const priorAttempts =
      options.retryAfterFailure || options.forceFresh
        ? 0
        : priorFailure && !priorFailure.permanent
          ? priorFailure.attempts
          : 0;

    const durableAuthEpoch = readAuthEpoch();
    let isCurrent = () =>
      useAuthStore.getState().session === session &&
      !useAuthStore.getState().isLoggingOut &&
      readAuthEpoch() === durableAuthEpoch;
    useCommerceStore.getState().setIsRestoringMarketplaceSession(true);
    const attempt = (async (): Promise<GrantSessionMintOutcome> => {
      try {
        // Yield one microtask so zustand's persist middleware completes its
        // synchronous storage.setItem() after subscriber notification (`init`).
        await Promise.resolve();
        const liveAtStart = useAuthStore.getState();
        const capturedPersisted = readPersistedAuthIdentity();
        const capturedGrantRecordId = liveAtStart.grantSessionRecordId ?? readPersistedGrantSessionRecordId();
        isCurrent = () => {
          const live = useAuthStore.getState();
          if (live.session !== session || live.isLoggingOut) return false;
          if (live.sessionOwner === 'host') return true;
          if (readAuthEpoch() !== durableAuthEpoch) return false;
          const persisted = readPersistedAuthIdentity();
          if (capturedPersisted.present && !persisted.present) return false;
          if (persisted.pubky !== null && persisted.pubky !== pubky) return false;
          const persistedGrantRecordId = readPersistedGrantSessionRecordId();
          if (persistedGrantRecordId !== null && persistedGrantRecordId !== capturedGrantRecordId) return false;
          if (capturedGrantRecordId !== null && persistedGrantRecordId === null) return false;
          return true;
        };
        if (!isCurrent()) return { ok: true, session: null, source: 'none' };
        const restored = options.forceFresh ? null : this.restorePersistedMarketplaceSession(pubky);
        if (restored) return { ok: true, session: restored, source: 'restored' };
        const minted = await CommerceApplication.mintMarketplaceSessionFromGrant({ grant, pubky });
        if (!isCurrent()) {
          await CommerceApplication.revokeGrantMarketplaceSession(minted);
          return { ok: true, session: null, source: 'none' };
        }
        let installed: MarketplaceSessionInfo;
        try {
          installed = CommerceApplication.installGrantMarketplaceSession(minted, pubky);
        } catch (error) {
          await CommerceApplication.revokeGrantMarketplaceSession(minted);
          throw error;
        }
        this.grantSessionInstalled = { authSession: session, issuedAt: installed.issuedAt };
        this.writeMarketplaceSessionStore(installed);
        this.grantSessionFailures.delete(session);
        return { ok: true, session: installed, source: 'minted' };
      } catch (error) {
        if (isCurrent()) {
          const transient = isTransientGrantSessionFailure(error);
          if (transient) {
            const attempts = priorAttempts + 1;
            const retryAfter = isAppError(error) ? getRetryAfter(error) : undefined;
            const delayMs = Math.min(
              GRANT_SESSION_MAX_TRANSIENT_COOLDOWN_MS,
              GRANT_SESSION_TRANSIENT_COOLDOWN_MS * 2 ** (attempts - 1),
            );
            this.grantSessionFailures.set(session, {
              permanent: false,
              attempts,
              retryAfterMs: Date.now() + Math.max(delayMs, (retryAfter ?? 0) * 1_000),
            });
          } else {
            this.grantSessionFailures.set(session, {
              permanent: true,
              attempts: priorAttempts + 1,
              retryAfterMs: Number.POSITIVE_INFINITY,
            });
          }
        }
        // SDK errors may carry proof material in their message; log the kind only.
        if (!isAppError(error)) {
          Logger.error('Marketplace session from the sign-in grant failed', {
            errorName: error instanceof Error ? error.name : typeof error,
          });
        }
        return { ok: false, error };
      }
    })();
    this.grantSessionMint = { session, isCurrent: () => isCurrent(), promise: attempt };
    try {
      return applyOutcome(await attempt);
    } finally {
      if (this.grantSessionMint?.promise === attempt) {
        this.grantSessionMint = null;
        useCommerceStore.getState().setIsRestoringMarketplaceSession(false);
      }
    }
  }

  /**
   * Milliseconds until the current sign-in's transient grant-session cooldown
   * expires so {@link MarketplaceGrantSessionCoordinator} can schedule one
   * bounded recovery attempt, or `null` when no automatic retry should run.
   */
  public static getGrantSessionRetryDelayMs(): number | null {
    if (!getMarketplaceGrantSessionEnabled()) return null;
    const auth = useAuthStore.getState();
    const session = auth.session;
    if (!session?.grant || auth.isLoggingOut) return null;
    if (useCommerceStore.getState().marketplaceSession) return null;
    const failure = this.grantSessionFailures.get(session);
    if (!failure || failure.permanent || failure.attempts > MAX_GRANT_SESSION_AUTO_RETRIES) return null;
    // Longer server cooldowns would wrap a browser timer and retry immediately.
    const delayMs = Math.max(0, failure.retryAfterMs - Date.now());
    return delayMs <= MAX_TIMEOUT_MS ? delayMs : null;
  }

  /**
   * Loads a still-valid persisted marketplace bearer into memory and the
   * commerce store. Returns the public facts, or null when nothing valid is
   * stored for this account. Seller Studio uses this so a reload does not
   * open reconnect for a session that is already on the device.
   */
  static restorePersistedMarketplaceSession(pubky: string): MarketplaceSessionInfo | null {
    const session = CommerceApplication.restoreMarketplaceSession(pubky);
    if (!session) return null;
    this.writeMarketplaceSessionStore(session);
    return session;
  }

  static hasFullHomeserverGrant(): boolean {
    return CommerceApplication.currentHomeserverGrantIsFull();
  }

  /**
   * Drops the purchase bearer this tab holds (only its own persisted
   * record), the inventory bearer, and both store mirrors. A failed or losing
   * sign-in goes through here; sign-out uses
   * {@link clearMarketplaceSessionForSignOut}. Identity 401 uses
   * `onMarketplaceSessionEnded` and must not reach this. Checkout TTL uses
   * `clearIdentitySession` so a hold expiry cannot log the seller out of
   * Inventory Studio.
   */
  static clearMarketplaceSession(): void {
    CommerceApplication.clearMarketplaceSession();
    this.clearMarketplaceSessionStore();
    this.clearInventorySession();
  }

  static adoptNewerMarketplaceSession(pubky: string, usedSessionRef: string | null): boolean {
    const adopted = CommerceApplication.adoptNewerMarketplaceSession(pubky, usedSessionRef);
    if (!adopted) return false;
    this.writeMarketplaceSessionStore(adopted);
    return true;
  }

  static clearMarketplaceSessionIfRef(sessionRef: string): boolean {
    const cleared = CommerceApplication.clearMarketplaceSessionIfRef(sessionRef);
    if (cleared) {
      this.clearMarketplaceSessionStore();
    }
    return cleared;
  }

  /** Sign-out and account switch (`AuthController` local-state cleanup). */
  static clearMarketplaceSessionForSignOut(options?: { confirmBff?: boolean }): void | Promise<void> {
    const cleanup = CommerceApplication.clearMarketplaceSessionForSignOut(options);
    this.clearMarketplaceSessionStore();
    CommerceApplication.clearInventorySessionForSignOut();
    this.clearInventorySessionStore();
    return cleanup;
  }

  /**
   * Account switch without a sign-out (`AuthController` identity persist):
   * drops the marketplace sessions and store mirrors of any account but
   * `keepPubky`, keeping what that account already holds.
   */
  static clearMarketplaceSessionsOfOtherAccounts(keepPubky: string): void {
    CommerceApplication.clearMarketplaceSessionsOfOtherAccounts(keepPubky);
    const { marketplaceSession, inventorySession } = useCommerceStore.getState();
    if (marketplaceSession && marketplaceSession.pubky !== keepPubky) this.clearMarketplaceSessionStore();
    if (inventorySession && inventorySession.pubky !== keepPubky) this.clearInventorySessionStore();
  }

  /** Identity checkout bearer only. Leaves `pubky.marketplace.inventory-session.v1` in place. */
  static clearIdentitySession(): void {
    CommerceApplication.clearMarketplaceSession();
    this.clearMarketplaceSessionStore();
  }

  static clearInventorySession(): void {
    CommerceApplication.clearInventorySession();
    this.clearInventorySessionStore();
  }

  static async loadInventoryBoard(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryApplication.loadBoard(sellerPubky);
  }

  static async setInventoryAvailable(input: {
    sellerPubky: string;
    row: InventoryBoardRow;
    targetAvailable: number;
    idempotencyKey: string;
    variantId?: string;
  }) {
    this.assertSellsHere();
    return await CommerceInventoryApplication.setAvailable(input);
  }

  static async retryInventorySync(sellerPubky: string, listingId: string) {
    this.assertSellsHere();
    return await CommerceInventoryApplication.retrySync(sellerPubky, listingId);
  }

  static async planInventoryImport(
    sellerPubky: string,
    file: Parameters<CommerceInventoryImportApplication['planFile']>[0],
    settings?: Parameters<CommerceInventoryImportApplication['planFile']>[1],
  ) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).planFile(file, settings);
  }

  static async planInventoryStoreImport(
    sellerPubky: string,
    catalog: Parameters<CommerceInventoryImportApplication['planStoreCatalog']>[0],
    settings: Parameters<CommerceInventoryImportApplication['planStoreCatalog']>[1],
    offeredCurrencies: Parameters<CommerceInventoryImportApplication['planStoreCatalog']>[2],
  ) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).planStoreCatalog(
      catalog,
      settings,
      offeredCurrencies,
    );
  }

  static async inventoryImportImageTargets(sellerPubky: string, manifestId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).imageTargets(manifestId);
  }

  static async markInventoryImportStarted(sellerPubky: string, manifestId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).markStarted(manifestId);
  }

  static async findUnfinishedInventoryImport(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).findUnfinished();
  }

  static async discardInventoryImport(sellerPubky: string, manifestId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).discard(manifestId);
  }

  static async inventoryImportKnownMedia(sellerPubky: string, manifestId: string, urls: readonly string[]) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).knownMedia(manifestId, urls);
  }

  static async journalInventoryImportPhoto(
    sellerPubky: string,
    manifestId: string,
    rowIdentity: string,
    url: string,
    media: Parameters<CommerceInventoryImportApplication['journalPhoto']>[3],
  ) {
    this.assertSellsHere();
    const seller = CommerceRecordNormalizer.pubky(sellerPubky);
    this.assertCurrentUserOwns(seller);
    return await CommerceInventoryImportApplication.forSeller(seller).journalPhoto(manifestId, rowIdentity, url, media);
  }

  static async attachInventoryImportImages(
    sellerPubky: string,
    manifestId: string,
    outcomes: Parameters<CommerceInventoryImportApplication['attachImages']>[1],
  ) {
    this.assertSellsHere();
    const seller = CommerceRecordNormalizer.pubky(sellerPubky);
    this.assertCurrentUserOwns(seller);
    await CommerceInventoryImportApplication.forSeller(seller).attachImages(manifestId, outcomes);
  }

  static async inventoryImportDefaults(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).importDefaults();
  }

  static async publishInventoryImport(
    sellerPubky: string,
    manifestId: string,
    onProgress?: InventoryImportListingProgress,
  ) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).publish(manifestId, onProgress);
  }

  static async resumeInventoryImport(
    sellerPubky: string,
    manifestId: string,
    onProgress?: InventoryImportListingProgress,
  ) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).resume(manifestId, onProgress);
  }

  static async confirmInventoryImportConflict(sellerPubky: string, manifestId: string, listingId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).confirmConflict(manifestId, listingId);
  }

  static async discardInventoryImportConflict(sellerPubky: string, manifestId: string, listingId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).discardConflict(manifestId, listingId);
  }

  static async exportInventoryListingsCsv(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).exportListingsCsv();
  }

  static async exportInventoryOrdersJson(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).exportOrdersJson();
  }

  static async inventoryImportResultCsv(sellerPubky: string, manifestId: string) {
    this.assertSellsHere();
    return await CommerceInventoryImportApplication.forSeller(sellerPubky).resultCsv(manifestId);
  }

  static async loadInventoryAutomations(sellerPubky: string) {
    this.assertSellsHere();
    return await CommerceInventoryAutomationsApplication.load(sellerPubky);
  }

  static async revokeInventorySession(
    sellerPubky: string,
    id: string,
    kind: Parameters<typeof CommerceInventoryAutomationsApplication.revoke>[2],
  ) {
    this.assertSellsHere();
    return await CommerceInventoryAutomationsApplication.revoke(sellerPubky, id, kind);
  }

  static async addInventoryWebhook(sellerPubky: string, url: string) {
    this.assertSellsHere();
    return await CommerceInventoryAutomationsApplication.addWebhook(sellerPubky, url);
  }

  static async rotateInventoryWebhook(sellerPubky: string, id: string) {
    this.assertSellsHere();
    return await CommerceInventoryAutomationsApplication.rotateWebhook(sellerPubky, id);
  }

  static async deleteInventoryWebhook(sellerPubky: string, id: string) {
    this.assertSellsHere();
    return await CommerceInventoryAutomationsApplication.deleteWebhook(sellerPubky, id);
  }

  /** True while getActiveSession still considers the bearer inside its margin. */
  static hasActiveMarketplaceSession(): boolean {
    return CommerceApplication.hasActiveMarketplaceSession();
  }

  /** The country the buyer said they live in on this device, or null until they say (plan C2). */
  static getBuyerCountry(): string | null {
    return buyerCountryFor(useBuyerCountryStore.getState(), useAuthStore.getState().currentUserPubky);
  }

  static setBuyerCountry(countryCode: string | null): void {
    useBuyerCountryStore.getState().setCountry(countryCode, useAuthStore.getState().currentUserPubky);
  }

  /**
   * The commands that sell carry the buyer's country in clear text while a region is nuanced (the EU
   * fence and the digital hold need it). A command that already names one keeps it; otherwise the
   * country this account gave on the device is added when there is one. While regions are only
   * blocked, the service decides from the IP country and nothing is added: the field is left out,
   * never sent empty.
   */
  private static withBuyerCountry(input: unknown): unknown {
    if (!getRegionPolicy().hasNuanced) return input;
    const country = this.getBuyerCountry();
    if (!country || typeof input !== 'object' || input === null) return input;
    const command = input as { kind?: unknown; payload?: unknown };
    const sells =
      command.kind === 'checkout.create' ||
      command.kind === 'offer.create' ||
      command.kind === 'offer.checkout' ||
      command.kind === 'auction.place_bid';
    if (!sells || typeof command.payload !== 'object' || command.payload === null) return input;
    if ('buyerCountry' in command.payload) return input;
    return { ...command, payload: { ...command.payload, buyerCountry: country } };
  }

  static async executeMarketplaceCommand(rawInput: unknown) {
    const sellsHere = this.sellsHere();
    const input = this.withBuyerCountry(rawInput);
    const command = CommerceRecordNormalizer.marketplaceCommand(input);
    const buyer = this.captureBuyer();
    if (!sellsHere) {
      await this.assertNotSaleHere(buyer.follower, command.aggregateId);
      buyer.signal.throwIfAborted();
    }
    const response = await CommerceApplication.executeMarketplaceCommand(buyer.follower, command);
    if (response.ok && (command.kind === 'offer.create' || command.kind === 'auction.place_bid')) {
      this.autoFollowSellers(buyer, [parseListingAggregateId(command.aggregateId)?.sellerPubky]);
    }
    return response;
  }

  static async commitOfferCheckout(rawInput: unknown) {
    const command = CommerceRecordNormalizer.marketplaceCommand(this.withBuyerCountry(rawInput));
    const buyer = this.captureBuyer();
    const response = await CommerceApplication.commitOfferCheckout(buyer.follower, command);
    if (response.ok && command.kind === 'offer.checkout') {
      this.autoFollowSellers(buyer, [parseListingAggregateId(command.payload.listingAggregateId)?.sellerPubky]);
    }
    return response;
  }

  /**
   * The Shop follows the seller on the buyer's behalf once the buyer shows
   * intent (cart, checkout, watchlist, shop follow, offer, bid), so the two
   * accounts know each other. Runs behind the buyer's action and never
   * blocks or fails it; see `UserApplication.ensureSellerFollow` for the
   * once-only and unfollow rules. The buyer and the auth scope are the ones
   * captured when the action started (`captureBuyer`), so a sign-out or an
   * account switch during the action or the follow cancels the follow.
   */
  private static autoFollowSellers(
    { follower, signal }: { follower: string; signal: AbortSignal },
    sellers: Iterable<string | undefined>,
  ): void {
    for (const seller of new Set([...sellers].filter((value): value is string => Boolean(value)))) {
      void UserApplication.ensureSellerFollow({ follower, seller, signal }).catch((error: unknown) => {
        // AppError factories already report at their origin.
        if (!isAppError(error)) Logger.warn('Could not follow the seller for this action', { error });
      });
    }
  }

  private static captureBuyer(): { follower: string; signal: AbortSignal } {
    return { follower: this.getCurrentUserPubky(), signal: captureAuthScope() };
  }

  private static sellerOfListingCompositeId(listingCompositeId: string): string {
    return listingCompositeId.slice(0, listingCompositeId.indexOf(':'));
  }

  /**
   * The seller's standing amount-band consent (ratified D2). `null` means
   * the backend has no attestation support (sandbox) and the opt-in must not
   * be rendered at all.
   */
  /** The seller's EU annual-limit state (plan C4); `{ enabled: false }` while the service's fence is off. */
  static async getSellerAnnualLimit(sellerPubky: unknown) {
    return await CommerceApplication.getSellerAnnualLimit(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.pubky(sellerPubky),
    );
  }

  static async getMarketplaceBandConsent(sellerPubky: unknown) {
    return await CommerceApplication.getMarketplaceBandConsent(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.pubky(sellerPubky),
    );
  }

  /** The current user's own published review row for one order, or null. */
  static async getOwnMarketplaceReview(order: MarketplaceOrder) {
    const sellsHere = this.sellsHere();
    if (typeof order?.id !== 'string' || order.id.length === 0) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'An order id is required.', {
        service: ErrorService.Marketplace,
        operation: 'getOwnMarketplaceReview',
      });
    }
    const viewerPubky = this.getCurrentUserPubky();
    if (!sellsHere && order.sellerPubky === viewerPubky) return null;
    return await CommerceApplication.getOwnMarketplaceReview(viewerPubky, order, captureAuthScope());
  }

  /** The current user's own published review rows of one order, one per reviewed listing. */
  static async getOwnMarketplaceOrderReviews(order: MarketplaceOrder) {
    const sellsHere = this.sellsHere();
    if (typeof order?.id !== 'string' || order.id.length === 0) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'An order id is required.', {
        service: ErrorService.Marketplace,
        operation: 'getOwnMarketplaceOrderReviews',
      });
    }
    const viewerPubky = this.getCurrentUserPubky();
    if (!sellsHere && order.sellerPubky === viewerPubky) return [];
    return await CommerceApplication.getOwnMarketplaceOrderReviews(viewerPubky, order, captureAuthScope());
  }

  /**
   * Publishes the current user's review records (one per reviewed listing,
   * each with its embedded purchase attestation) to their homeserver after
   * a successful review command. Returns no records when the command result
   * carried no attestation.
   */
  static async publishOwnMarketplaceReviews(order: MarketplaceOrder, result: Record<string, unknown>) {
    const sellsHere = this.sellsHere();
    const actorPubky = this.getCurrentUserPubky();
    if (!sellsHere && order?.sellerPubky === actorPubky) StoreSellerGate.assertCanSellHere(actorPubky);
    return await CommerceApplication.commitPublishOwnReviews({
      actorPubky,
      order,
      result,
    });
  }

  /**
   * The current user's reviews a double-blind window still withholds: the
   * held terms and the window end, which the surfaces show as "Publishes when
   * the other side reviews, or on {date}".
   */
  static async getAwaitingReleaseOwnMarketplaceReviews() {
    const sellsHere = this.sellsHere();
    const storeState = getStoreState();
    const reviews = await CommerceApplication.getAwaitingReleaseReviews(this.getCurrentUserPubky());
    const allowed = sellsHere ? reviews : reviews.filter(({ reviewerRole }) => reviewerRole === 'buyer');
    if (storeState.kind === 'off') return allowed;
    if (storeState.kind !== 'claimed') return [];
    return allowed.flatMap((held) => {
      const items = held.items.filter((item) => isSellerInStore(item.listingOwnerPubky, storeState));
      return items.length > 0 ? [{ ...held, items }] : [];
    });
  }

  /**
   * Retries own-review records whose homeserver publication never landed, and
   * re-reads the attestations of reviews a double-blind window withheld.
   */
  static async resumeOwnReviewPublications() {
    const sellerSide = this.sellsHere();
    return await CommerceApplication.resumeOwnReviewPublications(this.getCurrentUserPubky(), { sellerSide });
  }

  /**
   * Re-reads the current user's own reviews of these orders from their
   * homeserver and refreshes the local rows (an edit made on another device).
   * Returns the number of rows changed.
   */
  static async refreshOwnMarketplaceReviews(orders: MarketplaceOrder[]) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    return await CommerceApplication.refreshOwnReviews(
      viewerPubky,
      sellsHere ? orders : orders.filter((order) => order.sellerPubky !== viewerPubky),
    );
  }

  /**
   * Removes the current user's review of one order and keeps any outstanding work in the owner's outbox. See
   * `CommerceApplication.commitDeleteOwnReview` for the outcomes.
   */
  static async commitDeleteOwnMarketplaceReview(orderId: unknown) {
    const sellsHere = this.sellsHere();
    if (typeof orderId !== 'string' || orderId.length === 0) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'An order id is required.', {
        service: ErrorService.Marketplace,
        operation: 'commitDeleteOwnMarketplaceReview',
      });
    }
    const viewerPubky = this.getCurrentUserPubky();
    const scope = captureAuthScope();
    if (!sellsHere) {
      const [reviews, withheld] = await Promise.all([
        CommerceApplication.getOwnReviews(viewerPubky),
        CommerceApplication.getAwaitingReleaseReviews(viewerPubky),
      ]);
      const asSeller =
        reviews.some((review) => review.order_id === orderId && review.record.role === 'seller_reviewing_buyer') ||
        withheld.some((review) => review.orderId === orderId && review.reviewerRole === 'seller');
      if (asSeller) StoreSellerGate.assertCanSellHere(viewerPubky);
      scope.throwIfAborted();
    }
    return await CommerceApplication.commitDeleteOwnReview(viewerPubky, orderId, scope);
  }

  /** After a sign-out, removal jobs have no private terms or cached seller to determine the order side. */
  private static async reviewRecoveryScope(orderId: string) {
    const sellsHere = this.sellsHere();
    const actor = this.getCurrentUserPubky();
    const signal = captureAuthScope();
    if (!sellsHere) await this.assertNotSaleHere(actor, buildMarketplaceOrderAggregateId(orderId));
    return { actor, signal };
  }

  static async getManualReviewRemovals(order: MarketplaceOrder) {
    const sellsHere = this.sellsHere();
    const actor = this.getCurrentUserPubky();
    if (!sellsHere && order.buyerPubky !== actor) return [];
    const signal = captureAuthScope();
    const pending = await CommerceApplication.getManualReviewRemovals(actor, order.id);
    return signal.aborted ? [] : pending;
  }

  static async fetchReviewRemovalCopy(orderId: string, listingId: string) {
    const { actor, signal } = await this.reviewRecoveryScope(orderId);
    return await CommerceApplication.fetchReviewRemovalCopy(actor, orderId, listingId, signal);
  }

  static async confirmReviewWithdrawal(orderId: string, listingId: string, reviewUpdatedAt: string) {
    const { actor, signal } = await this.reviewRecoveryScope(orderId);
    return await CommerceApplication.confirmReviewWithdrawal(actor, orderId, listingId, reviewUpdatedAt, signal);
  }

  /** Reconciles the signed-in owner's pending withdrawals and checks their public files. */
  static async resumeOwnReviewRemovals() {
    const sellerSide = this.sellsHere();
    return await CommerceApplication.resumeOwnReviewRemovals(this.getCurrentUserPubky(), {
      sellerSide,
      signal: captureAuthScope(),
    });
  }

  /**
   * Deletes the signed-in user's leftover auction reserve files. The service
   * holds the reserve; the homeserver copy is not read.
   */
  static async sweepOwnAuctionReserves(): Promise<number> {
    if (!this.sellsHere()) return 0;
    const actorPubky = this.getCurrentUserPubky();
    return await CommerceApplication.sweepOwnAuctionReserves(actorPubky, actorPubky);
  }

  /**
   * Publishes the portable order receipt for every eligible paid order to
   * the current user's own homeserver (credible exit for orders) and mirrors
   * the outcome into the commerce store, so the orders surface shows the
   * honest "reconnect to save it" state under a narrow session grant instead
   * of a silent skip. Missing publications self-heal on the next orders load.
   */
  static async publishOrderReceipts(orders: MarketplaceOrder[]): Promise<void> {
    const sellerSide = this.sellsHere();
    const ownerPubky = this.getCurrentUserPubky();
    const sessionBefore = useCommerceStore.getState().marketplaceSession;
    const status = await CommerceApplication.publishOrderReceipts(ownerPubky, orders, { sellerSide });
    if (
      useAuthStore.getState().currentUserPubky !== ownerPubky ||
      useCommerceStore.getState().marketplaceSession !== sessionBefore
    ) {
      return;
    }
    useCommerceStore.getState().setReceiptsPublicationStatus(status === 'skipped' ? 'idle' : status);
  }

  // --- Drops (ADR 0026) ---

  /** Canonical seller-signed drop record from the homeserver. */
  static async fetchDrop(ownerPubky: string, dropId: string) {
    return await CommerceApplication.fetchDrop(ownerPubky, dropId);
  }

  /** The current user's published drop ids, listed from their homeserver. */
  static async listOwnDropIds() {
    return await CommerceApplication.listOwnDropIds(this.sellerPubky());
  }

  /** Authoritative public drop state from the transaction service. */
  static async getPublicDrop(sellerPubky: string, dropId: string) {
    return await CommerceApplication.getPublicDrop(sellerPubky, dropId);
  }

  /** Public stock state of a listing: the hold signal for a viewer with no marketplace session. */
  static async getPublicListingAvailability(sellerPubky: unknown, listingId: unknown) {
    return await CommerceApplication.getPublicListingAvailability(
      CommerceRecordNormalizer.pubky(sellerPubky),
      CommerceRecordNormalizer.entityId(listingId),
    );
  }

  /** The current seller's full-detail drop read (mission control). */
  static async getOwnDrop(dropId: string) {
    const pubky = this.sellerPubky();
    return await CommerceApplication.getSellerDrop(pubky, pubky, dropId);
  }

  /** The current buyer's per-drop allowance (ready check). */
  static async getDropReadyCheck(sellerPubky: string, dropId: string) {
    return await CommerceApplication.getDropReadyCheck(this.getCurrentUserPubky(), sellerPubky, dropId);
  }

  /** Convergent drop registration from the seller's homeserver record. */
  static async syncDropRegistration(sellerPubky: string, dropId: string) {
    return await CommerceApplication.syncDropRegistration(this.getCurrentUserPubky(), sellerPubky, dropId);
  }

  /** Publishes the seller-signed drop record (specs-validated) to the homeserver. */
  static async publishDrop(record: unknown) {
    this.assertSellsHere();
    return await CommerceApplication.commitPublishDrop(CommerceRecordNormalizer.drop(record));
  }

  /** Deletes the current seller's drop record when the service never registered the drop. */
  static async withdrawUnregisteredDrop(record: unknown) {
    this.assertSellsHere();
    return await CommerceApplication.withdrawUnregisteredDrop(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.drop(record),
    );
  }

  /** Seller kill switch: announced/live → ended_cancelled (CAS). */
  static async cancelDrop(dropId: string, expectedRevision: number) {
    return await CommerceApplication.cancelDrop(this.sellerPubky(), dropId, expectedRevision);
  }

  /** Returns an ENDED drop's listings to ordinary open sale (CAS). */
  static async releaseDropListings(dropId: string, expectedRevision: number) {
    return await CommerceApplication.releaseDropListings(this.sellerPubky(), dropId, expectedRevision);
  }

  /**
   * Self-heal: registers an own listing with the transaction service when it
   * has no aggregate there (published before durable-mode registration
   * existed, or while registration failed). Idempotent.
   */
  static async ensureListingRegistered(record: unknown) {
    this.assertSellsHere();
    return await CommerceApplication.ensureListingRegistered(CommerceRecordNormalizer.listing(record));
  }

  /** False in a browser without Web Locks, where listings are never registered for checkout. */
  static canRegisterListings(): boolean {
    return CommerceApplication.canCoordinateListingRegistration();
  }

  /**
   * Buyer-side heal (durable modes only): asks the transaction service to
   * fetch the canonical seller-signed record from the homeserver and
   * register the listing from it. Any signed-in user may trigger it — the
   * seller is not required.
   */
  static async syncListingRegistration(sellerPubky: unknown, listingId: unknown) {
    return await CommerceApplication.syncListingRegistration(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.pubky(sellerPubky),
      CommerceRecordNormalizer.entityId(listingId),
    );
  }

  // --- Seller-configurable payment methods (durable service only) ----------

  /** A seller's publicly visible payment rails (bitcoin/usdt/paypal). */
  static async getSellerPaymentConfig(sellerPubky: unknown) {
    return await CommerceApplication.getSellerPaymentConfig(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  /**
   * The payment badges a buyer sees for this seller, resolved against the
   * set last shown this session so a degraded Paykit read holds a badge
   * instead of flickering it off. A failed read leaves the remembered set
   * untouched and returns it (null when nothing was ever resolved).
   */
  static async fetchSellerPaymentBadges(sellerPubky: unknown): Promise<SellerPaymentBadge[] | null> {
    const pubky = CommerceRecordNormalizer.pubky(sellerPubky);
    const [config, usdtPaymentsAvailable] = await Promise.all([
      CommerceApplication.getSellerPaymentConfig(pubky).catch(() => null),
      CommerceApplication.fetchUsdtPaymentsAvailable().catch(() => null),
    ]);
    const previous = useCommerceStore.getState().sellerPaymentBadges[pubky];
    if (!config) return previous ?? null;
    const badges = resolveSellerPaymentBadges(config, { usdtPaymentsAvailable, previous });
    useCommerceStore.getState().setSellerPaymentBadges(pubky, badges);
    return badges;
  }

  /**
   * The marketplace payment-method filter: reads the sellers whose stored
   * configuration has `method` enabled, remembers the set for this session,
   * then discovers the listings of up to {@link PAYMENT_METHOD_DISCOVERY_SELLER_CAP}
   * of them from Nexus with the catalog's server-side filters. Resolves to the
   * full seller set; rejects when the set cannot be read, leaving the
   * remembered set untouched.
   */
  static async fetchPaymentMethodCatalog(
    method: PaymentMethodFilter,
    filters: CommerceCatalogUiFilters,
  ): Promise<string[]> {
    const sellers = await CommerceApplication.fetchPaymentMethodSellers(method);
    useCommerceStore.getState().setPaymentMethodSellers(method, sellers);
    await CommerceApplication.fetchSellerSetCatalogListings(
      sellers.slice(0, PAYMENT_METHOD_DISCOVERY_SELLER_CAP),
      this.catalogStreamFilters(filters),
    );
    return sellers;
  }

  /** The USDT address the buyer's Paykit wallet publishes publicly, or null (pubky/pubky-marketplace#371). */
  static async fetchBuyerPaykitUsdtAddress(buyerPubky: unknown) {
    return await CommerceApplication.fetchBuyerPaykitUsdtAddress(CommerceRecordNormalizer.pubky(buyerPubky));
  }

  /** Whether the buyer's Paykit wallet can receive a Bitcoin payment request from the Shop. */
  static async fetchBuyerPaykitWallet(buyerPubky: unknown) {
    return await CommerceApplication.fetchBuyerPaykitWallet(CommerceRecordNormalizer.pubky(buyerPubky));
  }

  /** The current user's own stored payment configuration, or null. */
  static async getMyPaymentConfig() {
    const ownerPubky = this.sellerPubky();
    const config = await CommerceApplication.getMyPaymentConfig(ownerPubky);
    // Sellers who turned bitcoin or USDT on before the Shop published storefronts get one here.
    if (config?.bitcoinEnabled || config?.usdtEnabled === true) this.ensureStorefront(ownerPubky);
    return config;
  }

  /** Saves the current user's own payment configuration. */
  static async putMyPaymentConfig(input: {
    bitcoinEnabled: boolean;
    paypalMerchantEmail: string | null;
    usdtEnabled?: boolean;
  }) {
    const ownerPubky = this.sellerPubky();
    const saved = await CommerceApplication.putMyPaymentConfig(ownerPubky, input);
    if (saved.bitcoinEnabled || saved.usdtEnabled === true) this.ensureStorefront(ownerPubky);
    return saved;
  }

  /**
   * A seller who can be paid through Paykit (Accept bitcoin or Accept USDT on,
   * or a published listing) gets a default storefront when they have none, because Bitkit
   * only makes a seller the buyer's contact when the seller publishes
   * `shop.json`. Runs behind the seller's action and never blocks or fails it.
   * Checks once per seller per session; a failure or an account switch allows
   * a retry. See `CommerceApplication.commitCreateDefaultShop` for the
   * never-overwrite rules.
   */
  private static ensureStorefront(ownerPubky: string, location?: CommerceShopRecord['location']): void {
    if (this.defaultShopSession.has(ownerPubky)) return;
    const attempt = this.ensureDefaultShop(ownerPubky, location)
      .then((settled) => {
        if (!settled) this.defaultShopSession.delete(ownerPubky);
      })
      .catch((error: unknown) => {
        this.defaultShopSession.delete(ownerPubky);
        // AppError factories already report at their origin.
        if (!isAppError(error)) Logger.warn('Could not publish a default storefront for the seller', { error });
      });
    this.defaultShopSession.set(ownerPubky, attempt);
  }

  /** False when the seller signed out or switched accounts before the check finished. */
  private static async ensureDefaultShop(
    ownerPubky: string,
    location?: CommerceShopRecord['location'],
  ): Promise<boolean> {
    const isOwnerSignedIn = () => this.getCurrentUserPubky() === ownerPubky;
    if (!isOwnerSignedIn()) return false;
    if (!(await CommerceApplication.needsDefaultShop(ownerPubky))) return true;
    const profile = await ProfileApplication.readProfileSeed({ pubky: ownerPubky as Pubky });
    if (!isOwnerSignedIn()) return false;
    await CommerceApplication.commitCreateDefaultShop({ ownerPubky, profile, location });
    return true;
  }

  /** Buyer's one-shot payment-method binding for an order. */
  static async bindPaymentMethod(orderId: string, method: PaymentMethodKind, delivery?: BindDeliveryAddress) {
    return await CommerceApplication.bindPaymentMethod(this.getCurrentUserPubky(), orderId, method, delivery);
  }

  /** Buyer's PayPal payment report (attestation, never advances payment). */
  static async markFiatPaid(orderId: string, transactionRef?: string) {
    return await CommerceApplication.markFiatPaid(this.getCurrentUserPubky(), orderId, transactionRef);
  }

  /** This device's delivery key and whether the seller's homeserver publishes it. */
  static async getMyDeliveryKeyStatus() {
    return await CommerceDeliveryKeysApplication.getSellerKeyStatus(this.sellerPubky());
  }

  /** First setup and rotation: a fresh device key, published as the current one. */
  static async commitCreateMyDeliveryKey() {
    return await CommerceDeliveryKeysApplication.commitCreateKey(this.sellerPubky());
  }

  static async commitPublishMyDeliveryKey() {
    return await CommerceDeliveryKeysApplication.commitPublishCurrentKey(this.sellerPubky());
  }

  /**
   * The delivery keys a buyer must seal to before checkout: one per seller
   * that ships. Not durable means no service and nothing to seal to.
   */
  static async resolveDeliveryKeysForCheckout(
    sellerPubkys: readonly string[],
  ): Promise<CheckoutDeliveryKeysResolution> {
    if (!isDurableCommerceMode(getCommerceAdapterMode()) || sellerPubkys.length === 0) {
      return { ok: true, keys: new Map() };
    }
    return await CommerceDeliveryKeysApplication.resolveKeysForCheckout(this.getCurrentUserPubky(), sellerPubkys);
  }

  /** The sellers of a checkout whose lines ship, given the buyer's per-seller fulfillment choices. */
  static getShippedSellers(
    input: Pick<CommerceCheckoutFulfillmentInput, 'lines' | 'fulfillmentChoiceBySeller'>,
  ): string[] {
    const plan = resolveCheckoutFulfillment(input.lines, input.fulfillmentChoiceBySeller ?? {});
    if (!plan.ok) return [];
    return [
      ...new Set(
        input.lines.filter((_, index) => plan.lineFulfillments[index] === 'shipping').map((line) => line.sellerPubky),
      ),
    ];
  }

  /** The buyer confirmed a seller's changed delivery key; pin it. */
  static async commitAcceptDeliveryKeyChange(sellerPubky: string, keyId: string) {
    await CommerceDeliveryKeysApplication.commitAcceptKeyChange(this.getCurrentUserPubky(), sellerPubky, keyId);
  }

  /** Seals an address to resolved seller keys for a command whose id the caller already holds. */
  static async sealDeliveryAddressForCheckout(input: {
    checkoutCommandId: string;
    address: CommerceDeliveryAddressValue;
    keys: ReadonlyMap<string, SellerDeliveryKey>;
  }) {
    return await CommerceDeliveryKeysApplication.sealForCheckout({
      buyerPubky: this.getCurrentUserPubky(),
      ...input,
    });
  }

  // --- Seller shipping (Shippo, on this device) ----------------------------
  //
  // The token, the ship-from address and purchased labels live in this
  // browser. The delivery address is opened with the device delivery key for
  // one quote and handed to Shippo; the marketplace service is not involved.

  /** The seller's own shipping configuration on this device (the token never comes back). */
  static async getMyShippingConfig() {
    return await CommerceShippingApplication.getMyConfig(this.sellerPubky());
  }

  static async putMyShippingConfig(input: { shippoApiKey?: string; shipFrom: ShipFromAddress | null }) {
    return await CommerceShippingApplication.putMyConfig(this.sellerPubky(), input);
  }

  /**
   * Real Shippo rates for a paid order, using the delivery address opened on
   * this device. When this device cannot open the address no Shippo call is
   * made and the reason is returned instead.
   */
  static async quoteShippingRates(order: MarketplaceOrder, parcel: ShippingParcel): Promise<ShippingRatesResult> {
    const owner = this.sellerPubky();
    const opened = await this.getOrderDeliveryAddress(order);
    if (opened.kind !== 'address') return opened;
    const rates = await CommerceShippingApplication.quoteRates({ owner, destination: opened.address, parcel });
    return { kind: 'rates', rates };
  }

  /** Purchases the selected rate on the seller's own Shippo account (real money). */
  static async purchaseShippingLabel(orderId: string, rateId: string) {
    return await CommerceShippingApplication.purchaseLabel({ owner: this.sellerPubky(), orderId, rateId });
  }

  static async getShippingLabel(orderId: string) {
    return await CommerceShippingApplication.getLabel(this.sellerPubky(), orderId);
  }

  /** Seller's PayPal receipt confirmation — this is what pays the order. */
  /** `releaseDigital` also releases the order's instant digital lines when they wait for the seller. */
  static async confirmFiatReceived(orderId: string, releaseDigital = false) {
    return await CommerceApplication.confirmFiatReceived(this.sellerPubky(), orderId, releaseDigital);
  }

  /**
   * A seller's public reputation overview (`rated` / `new_seller` /
   * `unavailable`) for rating headers. Network-only: reputation is index
   * data, never cached as a record.
   */
  static async fetchListingRating(sellerPubky: unknown, listingId: unknown) {
    await CommerceAttestorApplication.loadKeyWindows();
    return await CommerceApplication.fetchListingRating(
      CommerceRecordNormalizer.pubky(sellerPubky),
      CommerceRecordNormalizer.entityId(listingId),
    );
  }

  static async fetchSellerReputation(sellerPubky: unknown) {
    await CommerceAttestorApplication.loadKeyWindows();
    return await CommerceApplication.fetchSellerReputationOverview(CommerceRecordNormalizer.pubky(sellerPubky));
  }

  /** A page of indexed reviews about a seller, with joined responses. */
  static async fetchSellerReviews(sellerPubky: unknown, page: CommerceReviewsPage = {}) {
    await CommerceAttestorApplication.loadKeyWindows();
    return await CommerceApplication.fetchSellerReviews(
      CommerceRecordNormalizer.pubky(sellerPubky),
      this.reviewsPage(page),
    );
  }

  /** A page of indexed buyer reviews of one listing, with joined responses. */
  static async fetchListingReviews(sellerPubky: unknown, listingId: unknown, page: CommerceReviewsPage = {}) {
    await CommerceAttestorApplication.loadKeyWindows();
    return await CommerceApplication.fetchListingReviews(
      CommerceRecordNormalizer.pubky(sellerPubky),
      CommerceRecordNormalizer.entityId(listingId),
      this.reviewsPage(page),
    );
  }

  /** The page with its reviewer filter's viewer validated as a pubky before it reaches the index. */
  private static reviewsPage(page: CommerceReviewsPage): CommerceReviewsPage {
    const { filter } = page;
    return filter === undefined
      ? page
      : { ...page, filter: { ...filter, viewerId: CommerceRecordNormalizer.pubky(filter.viewerId) } };
  }

  /**
   * The refund and return notes for a page of reviews: each attested order's
   * outcomes from its attestor's annotation, keyed by `reviewOutcomeKey`.
   * Network-only and never throwing: until the attestor publishes, and on an
   * index without the routes, the map is simply empty.
   */
  static async fetchReviewOutcomes(orders: readonly CommerceAttestorOrderRef[]) {
    return await CommerceAttestorApplication.fetchOutcomes(orders);
  }

  /** The current user's own published review rows, newest update first (local-first). */
  static async getOwnMarketplaceReviews() {
    const sellsHere = this.sellsHere();
    const storeState = getStoreState();
    const reviews = await CommerceApplication.getOwnReviews(this.getCurrentUserPubky());
    const allowed = sellsHere ? reviews : reviews.filter(({ record }) => record.role === 'buyer_reviewing_seller');
    return allowed.filter((review) => isSellerInStore(review.record.listingOwnerPubky, storeState));
  }

  /** The current user's own response row for one review, or null. */
  static async getOwnMarketplaceReviewResponse(reviewId: unknown) {
    if (!this.sellsHere()) return null;
    return await CommerceApplication.getOwnReviewResponse(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(reviewId),
    );
  }

  /**
   * Publishes (or revises) the current user's response to a review they are
   * the subject of — a homeserver record on the user's OWN homeserver
   * (subject-only, one revisable response per review; there is no service
   * command for responses).
   */
  static async publishMarketplaceReviewResponse(input: {
    review: CommerceIndexedReview;
    text: string;
    priorRevision?: number | null;
    priorCreatedAt?: string | null;
  }) {
    return await CommerceApplication.commitPublishReviewResponse({
      actorPubky: this.sellerPubky(),
      ...input,
    });
  }

  /** Retries own review-response records whose homeserver publication never landed. */
  static async resumeOwnReviewResponsePublications() {
    if (!this.sellsHere()) return 0;
    return await CommerceApplication.resumeOwnReviewResponsePublications(this.getCurrentUserPubky());
  }

  static async getMarketplaceListingProjection(ownerPubky: unknown, listingId: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    // Nullable on purpose: the sandbox serves this projection to signed-out
    // visitors, while the durable transport requires the signed-in pubky to
    // bind its bearer session and degrades with session guidance otherwise.
    return await CommerceApplication.getMarketplaceListingProjection(
      useAuthStore.getState().currentUserPubky,
      buildMarketplaceListingAggregateId(owner, id),
    );
  }

  static async getMarketplaceSellerListingProjection(ownerPubky: unknown, listingId: unknown) {
    this.assertSellsHere();
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    this.assertCurrentUserOwns(owner);
    return await CommerceApplication.getMarketplaceSellerListingProjection(
      owner,
      buildMarketplaceListingAggregateId(owner, id),
    );
  }

  /** The auction's visible-price bid history (durable service, signed-in). */
  static async getMarketplaceListingBids(ownerPubky: unknown, listingId: unknown) {
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    return await CommerceApplication.getMarketplaceListingBids(
      useAuthStore.getState().currentUserPubky,
      buildMarketplaceListingAggregateId(owner, id),
    );
  }

  static async getMarketplaceConversations() {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const conversations = await CommerceApplication.getMarketplaceConversations(viewerPubky);
    const allowed = sellsHere ? conversations : conversations.filter(({ sellerPubky }) => sellerPubky !== viewerPubky);
    return scopeSellerRowsToStore(allowed, getStoreState());
  }

  static async getMarketplaceOffers() {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const offers = await CommerceApplication.getMarketplaceOffers(viewerPubky);
    const allowed = sellsHere ? offers : withoutSalesOutsideStoreSeller(offers, viewerPubky, getStoreState());
    return scopeSellerRowsToStore(allowed, getStoreState());
  }

  static async getMarketplaceNotifications() {
    return await this.getScopedMarketplaceNotifications(this.getCurrentUserPubky());
  }

  /**
   * The viewer's marketplace notifications; in a store, only those about the store seller's
   * listings, drops, orders and offers, and a viewer other than the store seller keeps only its
   * buyer side (`withoutSalesNotificationsOutsideStoreSeller`) and retries only released reviews it
   * wrote as a buyer.
   */
  private static async getScopedMarketplaceNotifications(viewerPubky: string) {
    const storeState = getStoreState();
    const sellsHere = StoreSellerGate.canSellHere(viewerPubky);
    const notifications = await CommerceApplication.getMarketplaceNotifications(viewerPubky, { sellerSide: sellsHere });
    if (storeState.kind === 'off') return notifications;
    if (storeState.kind !== 'claimed') return [];
    const roles = await this.resolveStoreNotificationRoles(viewerPubky, storeNotificationSubjects(notifications));
    const allowed = sellsHere
      ? notifications
      : withoutSalesNotificationsOutsideStoreSeller(notifications, viewerPubky, storeState, roles);
    return scopeNotificationsToStore(allowed, storeState, roles);
  }

  /**
   * Who sells the orders, payments and offers, and which role wrote the moderated own reviews, that a
   * notification list names. Each list is read only when the notifications need it. In durable modes
   * an order the list does not name is read by id; sandbox has no single-order read. A read that
   * fails leaves its entries unknown, so their notifications are hidden instead of failing the whole
   * read.
   */
  private static async resolveStoreNotificationRoles(
    viewerPubky: string,
    { orderIds, paymentIds, offerIds, reviewUris }: ReturnType<typeof storeNotificationSubjects>,
  ): Promise<StoreNotificationRoles> {
    const [orders, offers, reviews] = await Promise.allSettled([
      orderIds.length > 0 || paymentIds.length > 0 ? CommerceApplication.getMarketplaceOrders(viewerPubky) : [],
      offerIds.length > 0 ? CommerceApplication.getMarketplaceOffers(viewerPubky) : [],
      reviewUris.length > 0 ? CommerceApplication.getOwnReviews(viewerPubky) : [],
    ]);
    const orderSellers = new Map<string, string | null>(
      orders.status === 'fulfilled' ? orders.value.map(({ id, sellerPubky }) => [id, sellerPubky]) : [],
    );
    const paymentSellers = new Map<string, string | null>(
      orders.status === 'fulfilled'
        ? orders.value.flatMap(({ paymentId, sellerPubky }) => (paymentId ? ([[paymentId, sellerPubky]] as const) : []))
        : [],
    );
    const unlisted =
      orders.status === 'fulfilled' && isDurableCommerceMode(getCommerceAdapterMode())
        ? orderIds.filter((id) => !orderSellers.has(id))
        : [];
    const reads = await Promise.allSettled(
      unlisted.map((id) => CommerceApplication.getMarketplaceOrder(viewerPubky, id)),
    );
    reads.forEach((read, index) => {
      orderSellers.set(unlisted[index], read.status === 'fulfilled' ? (read.value?.sellerPubky ?? null) : null);
    });
    const offerSellers = new Map<string, string | null>(
      offers.status === 'fulfilled' ? offers.value.map(({ id, sellerPubky }) => [id, sellerPubky]) : [],
    );
    const reviewRoles = new Map<string, 'buyer' | 'seller' | null>(
      reviews.status === 'fulfilled'
        ? reviews.value.map(({ owner_id, review_id, record }) => [
            CommerceRecordNormalizer.reviewUri(owner_id, review_id),
            record.role === 'buyer_reviewing_seller' ? 'buyer' : 'seller',
          ])
        : [],
    );
    const reviewSubjects = new Map<string, string | null>(
      reviews.status === 'fulfilled'
        ? reviews.value.map(({ owner_id, review_id, subject_id }) => [
            CommerceRecordNormalizer.reviewUri(owner_id, review_id),
            subject_id ?? null,
          ])
        : [],
    );
    return { orderSellers, paymentSellers, offerSellers, reviewRoles, reviewSubjects };
  }

  static async getMarketplaceNotificationPreferences() {
    return await CommerceApplication.getMarketplaceNotificationPreferences(this.getCurrentUserPubky());
  }

  /**
   * Marketplace notifications shaped for the app's general notification
   * surface: normalized to the redacted feed shape (type, actor, aggregate
   * reference, timestamp, deep link — ADR-0019 §8 allows nothing more), with
   * `isUnread` honest per adapter mode. Returns [] when signed out or when
   * the mode has no transactional backend, so the shared surface renders
   * exactly what it renders today for those sessions.
   */
  static async getMarketplaceFeedNotifications() {
    const adapterMode = getCommerceAdapterMode();
    if (!isTransactionalCommerceMode(adapterMode) || !useAuthStore.getState().currentUserPubky) {
      return [];
    }
    const notifications = await this.getScopedMarketplaceNotifications(this.getCurrentUserPubky());
    return notifications.map((notification) =>
      MarketplaceNotificationNormalizer.toFeedNotification(notification, adapterMode),
    );
  }

  /**
   * Recounts unread marketplace notifications into the notification store so
   * the app-wide badge (header/footer avatar) includes commerce activity.
   *
   * Only the sandbox stores read state (`readAt` + `notification.mark_read`),
   * so only sandbox rows can contribute: in `transaction-service` mode the
   * durable service delivers immutable outbox rows the user could never mark
   * read, and a badge count that can never be cleared is a count the user
   * cannot act on — it stays 0 there (and in the modes with no backend at
   * all) without even fetching. Signed-out sessions also clear to 0.
   */
  static async refreshMarketplaceNotificationBadge(): Promise<void> {
    const notificationStore = useNotificationStore.getState();
    if (getCommerceAdapterMode() !== 'sandbox' || !useAuthStore.getState().currentUserPubky) {
      notificationStore.setMarketplaceUnread(0);
      return;
    }
    const signal = captureAuthScope();
    const notifications = await this.getScopedMarketplaceNotifications(this.getCurrentUserPubky());
    signal.throwIfAborted();
    notificationStore.setMarketplaceUnread(
      notifications.filter((notification) => isRecognizedMarketplaceNotification(notification) && !notification.readAt)
        .length,
    );
  }

  /**
   * Marks every unread marketplace notification read, mirroring what opening
   * the general notifications page does for social notifications. Sandbox
   * only: the durable service has no `notification.mark_read` command
   * (delivered notifications are immutable outbox rows), so in
   * `transaction-service` mode this is a no-op instead of a fake write — the
   * badge there is already 0 because durable rows never count as unread.
   *
   * The store's marketplace badge is cleared only after every mark-read
   * command succeeds, so a failed write never hides notifications the
   * backend still reports unread (same rule as the social `markAllAsRead`).
   */
  static async markAllMarketplaceNotificationsRead(): Promise<void> {
    if (getCommerceAdapterMode() !== 'sandbox' || !useAuthStore.getState().currentUserPubky) return;
    const notifications = await this.getScopedMarketplaceNotifications(this.getCurrentUserPubky());
    const unread = notifications.filter(isRecognizedMarketplaceNotification).filter(({ readAt }) => !readAt);
    if (unread.length === 0) {
      useNotificationStore.getState().setMarketplaceUnread(0);
      return;
    }
    const results = await Promise.all(
      unread.map((notification) =>
        this.executeMarketplaceCommand({
          version: 1,
          commandId: crypto.randomUUID(),
          aggregateId: `notification:${notification.id}`,
          expectedRevision: notification.revision,
          issuedAt: new Date().toISOString(),
          kind: 'notification.mark_read',
          payload: { notificationId: notification.id },
        }),
      ),
    );
    if (results.every((result) => result.ok)) {
      useNotificationStore.getState().setMarketplaceUnread(0);
    }
  }

  static async fetchMarketplaceOrderList() {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const result = await CommerceApplication.fetchMarketplaceOrderList(viewerPubky);
    const allowed = sellsHere
      ? result.orders
      : withoutSalesOutsideStoreSeller(result.orders, viewerPubky, getStoreState());
    const orders = scopeSellerRowsToStore(allowed, getStoreState());
    this.noteOrderListings(orders);
    // A malformed row has no verified seller, so a buyer-only view cannot identify its side.
    return { orders, parseErrors: sellsHere ? result.parseErrors : [] };
  }

  static async getMarketplaceOrders() {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const read = await CommerceApplication.getMarketplaceOrders(viewerPubky);
    const allowed = sellsHere ? read : withoutSalesOutsideStoreSeller(read, viewerPubky, getStoreState());
    const orders = scopeSellerRowsToStore(allowed, getStoreState());
    this.noteOrderListings(orders);
    return orders;
  }

  static async getMarketplacePayment(paymentId: unknown) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const payment = await CommerceApplication.getMarketplacePayment(
      viewerPubky,
      CommerceRecordNormalizer.entityId(paymentId),
    );
    if (!payment || !isSellerInStore(payment.sellerPubky, getStoreState())) return null;
    return !sellsHere && payment.sellerPubky === viewerPubky ? null : payment;
  }

  static async confirmBitcoinPayment(orderId: unknown, reason?: string, releaseDigital = false) {
    return await CommerceApplication.confirmBitcoinPayment(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(orderId),
      reason,
      releaseDigital,
    );
  }

  static async resolveBitcoinPayment(
    orderId: unknown,
    input: {
      outcome: 'paid' | 'refunded' | 'abandoned';
      reason?: string;
      externalRefundReference?: string;
    },
    idempotencyKey: string,
  ) {
    return await CommerceApplication.resolveBitcoinPayment(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(orderId),
      input,
      idempotencyKey,
    );
  }

  static async getMarketplaceReceipt(receiptId: unknown) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const receipt = await CommerceApplication.getMarketplaceReceipt(
      viewerPubky,
      CommerceRecordNormalizer.entityId(receiptId),
    );
    if (!receipt || !isSellerInStore(receipt.issuerPubky, getStoreState())) return null;
    return !sellsHere && receipt.issuerPubky === viewerPubky ? null : receipt;
  }

  static async getMarketplaceOrder(orderId: unknown) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const read = await CommerceApplication.getMarketplaceOrder(viewerPubky, CommerceRecordNormalizer.entityId(orderId));
    const scoped = read && isSellerInStore(read.sellerPubky, getStoreState()) ? read : null;
    const order = !sellsHere && scoped?.sellerPubky === viewerPubky ? null : scoped;
    if (order) this.noteOrderListings([order]);
    return order;
  }

  /**
   * What this device can read of a seller order's delivery address: a legacy
   * plaintext address, or a sealed one opened with the private key kept on
   * this device. Never reads or stores anything beyond the passed order.
   */
  static async getOrderDeliveryAddress(order: MarketplaceOrder): Promise<OrderDeliveryAddressResult> {
    if (!this.sellsHere()) return { kind: 'none' };
    const sellerPubky = this.getCurrentUserPubky();
    const projection = order.deliveryAddress;
    if (order.sellerPubky !== sellerPubky || !projection) return { kind: 'none' };
    if (projection.format === 'plaintext_v1') return { kind: 'address', address: projection.address };
    if (projection.format !== 'hpke_v1') return { kind: 'none' };
    return await CommerceDeliveryKeysApplication.getOrderDeliveryAddress({
      sellerPubky,
      buyerPubky: order.buyerPubky,
      sealed: { keyId: projection.keyId, commandId: projection.commandId, envelope: projection.envelope },
    });
  }

  // --- Local pickup (Wave 7 safe subset, local pickup design PART A) ------
  //
  // Pickup details are restricted personal data: nothing below writes them
  // to a store or to Dexie. The buyer's reveal and the seller's owner-read
  // copy are returned to the caller and held in memory only (§A1).

  /** The deployment's `pickup_available` capability (§A7) — false unless the durable service reports pickup on. */
  static async fetchPickupAvailable(): Promise<boolean> {
    return await CommerceApplication.fetchPickupAvailable();
  }

  /** The deployment's digital delivery capability (§6 B5) — unavailable unless the durable service reports it on. */
  static async fetchDigitalDeliveryCapability(): Promise<MarketplaceDigitalDeliveryCapability> {
    return await CommerceApplication.fetchDigitalDeliveryCapability();
  }

  /** Whether USDT may be offered: the Shop flag AND the service capability. A failed read rejects. */
  static async fetchUsdtPaymentsAvailable(): Promise<boolean> {
    return await CommerceApplication.fetchUsdtPaymentsAvailable();
  }

  /** Whether `/health` advertises `capabilities.shipping_thresholds`. Fails closed unless true. */
  static async fetchShippingThresholdsAvailable(): Promise<boolean> {
    return await CommerceApplication.fetchShippingThresholdsAvailable();
  }

  /** Turns this browser's automatic confirmation of the signed-in seller's matching payments on or off. */
  static setSellerPaymentAutoConfirm(enabled: boolean): void {
    useSellerPaymentConfirmStore.getState().setAutoConfirm(this.sellerPubky(), enabled);
  }

  /**
   * One pass of the seller's automatic confirmation, when the signed-in seller
   * turned it on in this browser and the durable service is in use. Returns the
   * order ids it confirmed; a signed-out or opted-out session confirms nothing,
   * and so does any seller other than the store seller signed in to a store.
   */
  static async autoConfirmSellerPayments(options?: {
    onPassComplete?: (summary: { checkedOrders: boolean; hasRemainingSellerConfirmed: boolean }) => void;
  }): Promise<string[]> {
    if (!this.sellsHere() || !isDurableCommerceMode(getCommerceAdapterMode())) {
      options?.onPassComplete?.({ checkedOrders: false, hasRemainingSellerConfirmed: false });
      return [];
    }
    if (!CommerceApplication.hasActiveMarketplaceSession()) {
      options?.onPassComplete?.({ checkedOrders: false, hasRemainingSellerConfirmed: false });
      return [];
    }
    const pubky = useAuthStore.getState().currentUserPubky;
    const scope = captureAuthScope();
    const isEnabled = () =>
      pubky !== null &&
      !scope.aborted &&
      useAuthStore.getState().currentUserPubky === pubky &&
      useSellerPaymentConfirmStore.getState().autoConfirmByPubky[pubky] !== false;
    if (!pubky || !isEnabled()) {
      options?.onPassComplete?.({ checkedOrders: false, hasRemainingSellerConfirmed: false });
      return [];
    }
    const pass = new AbortController();
    const deadline = setTimeout(() => pass.abort(), SELLER_AUTO_CONFIRM_PASS_TIMEOUT_MS);
    const endPass = () => pass.abort();
    scope.addEventListener('abort', endPass, { once: true });
    try {
      return options?.onPassComplete
        ? await CommerceApplication.autoConfirmSellerPayments(pubky, isEnabled, pass.signal, options.onPassComplete)
        : await CommerceApplication.autoConfirmSellerPayments(pubky, isEnabled, pass.signal);
    } finally {
      clearTimeout(deadline);
      scope.removeEventListener('abort', endPass);
    }
  }

  /**
   * Keeps this tab's automatic confirmation setting in step with the seller's
   * other tabs: a change made in one is read into the others' store at once.
   */
  static subscribeSellerPaymentAutoConfirmSync(): () => void {
    if (typeof window === 'undefined') return () => {};
    const onStorage = (event: StorageEvent) => {
      // A null key is `localStorage.clear()` in another tab.
      if (event.key !== null && event.key !== SELLER_PAYMENT_CONFIRM_PERSIST_KEY) return;
      // Rehydrating from a removed key keeps the old state, so a removal resets this tab to the default too.
      if (event.newValue === null) {
        useSellerPaymentConfirmStore.getState().reset();
        return;
      }
      void useSellerPaymentConfirmStore.persist.rehydrate();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }

  /** Who marks orders paid on this deployment (`seller` | `automatic`); null when unknown. A failed read rejects. */
  static async fetchPaymentConfirmationMode(): Promise<'seller' | 'automatic' | null> {
    return await CommerceApplication.fetchPaymentConfirmationMode();
  }

  /**
   * The current buyer's per-line pickup-details reveal for one of their
   * paid orders (§A3). Memory only: re-fetch on each view, never persist.
   */
  static async fetchPickupReveal(orderId: unknown) {
    return await CommerceApplication.fetchPickupReveal(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(orderId),
    );
  }

  /** The current seller's own pickup details for one of their listings, plus the surviving version counter (§A4). */
  static async fetchSellerPickupDetails(listingId: unknown) {
    const pubky = this.sellerPubky();
    const aggregateId = buildMarketplaceListingAggregateId(pubky, CommerceRecordNormalizer.entityId(listingId));
    return await CommerceApplication.fetchSellerPickupDetails(pubky, aggregateId);
  }

  /**
   * `pickup_details.set` on one of the current seller's listings (§A7):
   * whole-payload sealed upsert, CAS on `expectedVersion` against the
   * per-listing version counter (0 when no details exist yet).
   */
  static async commitSetPickupDetails(listingId: unknown, input: { expectedVersion: unknown; details: unknown }) {
    const pubky = this.sellerPubky();
    return await CommerceApplication.commitSetPickupDetails(pubky, {
      sellerPubky: pubky,
      listingId: CommerceRecordNormalizer.entityId(listingId),
      expectedVersion: this.pickupDetailsVersion(input?.expectedVersion),
      details: CommerceRecordNormalizer.pickupDetails(input?.details),
    });
  }

  /** `pickup_details.clear` on one of the current seller's listings (§A3/§A7). */
  static async commitClearPickupDetails(listingId: unknown, expectedVersion: unknown) {
    const pubky = this.sellerPubky();
    return await CommerceApplication.commitClearPickupDetails(pubky, {
      sellerPubky: pubky,
      listingId: CommerceRecordNormalizer.entityId(listingId),
      expectedVersion: this.pickupDetailsVersion(expectedVersion),
    });
  }

  // --- Digital delivery seller setup (digital delivery design §2, §6 C1–C5) ---

  /** The current seller's owner read of one listing's digital delivery. Held in memory only. */
  static async fetchSellerDigitalDelivery(listingId: unknown) {
    const pubky = this.sellerPubky();
    const aggregateId = buildMarketplaceListingAggregateId(pubky, CommerceRecordNormalizer.entityId(listingId));
    return await CommerceApplication.fetchSellerDigitalDelivery(pubky, aggregateId);
  }

  /** `digital_delivery.set` on one of the current seller's listings, as version `expectedVersion + 1`. */
  static async commitSetDigitalDelivery(listingId: unknown, input: { expectedVersion: unknown; delivery: unknown }) {
    const pubky = this.sellerPubky();
    return await CommerceApplication.commitSetDigitalDelivery(pubky, {
      sellerPubky: pubky,
      listingId: CommerceRecordNormalizer.entityId(listingId),
      expectedVersion: this.digitalDeliveryVersion(input?.expectedVersion),
      delivery: this.digitalDeliveryInput(input?.delivery),
    });
  }

  /** `digital_delivery.clear` on one of the current seller's listings. */
  static async commitClearDigitalDelivery(listingId: unknown, expectedVersion: unknown) {
    const pubky = this.sellerPubky();
    return await CommerceApplication.commitClearDigitalDelivery(pubky, {
      sellerPubky: pubky,
      listingId: CommerceRecordNormalizer.entityId(listingId),
      expectedVersion: this.digitalDeliveryVersion(expectedVersion),
    });
  }

  /** The current buyer's pinned digital payload for one line of their order (§4.2). Call only when the buyer opens it. */
  static async fetchOrderDigitalDelivery(orderId: unknown, lineIndex: unknown) {
    if (typeof lineIndex !== 'number' || !Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex > 10_000) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'An order line index is required.', {
        service: ErrorService.Marketplace,
        operation: 'fetchOrderDigitalDelivery',
      });
    }
    return await CommerceApplication.fetchOrderDigitalDelivery(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(orderId),
      lineIndex,
    );
  }

  /** Verifies and decrypts a file line from `fetchOrderDigitalDelivery`; the bytes stay in memory. */
  static async openOrderDigitalFile(line: Parameters<typeof CommerceApplication.openOrderDigitalFile>[0]) {
    return await CommerceApplication.openOrderDigitalFile(line);
  }

  /** The current seller's delivery evidence on one of their digital orders (§3). */
  static async fetchOrderDigitalEvidence(orderId: unknown) {
    return await CommerceApplication.fetchOrderDigitalEvidence(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(orderId),
    );
  }

  /** The delivery email on one of the current user's email-kind orders (§4.3). */
  static async fetchOrderDeliveryEmail(orderId: unknown) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const id = CommerceRecordNormalizer.entityId(orderId);
    if (!sellsHere) await this.assertNotSaleHere(viewerPubky, buildMarketplaceOrderAggregateId(id));
    return await CommerceApplication.fetchOrderDeliveryEmail(viewerPubky, id);
  }

  /** `order.set_delivery_email` (§6 F11): the buyer replaces the address on their order. */
  static async commitSetDeliveryEmail(orderId: unknown, expectedRevision: unknown, deliveryEmail: unknown) {
    if (typeof deliveryEmail !== 'string') {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A delivery email is required.', {
        service: ErrorService.Marketplace,
        operation: 'commitSetDeliveryEmail',
      });
    }
    return await CommerceApplication.commitSetDeliveryEmail(this.getCurrentUserPubky(), {
      orderId: CommerceRecordNormalizer.entityId(orderId),
      expectedRevision: this.pickupOrderRevision(expectedRevision),
      deliveryEmail: deliveryEmail.trim(),
    });
  }

  /** `fulfillment.release_digital`: the seller releases a paid order's instant lines to the buyer. */
  static async commitReleaseDigital(orderId: unknown, expectedRevision: unknown) {
    return await CommerceApplication.commitReleaseDigital(this.sellerPubky(), {
      orderId: CommerceRecordNormalizer.entityId(orderId),
      expectedRevision: this.pickupOrderRevision(expectedRevision),
    });
  }

  /** `fulfillment.deliver_digital` (§6 F13): the seller marks a digital order's email or message lines delivered. */
  static async commitDeliverDigital(orderId: unknown, expectedRevision: unknown, channel: unknown) {
    this.assertSellsHere();
    const parsed = marketplaceDigitalDeliveryChannelSchema.safeParse(channel);
    if (!parsed.success) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A delivery channel is required.', {
        service: ErrorService.Marketplace,
        operation: 'commitDeliverDigital',
      });
    }
    return await CommerceApplication.commitDeliverDigital(this.sellerPubky(), {
      orderId: CommerceRecordNormalizer.entityId(orderId),
      expectedRevision: this.pickupOrderRevision(expectedRevision),
      channel: parsed.data,
    });
  }

  private static digitalDeliveryVersion(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A non-negative digital delivery version is required.', {
        service: ErrorService.Marketplace,
        operation: 'digitalDeliveryVersion',
      });
    }
    return value;
  }

  private static digitalDeliveryInput(value: unknown): MarketplaceDigitalDeliveryInput {
    const input = (value ?? {}) as Record<string, unknown>;
    switch (input.kind) {
      case 'file':
        if (
          input.bytes instanceof Uint8Array &&
          typeof input.fileName === 'string' &&
          typeof input.contentType === 'string'
        ) {
          return {
            kind: 'file',
            bytes: new Uint8Array(input.bytes),
            fileName: input.fileName,
            contentType: input.contentType,
          };
        }
        break;
      case 'link':
        if (typeof input.url === 'string') return { kind: 'link', url: input.url };
        break;
      case 'text':
        if (typeof input.text === 'string') return { kind: 'text', text: input.text };
        break;
      case 'email':
        return { kind: 'email' };
      case 'message':
        return { kind: 'message' };
    }
    throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A digital delivery is required.', {
      service: ErrorService.Marketplace,
      operation: 'digitalDeliveryInput',
    });
  }

  /** `fulfillment.mark_ready` (§A6): the current seller arms a paid pickup order for handover. */
  static async commitMarkReady(orderId: unknown, expectedRevision: unknown) {
    return await CommerceApplication.commitMarkReady(this.sellerPubky(), {
      orderId: CommerceRecordNormalizer.entityId(orderId),
      expectedRevision: this.pickupOrderRevision(expectedRevision),
    });
  }

  /** `fulfillment.confirm_pickup` (§A6): either party confirms the handover on a paid/ready pickup order. */
  static async commitConfirmPickup(orderId: unknown, expectedRevision: unknown) {
    const sellsHere = this.sellsHere();
    const viewerPubky = this.getCurrentUserPubky();
    const id = CommerceRecordNormalizer.entityId(orderId);
    if (!sellsHere) await this.assertNotSaleHere(viewerPubky, buildMarketplaceOrderAggregateId(id));
    return await CommerceApplication.commitConfirmPickup(viewerPubky, {
      orderId: id,
      expectedRevision: this.pickupOrderRevision(expectedRevision),
    });
  }

  /**
   * `checkout.create` with the per-(seller, fulfillment) group choices of
   * §A2: each group's choice is validated against what its listings publish
   * and assigned to every line; a pickup-only checkout sends no delivery
   * address.
   */
  static async commitCreateMarketplaceCheckout(rawInput: CommerceCheckoutFulfillmentInput) {
    const country = this.getBuyerCountry();
    const input =
      getRegionPolicy().hasNuanced && country && rawInput.buyerCountry === undefined
        ? { ...rawInput, buyerCountry: country }
        : rawInput;
    const buyer = this.captureBuyer();
    const response = await CommerceApplication.commitCreateMarketplaceCheckout(buyer.follower, input);
    if (response.ok) {
      this.autoFollowSellers(
        buyer,
        input.lines.map((line) => parseListingAggregateId(line.listingAggregateId)?.sellerPubky),
      );
    }
    return response;
  }

  /** The connected stores of these sellers that a buyer may share the delivery address with (opt-in). */
  static async getConnectorStores(sellerPubkys: readonly string[]) {
    return await CommerceApplication.getConnectorStores(sellerPubkys);
  }

  /** The pickup-details CAS version: a non-negative safe integer (0 when no details exist yet). */
  private static pickupDetailsVersion(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A non-negative pickup details version is required.', {
        service: ErrorService.Marketplace,
        operation: 'pickupDetailsVersion',
      });
    }
    return value;
  }

  /** An order revision for a pickup handover command: a positive safe integer. */
  private static pickupOrderRevision(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > Number.MAX_SAFE_INTEGER) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A positive order revision is required.', {
        service: ErrorService.Marketplace,
        operation: 'pickupOrderRevision',
      });
    }
    return value;
  }

  static async uploadMarketplaceAttachment(recipientPubky: unknown, file: File) {
    const recipient = CommerceRecordNormalizer.pubky(recipientPubky);
    if (
      !(file instanceof File) ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size === 0 ||
      file.size > IMAGE_MAX_UPLOAD_SIZE
    ) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Message attachment is missing, unsafe, or too large.', {
        service: ErrorService.Local,
        operation: 'uploadMarketplaceAttachment',
        context: { mimeType: file?.type, byteSize: file?.size ?? 0 },
      });
    }
    return await CommerceApplication.uploadMarketplaceAttachment(this.getCurrentUserPubky(), recipient, file);
  }

  static async fetchMarketplaceAttachment(attachmentId: unknown) {
    return await CommerceApplication.fetchMarketplaceAttachment(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(attachmentId),
    );
  }

  /**
   * Starts (or retries) the real Locks/Paykit payment for one of the current
   * user's orders. The order, payment, and digital lock come from projections
   * and records already validated at their own boundaries; the buyer identity
   * is always the signed-in user.
   */
  static async beginMarketplaceLocksPayment({
    order,
    payment,
    digitalLock,
  }: {
    order: MarketplaceOrder;
    payment: MarketplacePayment;
    digitalLock: CommerceDigitalLock;
  }) {
    return await CommerceApplication.beginMarketplaceLocksPayment({
      buyerPubky: this.getCurrentUserPubky(),
      order,
      payment,
      digitalLock,
    });
  }

  static async getMarketplaceLocksCorrelation(paymentId: unknown) {
    return await CommerceApplication.getMarketplaceLocksCorrelation(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(paymentId),
    );
  }

  static async fetchMarketplaceLocksAdmission(paymentId: unknown) {
    return await CommerceApplication.fetchMarketplaceLocksAdmission(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(paymentId),
    );
  }

  static async unlockMarketplaceLocksContent(paymentId: unknown) {
    return await CommerceApplication.unlockMarketplaceLocksContent(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(paymentId),
    );
  }

  static async lookupLocksVerification(creatorPubky: unknown, bundleId: unknown) {
    return await CommerceApplication.lookupLocksVerification(
      CommerceRecordNormalizer.pubky(creatorPubky),
      CommerceRecordNormalizer.entityId(bundleId),
    );
  }

  static async issueLocksAccessCredential(creatorPubky: unknown, bundleId: unknown) {
    return await CommerceApplication.issueLocksAccessCredential(
      CommerceRecordNormalizer.pubky(creatorPubky),
      CommerceRecordNormalizer.entityId(bundleId),
    );
  }

  static async fetchLocksGuardedContent(relativePath: unknown, credential: unknown) {
    if (
      typeof relativePath !== 'string' ||
      relativePath
        .split('/')
        .filter(Boolean)
        .some((segment) => !/^[A-Za-z0-9_.-]+$/.test(segment)) ||
      typeof credential !== 'string' ||
      credential.length === 0 ||
      credential.length > 4_096
    ) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Locks content request is invalid.', {
        service: ErrorService.Local,
        operation: 'fetchLocksGuardedContent',
      });
    }
    return await CommerceApplication.fetchLocksGuardedContent(relativePath, credential);
  }

  static getPaykitSetupUrl(returnTo: unknown, state: unknown, creator: unknown): string {
    this.assertSellsHere();
    return CommerceApplication.getPaykitSetupUrl(
      ...this.paykitSetupArguments('getPaykitSetupUrl', 'setup', returnTo, state, creator),
    );
  }

  /**
   * Bitkit reconnect URL for an existing Paykit account. `asset: 'USDT'` adds a
   * USDT address alone; without it the reconnect also shares a Bitcoin account.
   */
  static getPaykitReconnectUrl(returnTo: unknown, state: unknown, creator: unknown, asset?: unknown): string {
    this.assertSellsHere();
    return CommerceApplication.getPaykitReconnectUrl(
      ...this.paykitSetupArguments('getPaykitReconnectUrl', 'reconnect', returnTo, state, creator),
      asset === 'USDT' ? asset : undefined,
    );
  }

  private static paykitSetupArguments(
    operation: string,
    flow: 'setup' | 'reconnect',
    returnTo: unknown,
    state: unknown,
    creator: unknown,
  ): [returnTo: string, state: string, creator: string] {
    const parsedReturnTo = typeof returnTo === 'string' ? URL.parse(returnTo) : null;
    if (!parsedReturnTo || !['http:', 'https:'].includes(parsedReturnTo.protocol)) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, `Paykit ${flow} return URL is invalid.`, {
        service: ErrorService.Local,
        operation,
      });
    }
    return [
      parsedReturnTo.toString(),
      CommerceRecordNormalizer.entityId(state),
      CommerceRecordNormalizer.pubky(creator),
    ];
  }

  static async getIndicativeBtcRate() {
    return await CommerceApplication.getIndicativeBtcRate();
  }

  static async getListingDrafts() {
    return await CommerceApplication.getListingDrafts(this.sellerPubky());
  }

  static async commitUpdateListingDraft(listingId: unknown, form: unknown, mediaBlobs: unknown = {}): Promise<void> {
    await CommerceApplication.commitUpdateListingDraft(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(listingId),
      CommerceRecordNormalizer.jsonValue(form),
      CommerceRecordNormalizer.mediaBlobs(mediaBlobs),
    );
  }

  static async commitDeleteListingDraft(listingId: unknown): Promise<void> {
    await CommerceApplication.commitDeleteListingDraft(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(listingId),
    );
  }

  static async isFavorite(listingCompositeId: unknown): Promise<boolean> {
    const id = CommerceRecordNormalizer.listingCompositeId(listingCompositeId);
    if (!isSellerInStore(sellerOfListingCompositeId(id), getStoreState())) return false;
    return await CommerceApplication.isFavorite(this.getCurrentUserPubky(), id);
  }

  static async getCartItems() {
    return scopeListingRowsToStore(await CommerceApplication.getCartItems(this.getCurrentUserPubky()), getStoreState());
  }

  static async commitUpsertCartItem(
    listingCompositeId: unknown,
    variantId: unknown,
    quantity: unknown,
    expectedVariantIdentity?: unknown,
  ): Promise<void> {
    const parsedQuantity =
      typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity > 0 ? quantity : Number.NaN;
    if (
      expectedVariantIdentity !== undefined &&
      (typeof expectedVariantIdentity !== 'string' || expectedVariantIdentity.length === 0)
    ) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Expected variant identity must be a non-empty string.', {
        service: ErrorService.Local,
        operation: 'commitUpsertCartItem',
      });
    }
    const listing = CommerceRecordNormalizer.listingCompositeId(listingCompositeId);
    const buyer = this.captureBuyer();
    await CommerceApplication.commitUpsertCartItem(
      buyer.follower,
      listing,
      CommerceRecordNormalizer.entityId(variantId),
      parsedQuantity,
      expectedVariantIdentity,
    );
    this.autoFollowSellers(buyer, [this.sellerOfListingCompositeId(listing)]);
  }

  static async commitUpsertAwardCartItem(
    listingCompositeId: unknown,
    variantId: unknown,
    quantity: unknown,
    awardId: unknown,
    offerRevision: unknown,
  ): Promise<void> {
    const parsedQuantity =
      typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity > 0 ? quantity : Number.NaN;
    const parsedRevision =
      typeof offerRevision === 'number' && Number.isSafeInteger(offerRevision) && offerRevision > 0
        ? offerRevision
        : Number.NaN;
    const listing = CommerceRecordNormalizer.listingCompositeId(listingCompositeId);
    const buyer = this.captureBuyer();
    await CommerceApplication.commitUpsertAwardCartItem(
      buyer.follower,
      listing,
      CommerceRecordNormalizer.entityId(variantId),
      parsedQuantity,
      CommerceRecordNormalizer.entityId(awardId),
      parsedRevision,
    );
    this.autoFollowSellers(buyer, [this.sellerOfListingCompositeId(listing)]);
  }

  static async commitDeleteCartItem(listingCompositeId: unknown, variantId: unknown, awardId?: unknown): Promise<void> {
    await CommerceApplication.commitDeleteCartItem(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.listingCompositeId(listingCompositeId),
      CommerceRecordNormalizer.entityId(variantId),
      awardId === undefined ? undefined : CommerceRecordNormalizer.entityId(awardId),
    );
  }

  static async commitClearCart(): Promise<void> {
    const storeState = getStoreState();
    if (storeState.kind === 'off') {
      await CommerceApplication.commitClearCart(this.getCurrentUserPubky());
      return;
    }
    if (storeState.kind !== 'claimed') return;
    await CommerceApplication.commitClearCart(this.getCurrentUserPubky(), storeState.seller);
  }

  static async getDeliveryAddresses() {
    return await CommerceApplication.getDeliveryAddresses(this.getCurrentUserPubky());
  }

  static async commitUpsertDeliveryAddress(addressId: unknown, input: unknown): Promise<void> {
    await CommerceApplication.commitUpsertDeliveryAddress(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(addressId),
      CommerceRecordNormalizer.deliveryAddressInput(input),
    );
  }

  static async commitDeleteDeliveryAddress(addressId: unknown): Promise<void> {
    await CommerceApplication.commitDeleteDeliveryAddress(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(addressId),
    );
  }

  static async commitSetDefaultDeliveryAddress(addressId: unknown): Promise<void> {
    await CommerceApplication.commitSetDefaultDeliveryAddress(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(addressId),
    );
  }

  static async commitMarkDeliveryAddressUsed(addressId: unknown): Promise<void> {
    await CommerceApplication.commitMarkDeliveryAddressUsed(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(addressId),
    );
  }

  static async getShippingPresets() {
    return await CommerceApplication.getShippingPresets(this.sellerPubky());
  }

  static async commitUpsertShippingPreset(presetId: unknown, input: unknown): Promise<void> {
    await CommerceApplication.commitUpsertShippingPreset(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(presetId),
      CommerceRecordNormalizer.shippingPresetInput(input),
    );
  }

  static async commitDeleteShippingPreset(presetId: unknown): Promise<void> {
    await CommerceApplication.commitDeleteShippingPreset(
      this.sellerPubky(),
      CommerceRecordNormalizer.entityId(presetId),
    );
  }

  static async getFavorites() {
    return scopeListingRowsToStore(await CommerceApplication.getFavorites(this.getCurrentUserPubky()), getStoreState());
  }

  static async commitCreateFavorite(listingCompositeId: unknown): Promise<void> {
    const listing = CommerceRecordNormalizer.listingCompositeId(listingCompositeId);
    const buyer = this.captureBuyer();
    await CommerceApplication.commitCreateFavorite(buyer.follower, listing);
    this.autoFollowSellers(buyer, [this.sellerOfListingCompositeId(listing)]);
    // Local write already landed (local-first); the private-document push
    // runs behind it and reports its outcome through the sync status store.
    void this.syncWatchlist();
  }

  static async commitDeleteFavorite(listingCompositeId: unknown): Promise<void> {
    await CommerceApplication.commitDeleteFavorite(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.listingCompositeId(listingCompositeId),
    );
    void this.syncWatchlist();
  }

  /**
   * Runs one cross-device watchlist sync round (pull, merge, push) and
   * mirrors the outcome into the commerce store for UI surfaces. Safe to call
   * opportunistically: signed-out/sandbox rounds are skipped and leave the
   * status at `idle`, and overlapping calls share one round-trip. A round
   * whose auth scope ends (sign-out, account switch) stops writing and
   * leaves the status alone.
   */
  static async syncWatchlist({ signal = captureAuthScope() }: { signal?: AbortSignal } = {}): Promise<void> {
    const currentUserPubky = useAuthStore.getState().currentUserPubky;
    if (!currentUserPubky) {
      useCommerceStore.getState().setWatchlistSyncStatus('idle');
      return;
    }
    let status: CommerceWatchlistSyncStatus;
    try {
      status = await CommerceApplication.syncWatchlist(currentUserPubky, signal);
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (signal.aborted) return;
    useCommerceStore.getState().setWatchlistSyncStatus(status === 'skipped' ? 'idle' : status);
  }

  /**
   * Calls `listener` whenever the signed-in user's private data keys become
   * available, whichever surface asked for them first. A surface that ran
   * before they were available (the watchlist sync, for one) uses it to run
   * again. Returns the unsubscribe function.
   */
  static subscribePrivKeysReady(listener: () => void): () => void {
    return CommercePrivKeyringApplication.subscribeReady((ownerPubky) => {
      if (useAuthStore.getState().currentUserPubky === ownerPubky) listener();
    });
  }

  /**
   * Runs one bounded watchlist detection pass for the signed-in user (see
   * `CommerceApplication.runWatchlistDetection`). Returns without doing
   * anything when signed out or when no marketplace surface exists, and
   * saves nothing once a sign-out or an account switch ends the pass's scope.
   */
  static async runWatchlistDetection(): Promise<{ alertCount: number }> {
    if (!useAuthStore.getState().currentUserPubky) return { alertCount: 0 };
    return await CommerceApplication.runWatchlistDetection(this.getCurrentUserPubky(), captureAuthScope());
  }

  static async getWatchAlerts() {
    if (!useAuthStore.getState().currentUserPubky) return [];
    return scopeListingRowsToStore(
      await CommerceApplication.getWatchAlerts(this.getCurrentUserPubky()),
      getStoreState(),
    );
  }

  static async getWatchSnapshots() {
    if (!useAuthStore.getState().currentUserPubky) return [];
    return scopeListingRowsToStore(
      await CommerceApplication.getWatchSnapshots(this.getCurrentUserPubky()),
      getStoreState(),
    );
  }

  /**
   * Marks the signed-in user's device-local watch alerts seen. Unlike the
   * durable service's notifications, these rows live only in this browser,
   * so their read state is real and honest to clear.
   */
  static async markWatchAlertsSeen(): Promise<void> {
    if (!useAuthStore.getState().currentUserPubky) return;
    await CommerceApplication.markWatchAlertsSeen(this.getCurrentUserPubky());
  }

  /**
   * This browser's copy of the signed-in account's activity checkpoint (ms
   * epoch; `0` when signed out or never visited). Service notifications
   * created after it can count on the marketplace Activity badge.
   */
  static async getActivityReadCheckpoint(): Promise<number> {
    if (!useAuthStore.getState().currentUserPubky) return 0;
    return await CommerceApplication.getActivityReadCheckpoint(this.getCurrentUserPubky());
  }

  /**
   * Advances the signed-in account's activity checkpoint to now, in this
   * browser and in the account's private homeserver document. Not service
   * read state — the durable service has none.
   */
  static async markActivityRead(): Promise<void> {
    if (!useAuthStore.getState().currentUserPubky) return;
    await CommerceApplication.markActivityRead(this.getCurrentUserPubky());
  }

  /** Advances the signed-in account's Orders checkpoint to now, here and on the homeserver. */
  static async markOrdersAttentionSeen(): Promise<void> {
    if (!useAuthStore.getState().currentUserPubky) return;
    await CommerceApplication.markOrdersAttentionSeen(this.getCurrentUserPubky());
  }

  /** Raises this browser's badge checkpoints to the ones the account saved from any browser. */
  static async syncAttentionSeen(): Promise<void> {
    if (!useAuthStore.getState().currentUserPubky) return;
    await CommerceApplication.syncAttentionSeen(this.getCurrentUserPubky());
  }

  static async getSavedSearches() {
    if (!useAuthStore.getState().currentUserPubky) return [];
    return await CommerceApplication.getSavedSearches(this.getCurrentUserPubky());
  }

  static async commitCreateSavedSearch(name: unknown, params: unknown, initialWatermarkUpdatedAt: unknown) {
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (trimmedName.length === 0 || trimmedName.length > COMMERCE_SAVED_SEARCH_NAME_MAX_CHARS) {
      throw Err.validation(
        ValidationErrorCode.INVALID_INPUT,
        `A saved search needs a name of 1–${COMMERCE_SAVED_SEARCH_NAME_MAX_CHARS} characters.`,
        {
          service: ErrorService.Local,
          operation: 'commitCreateSavedSearch',
        },
      );
    }
    const watermark =
      typeof initialWatermarkUpdatedAt === 'number' &&
      Number.isSafeInteger(initialWatermarkUpdatedAt) &&
      initialWatermarkUpdatedAt >= 0
        ? initialWatermarkUpdatedAt
        : Number.NaN;
    if (Number.isNaN(watermark)) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Saved search watermark must be a timestamp.', {
        service: ErrorService.Local,
        operation: 'commitCreateSavedSearch',
      });
    }
    await CommerceApplication.commitCreateSavedSearch(
      this.getCurrentUserPubky(),
      trimmedName,
      CommerceRecordNormalizer.savedSearchParams(params),
      watermark,
    );
  }

  static async commitDeleteSavedSearch(id: unknown): Promise<void> {
    await CommerceApplication.commitDeleteSavedSearch(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(id),
    );
  }

  static async recordSavedSearchCheck(
    id: unknown,
    result: { newCount: number; latestMatchUpdatedAt: number; checkedAt: number },
  ): Promise<void> {
    const values = [result.newCount, result.latestMatchUpdatedAt, result.checkedAt];
    if (!values.every((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Saved search check result is invalid.', {
        service: ErrorService.Local,
        operation: 'recordSavedSearchCheck',
      });
    }
    await CommerceApplication.recordSavedSearchCheck(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.entityId(id),
      result,
    );
  }

  static async acknowledgeSavedSearch(id: unknown): Promise<void> {
    await CommerceApplication.acknowledgeSavedSearch(this.getCurrentUserPubky(), CommerceRecordNormalizer.entityId(id));
  }

  static async isShopFollowed(sellerPubky: unknown): Promise<boolean> {
    return await CommerceApplication.isShopFollowed(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.pubky(sellerPubky),
    );
  }

  static async commitCreateShopFollow(sellerPubky: unknown): Promise<void> {
    const buyer = this.captureBuyer();
    const ownerPubky = buyer.follower;
    const seller = CommerceRecordNormalizer.pubky(sellerPubky);
    if (ownerPubky === seller) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'A seller cannot follow their own shop.', {
        service: ErrorService.Local,
        operation: 'commitCreateShopFollow',
      });
    }
    await CommerceApplication.commitCreateShopFollow(ownerPubky, seller);
    this.autoFollowSellers(buyer, [seller]);
  }

  static async commitDeleteShopFollow(sellerPubky: unknown): Promise<void> {
    await CommerceApplication.commitDeleteShopFollow(
      this.getCurrentUserPubky(),
      CommerceRecordNormalizer.pubky(sellerPubky),
    );
  }

  static async commitUpsertShop(input: unknown): Promise<void> {
    this.assertSellsHere();
    const record = CommerceRecordNormalizer.shop(input);
    this.assertCurrentUserOwns(record.ownerPubky);
    await this.withPending(`shop:${record.ownerPubky}`, () => CommerceApplication.commitUpsertShop(record));
  }

  static async commitUpsertListing(
    input: unknown,
    reservePrice?: unknown,
  ): Promise<{ registered: boolean; verified: boolean }> {
    this.assertSellsHere();
    const record = CommerceRecordNormalizer.listing(input);
    const reserve = reservePrice === undefined ? undefined : commercePositiveMoneySchema.nullable().parse(reservePrice);
    this.assertCurrentUserOwns(record.ownerPubky);
    const result = await this.withPending(`${record.ownerPubky}:${record.listingId}`, () =>
      CommerceApplication.commitUpsertListing(record, reserve),
    );
    this.ensureStorefront(record.ownerPubky, record.location);
    return result;
  }

  static async commitDeleteListing(ownerPubky: unknown, listingId: unknown): Promise<void> {
    this.assertSellsHere();
    const owner = CommerceRecordNormalizer.pubky(ownerPubky);
    const id = CommerceRecordNormalizer.entityId(listingId);
    this.assertCurrentUserOwns(owner);
    await this.withPending(`${owner}:${id}`, () => CommerceApplication.commitDeleteListing(owner, id));
  }

  static async commitCreateMedia(
    mediaId: unknown,
    bytes: Uint8Array,
    options?: { expectedOwner?: unknown },
  ): Promise<string> {
    this.assertSellsHere();
    const id = CommerceRecordNormalizer.entityId(mediaId);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > IMAGE_MAX_UPLOAD_SIZE) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Marketplace media bytes are missing or too large.', {
        service: ErrorService.Local,
        operation: 'commitCreateMedia',
        context: { byteLength: bytes?.byteLength ?? 0 },
      });
    }
    const owner =
      options?.expectedOwner === undefined
        ? this.getCurrentUserPubky()
        : CommerceRecordNormalizer.pubky(options.expectedOwner);
    if (options?.expectedOwner !== undefined) this.assertCurrentUserOwns(owner);
    return await CommerceApplication.commitCreateMedia(owner, id, bytes);
  }

  static async getMarketplaceMediaOwnerHomeserver(ownerPubky: unknown): Promise<string | null> {
    return await CommerceApplication.getMarketplaceMediaOwnerHomeserver(CommerceRecordNormalizer.pubky(ownerPubky));
  }

  static async fetchMarketplaceMedia(uri: string): Promise<Blob> {
    return await CommerceApplication.fetchMarketplaceMedia(uri);
  }

  private static assertCurrentUserOwns(ownerPubky: string): void {
    const currentUserPubky = this.getCurrentUserPubky();
    if (currentUserPubky !== ownerPubky) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Commerce record owner must match the signed-in user.', {
        service: ErrorService.Local,
        operation: 'assertCurrentUserOwns',
        context: { ownerMatches: false },
      });
    }
  }

  /**
   * Invariant: ending a marketplace session (local TTL via getActiveSession,
   * 401/SESSION_EXPIRED from the transport, or sign-out) always nulls the
   * zustand copy here — the controller owns the store; the service never does.
   * Last write wins by `issuedAt`: a connect that finishes after a clear keeps
   * the new session and must never resurrect the cleared one.
   */
  private static onMarketplaceSessionEnded(event: MarketplaceSessionEndedEvent): void {
    // A grant-minted session the service rejected must not be re-minted at
    // once: the store clear below wakes the grant-session coordinator, and a
    // service that keeps rejecting would otherwise see a mint per request.
    const installed = this.grantSessionInstalled;
    if (installed && installed.issuedAt === event.issuedAt) {
      this.grantSessionInstalled = null;
      if (event.reason === 'rejected') {
        this.grantSessionFailures.set(installed.authSession, {
          permanent: true,
          attempts: MAX_GRANT_SESSION_AUTO_RETRIES + 1,
          retryAfterMs: Number.POSITIVE_INFINITY,
        });
      }
    }
    const current = useCommerceStore.getState().marketplaceSession;
    if (!current) return;
    if (Date.parse(current.issuedAt) > Date.parse(event.issuedAt)) return;
    this.clearMarketplaceSessionStore();
  }

  /**
   * Mirrors public session facts into the commerce store. Last write wins by
   * `issuedAt` so a restore or a late connect cannot overwrite a newer session.
   * Auth restore and verified marketplace grant approvals both go through here.
   */
  static writeMarketplaceSessionStore(session: MarketplaceSessionInfo): void {
    const current = useCommerceStore.getState().marketplaceSession;
    if (current && Date.parse(current.issuedAt) > Date.parse(session.issuedAt)) return;
    useCommerceStore.getState().setMarketplaceSession(session);
  }

  static writeInventorySessionStore(session: MarketplaceSessionInfo): void {
    const current = useCommerceStore.getState().inventorySession;
    if (current && Date.parse(current.issuedAt) > Date.parse(session.issuedAt)) return;
    useCommerceStore.getState().setInventorySession(session);
  }

  private static onInventorySessionEnded(event: MarketplaceSessionEndedEvent): void {
    const current = useCommerceStore.getState().inventorySession;
    if (!current) return;
    if (Date.parse(current.issuedAt) > Date.parse(event.issuedAt)) return;
    this.clearInventorySessionStore();
  }

  private static clearMarketplaceSessionStore(): void {
    useCommerceStore.getState().setMarketplaceSession(null);
  }

  private static clearInventorySessionStore(): void {
    useCommerceStore.getState().setInventorySession(null);
  }

  private static getCurrentUserPubky(): string {
    return useAuthStore.getState().selectCurrentUserPubky();
  }

  /** Whether the signed-in user may act as a seller here; see `StoreSellerGate`. */
  private static sellsHere(): boolean {
    return StoreSellerGate.canSellHere(useAuthStore.getState().currentUserPubky);
  }

  /** Refuses seller-side work for a signed-in user who cannot sell here. */
  private static assertSellsHere(): void {
    StoreSellerGate.assertCurrentUserCanSellHere();
  }

  /** The signed-in pubky for seller-side work, refused for a user who cannot sell here. */
  private static sellerPubky(): string {
    this.assertSellsHere();
    return this.getCurrentUserPubky();
  }

  /**
   * Refuses work on what the viewer sells (its order, offer, listing, drop or sale conversation) for a
   * viewer who cannot sell here. An order or offer is resolved through the viewer's own rows; one they
   * do not name is refused too.
   */
  private static async assertNotSaleHere(viewerPubky: string, aggregateId: string): Promise<void> {
    const subject = subjectOfAggregate(aggregateId);
    let sellerPubky: string | null = null;
    if (subject.kind === 'order') {
      sellerPubky =
        (await CommerceApplication.getMarketplaceOrderParties(viewerPubky, subject.id))?.sellerPubky ?? null;
    } else if (subject.kind === 'offer') {
      const offers = await CommerceApplication.getMarketplaceOffers(viewerPubky);
      sellerPubky = offers.find(({ id }) => id === subject.id)?.sellerPubky ?? null;
    }
    if (isSaleSubject(subject, viewerPubky, () => sellerPubky)) StoreSellerGate.assertCanSellHere(viewerPubky);
  }

  private static async withPending<T>(entityId: string, operation: () => Promise<T>): Promise<T> {
    const store = useCommerceStore.getState();
    store.setEntityPending(entityId, true);
    try {
      return await operation();
    } finally {
      useCommerceStore.getState().setEntityPending(entityId, false);
    }
  }
}
