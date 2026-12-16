import type { SellerPaymentBadge } from '@/libs/commerce/payment-badges';
import type { PaymentMethodFilter } from '@/libs/commerce/payment-method-filter';

export type CommerceSaleFormatFilter = 'all' | 'fixed_price' | 'auction' | 'drops';

/**
 * Public facts about the marketplace transaction-service session, set by the
 * controller when a signer-approved session is established. Deliberately
 * NEVER contains the bearer token — that lives only inside
 * `MarketplaceSessionService`'s private field. This mirror exists so
 * durable-mode surfaces can re-render (and refetch) the moment a session is
 * connected, and it is cleared with the rest of the store on sign-out.
 */
export interface CommerceMarketplaceSession {
  pubky: string;
  capabilities: string;
  expiresAt: string;
  issuedAt: string;
}
/**
 * Cross-device watchlist sync state for UI surfaces, written by the
 * controller after each sync round. `idle` = no sync attempted yet (or not
 * applicable: sandbox mode, signed out); `needs_reauth` = the session's grant
 * cannot write `/priv/pubky.app/` (legacy approval) OR an actual write was
 * refused with 401/403 — the honest "re-approve to enable sync" state;
 * `needs_marketplace_approval` = the marketplace refused to release the data
 * key to the current purchase session, so the fix is a marketplace session
 * approval, whichever signer the user signed in with;
 * `unavailable` = the marketplace cannot release the data key that encrypts
 * the synced copy right now, so nothing was written.
 */
export type CommerceWatchlistSyncUiStatus =
  | 'idle'
  | 'synced'
  | 'needs_reauth'
  | 'needs_marketplace_approval'
  | 'unavailable'
  | 'unsupported'
  | 'error';

/**
 * Portable order-receipt publication state for UI surfaces, written by the
 * controller after each publication pass. `idle` = no pass ran yet (or not
 * applicable: sandbox mode, signed out); `published` = every eligible paid
 * order's receipt is confirmed on the owner's homeserver; `needs_reauth` =
 * the session's grant cannot write `/priv/pubky.app/` (a bridged or legacy
 * approval) OR the private read/write was refused with 401/403 — the honest
 * "reconnect to save it" state; `needs_marketplace_approval` = the
 * marketplace refused to release the data key to the current purchase
 * session; `unavailable` = this deployment issued no attestation, or a
 * transient failure left a receipt unpublished (it retries on the next
 * orders-surface load).
 */
export type CommerceReceiptPublicationUiStatus =
  | 'idle'
  | 'published'
  | 'needs_reauth'
  | 'needs_marketplace_approval'
  | 'unavailable';

export type CommerceConditionFilter = 'new' | 'like_new' | 'excellent' | 'good' | 'fair' | 'for_parts';
export type CommerceSort = 'newest' | 'price_low' | 'price_high' | 'ending_soon';
export type CommerceLayout = 'grid' | 'list';

export interface CommerceState {
  query: string;
  categoryId: string | null;
  /**
   * Active attribute facet filters (attribute key -> stored value), scoped
   * to the current category — changing or clearing the category clears them.
   */
  attributeFilters: Record<string, string>;
  saleFormat: CommerceSaleFormatFilter;
  conditions: CommerceConditionFilter[];
  minimumPriceMinor: number | null;
  maximumPriceMinor: number | null;
  /** Seller-declared item location filter: ISO-3166-1 alpha-2, null = anywhere. */
  countryCode: string | null;
  /** Only listings from sellers who accept this rail; null = any. */
  paymentMethod: PaymentMethodFilter | null;
  sort: CommerceSort;
  layout: CommerceLayout;
  selectedListingId: string | null;
  pendingEntityIds: string[];
  marketplaceSession: CommerceMarketplaceSession | null;
  /** True while `CommerceController.ensureMarketplaceSessionFromGrant` is in flight. Memory only. */
  isRestoringMarketplaceSession: boolean;
  inventorySession: CommerceMarketplaceSession | null;
  watchlistSyncStatus: CommerceWatchlistSyncUiStatus;
  receiptsPublicationStatus: CommerceReceiptPublicationUiStatus;
  /**
   * The payment badges last resolved per seller this session, written by the
   * controller. Memory only: it lets a degraded Paykit read hold a badge
   * instead of flickering it off (see `resolveSellerPaymentBadges`).
   */
  sellerPaymentBadges: Record<string, SellerPaymentBadge[]>;
  /**
   * The seller set last read per payment method this session, written by the
   * controller. Memory only: the filter shows it while a fresh read is in flight.
   */
  paymentMethodSellers: Partial<Record<PaymentMethodFilter, string[]>>;
  /**
   * Per composite listing id, a counter the controller bumps when something
   * this session observed (an order moving, the listing's own projection
   * changing) can have changed whether the listing is still for sale. A
   * listing card re-reads its availability when its counter moves. Memory only.
   */
  listingCardRefresh: Record<string, number>;
}

export interface CommerceActions {
  setQuery: (query: string) => void;
  setCategoryId: (categoryId: string | null) => void;
  setAttributeFilter: (key: string, value: string | null) => void;
  setSaleFormat: (saleFormat: CommerceSaleFormatFilter) => void;
  setConditions: (conditions: CommerceConditionFilter[]) => void;
  setPriceRange: (minimumPriceMinor: number | null, maximumPriceMinor: number | null) => void;
  setCountryCode: (countryCode: string | null) => void;
  setPaymentMethod: (paymentMethod: PaymentMethodFilter | null) => void;
  setSort: (sort: CommerceSort) => void;
  setLayout: (layout: CommerceLayout) => void;
  setSelectedListingId: (listingId: string | null) => void;
  setEntityPending: (entityId: string, isPending: boolean) => void;
  setMarketplaceSession: (session: CommerceMarketplaceSession | null) => void;
  setIsRestoringMarketplaceSession: (isRestoring: boolean) => void;
  setInventorySession: (session: CommerceMarketplaceSession | null) => void;
  setWatchlistSyncStatus: (watchlistSyncStatus: CommerceWatchlistSyncUiStatus) => void;
  setReceiptsPublicationStatus: (receiptsPublicationStatus: CommerceReceiptPublicationUiStatus) => void;
  setSellerPaymentBadges: (sellerPubky: string, badges: SellerPaymentBadge[]) => void;
  setPaymentMethodSellers: (method: PaymentMethodFilter, sellers: string[]) => void;
  refreshListingCards: (compositeListingIds: readonly string[]) => void;
  resetFilters: () => void;
  reset: () => void;
}

export type CommerceStore = CommerceState & CommerceActions;

export const commerceInitialState: CommerceState = {
  query: '',
  categoryId: null,
  attributeFilters: {},
  saleFormat: 'all',
  conditions: [],
  minimumPriceMinor: null,
  maximumPriceMinor: null,
  countryCode: null,
  paymentMethod: null,
  sort: 'newest',
  layout: 'grid',
  selectedListingId: null,
  pendingEntityIds: [],
  marketplaceSession: null,
  isRestoringMarketplaceSession: false,
  inventorySession: null,
  watchlistSyncStatus: 'idle',
  receiptsPublicationStatus: 'idle',
  sellerPaymentBadges: {},
  paymentMethodSellers: {},
  listingCardRefresh: {},
};

export enum CommerceActionTypes {
  SET_QUERY = 'SET_QUERY',
  SET_CATEGORY = 'SET_CATEGORY',
  SET_ATTRIBUTE_FILTER = 'SET_ATTRIBUTE_FILTER',
  SET_SALE_FORMAT = 'SET_SALE_FORMAT',
  SET_CONDITIONS = 'SET_CONDITIONS',
  SET_PRICE_RANGE = 'SET_PRICE_RANGE',
  SET_COUNTRY = 'SET_COUNTRY',
  SET_PAYMENT_METHOD = 'SET_PAYMENT_METHOD',
  SET_SORT = 'SET_SORT',
  SET_LAYOUT = 'SET_LAYOUT',
  SET_SELECTED_LISTING = 'SET_SELECTED_LISTING',
  SET_ENTITY_PENDING = 'SET_ENTITY_PENDING',
  SET_MARKETPLACE_SESSION = 'SET_MARKETPLACE_SESSION',
  SET_IS_RESTORING_MARKETPLACE_SESSION = 'SET_IS_RESTORING_MARKETPLACE_SESSION',
  SET_INVENTORY_SESSION = 'SET_INVENTORY_SESSION',
  SET_WATCHLIST_SYNC_STATUS = 'SET_WATCHLIST_SYNC_STATUS',
  SET_RECEIPTS_PUBLICATION_STATUS = 'SET_RECEIPTS_PUBLICATION_STATUS',
  SET_SELLER_PAYMENT_BADGES = 'SET_SELLER_PAYMENT_BADGES',
  SET_PAYMENT_METHOD_SELLERS = 'SET_PAYMENT_METHOD_SELLERS',
  REFRESH_LISTING_CARDS = 'REFRESH_LISTING_CARDS',
  RESET_FILTERS = 'RESET_FILTERS',
  RESET = 'RESET',
}
