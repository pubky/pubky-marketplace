import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceApplication } from '@/application/commerce/commerce';
import { useAuthStore } from '@/stores/auth/auth.store';
import { COMMERCE_FIXTURE_BUYER, COMMERCE_FIXTURE_SELLER } from '@/test/fixtures/commerce/commerce';
import { setStoreSeller, setStoreState } from '@/test-utils/store-mode';
import { CommerceController } from './commerce';

const BUYER = COMMERCE_FIXTURE_BUYER;
const STORE_SELLER = COMMERCE_FIXTURE_SELLER;
const OTHER_SELLER = 'o'.repeat(52);

const listingRow = (id: string, seller: string) => ({ id, owner_id: BUYER, listing_id: `${seller}:${id}` });

describe('CommerceController lists in a store', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: BUYER });
    vi.spyOn(CommerceApplication, 'getCartItems').mockResolvedValue([
      listingRow('cart-store', STORE_SELLER),
      listingRow('cart-other', OTHER_SELLER),
    ] as never);
    vi.spyOn(CommerceApplication, 'getFavorites').mockResolvedValue([
      listingRow('fav-store', STORE_SELLER),
      listingRow('fav-other', OTHER_SELLER),
    ] as never);
    vi.spyOn(CommerceApplication, 'isFavorite').mockResolvedValue(true);
    vi.spyOn(CommerceApplication, 'getWatchAlerts').mockResolvedValue([
      listingRow('alert-store', STORE_SELLER),
      listingRow('alert-other', OTHER_SELLER),
    ] as never);
    vi.spyOn(CommerceApplication, 'getWatchSnapshots').mockResolvedValue([
      listingRow('snap-store', STORE_SELLER),
      listingRow('snap-other', OTHER_SELLER),
    ] as never);
    vi.spyOn(CommerceApplication, 'getMarketplaceOrders').mockResolvedValue([
      { id: 'order-store', sellerPubky: STORE_SELLER, buyerPubky: BUYER, paymentId: 'pay-store', lines: [] },
      { id: 'order-other', sellerPubky: OTHER_SELLER, buyerPubky: BUYER, paymentId: 'pay-other', lines: [] },
    ] as never);
    vi.spyOn(CommerceApplication, 'getMarketplaceOrder').mockImplementation(
      async (_actor, id) =>
        ({
          id,
          sellerPubky: id === 'order-store' ? STORE_SELLER : OTHER_SELLER,
          buyerPubky: BUYER,
          lines: [],
        }) as never,
    );
    vi.spyOn(CommerceApplication, 'getMarketplacePayment').mockImplementation(
      async (_actor, id) => ({ id, sellerPubky: id === 'payment-store' ? STORE_SELLER : OTHER_SELLER }) as never,
    );
    vi.spyOn(CommerceApplication, 'getMarketplaceReceipt').mockImplementation(
      async (_actor, id) => ({ id, issuerPubky: id === 'receipt-store' ? STORE_SELLER : OTHER_SELLER }) as never,
    );
    vi.spyOn(CommerceApplication, 'getMarketplaceConversations').mockResolvedValue([
      { id: 'conv-store', sellerPubky: STORE_SELLER },
      { id: 'conv-other', sellerPubky: OTHER_SELLER },
    ] as never);
    vi.spyOn(CommerceApplication, 'getMarketplaceOffers').mockResolvedValue([
      { id: 'offer-store', sellerPubky: STORE_SELLER },
      { id: 'offer-other', sellerPubky: OTHER_SELLER },
    ] as never);
    vi.spyOn(CommerceApplication, 'getMarketplaceNotifications').mockResolvedValue([
      { id: 'n-order-store', aggregateId: 'order:order-store', actorPubky: STORE_SELLER, recipientPubky: BUYER },
      { id: 'n-order-other', aggregateId: 'order:order-other', actorPubky: OTHER_SELLER, recipientPubky: BUYER },
      { id: 'n-offer-other', aggregateId: 'offer:offer-other', actorPubky: OTHER_SELLER, recipientPubky: BUYER },
    ] as never);
    vi.spyOn(CommerceApplication, 'getOwnReviews').mockResolvedValue([
      { id: 'rev-store', record: { role: 'buyer_reviewing_seller', listingOwnerPubky: STORE_SELLER, listingId: 'l1' } },
      { id: 'rev-other', record: { role: 'buyer_reviewing_seller', listingOwnerPubky: OTHER_SELLER, listingId: 'l2' } },
    ] as never);
    vi.spyOn(CommerceApplication, 'getAwaitingReleaseReviews').mockResolvedValue([
      {
        orderId: 'order-store',
        reviewerRole: 'buyer',
        items: [{ listingOwnerPubky: STORE_SELLER, listingId: 'l1' }],
      },
      {
        orderId: 'order-other',
        reviewerRole: 'buyer',
        items: [{ listingOwnerPubky: OTHER_SELLER, listingId: 'l2' }],
      },
    ] as never);
  });

  afterEach(() => {
    setStoreState(undefined);
    setStoreSeller(undefined);
    useAuthStore.setState({ currentUserPubky: null });
    vi.restoreAllMocks();
  });

  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

  it('shows only the store seller as counterparty', async () => {
    setStoreSeller(STORE_SELLER);

    expect(ids(await CommerceController.getCartItems())).toEqual(['cart-store']);
    expect(ids(await CommerceController.getFavorites())).toEqual(['fav-store']);
    expect(await CommerceController.isFavorite(`${STORE_SELLER}:fav-store`)).toBe(true);
    expect(await CommerceController.isFavorite(`${OTHER_SELLER}:fav-other`)).toBe(false);
    expect(ids(await CommerceController.getWatchAlerts())).toEqual(['alert-store']);
    expect(ids(await CommerceController.getWatchSnapshots())).toEqual(['snap-store']);
    expect(ids(await CommerceController.getMarketplaceOrders())).toEqual(['order-store']);
    expect((await CommerceController.getMarketplaceOrder('order-store'))?.id).toBe('order-store');
    expect(await CommerceController.getMarketplaceOrder('order-other')).toBeNull();
    expect((await CommerceController.getMarketplacePayment('payment-store'))?.id).toBe('payment-store');
    expect(await CommerceController.getMarketplacePayment('payment-other')).toBeNull();
    expect((await CommerceController.getMarketplaceReceipt('receipt-store'))?.id).toBe('receipt-store');
    expect(await CommerceController.getMarketplaceReceipt('receipt-other')).toBeNull();
    expect(ids(await CommerceController.getMarketplaceConversations())).toEqual(['conv-store']);
    expect(ids(await CommerceController.getMarketplaceOffers())).toEqual(['offer-store']);
    expect(ids(await CommerceController.getMarketplaceNotifications())).toEqual(['n-order-store']);
    expect(ids(await CommerceController.getOwnMarketplaceReviews())).toEqual(['rev-store']);
    expect((await CommerceController.getAwaitingReleaseOwnMarketplaceReviews()).map((r) => r.orderId)).toEqual([
      'order-store',
    ]);
  });

  it('drops foreign seller-addressed notifications and reviews when signed in as the store seller', async () => {
    setStoreSeller(STORE_SELLER);
    useAuthStore.setState({ currentUserPubky: STORE_SELLER });
    vi.mocked(CommerceApplication.getMarketplaceNotifications).mockResolvedValue([
      { id: 'n-order-store', aggregateId: 'order:order-store', actorPubky: BUYER, recipientPubky: STORE_SELLER },
      { id: 'n-pay-store', aggregateId: 'payment:pay-store', actorPubky: 'system', recipientPubky: STORE_SELLER },
      { id: 'n-pay-other', aggregateId: 'payment:pay-other', actorPubky: 'system', recipientPubky: STORE_SELLER },
      {
        id: 'n-conv-store',
        aggregateId: `conversation:${STORE_SELLER}_${BUYER}_l1`,
        actorPubky: BUYER,
        recipientPubky: STORE_SELLER,
      },
      {
        id: 'n-conv-foreign',
        aggregateId: `conversation:${OTHER_SELLER}_${STORE_SELLER}_l9`,
        actorPubky: OTHER_SELLER,
        recipientPubky: STORE_SELLER,
      },
      {
        id: 'n-checkout-foreign',
        aggregateId: 'checkout:chk-other',
        actorPubky: 'system',
        recipientPubky: STORE_SELLER,
      },
      {
        id: 'n-mod-unresolvable',
        type: 'moderation_decision',
        aggregateId: 'moderation:9',
        actorPubky: 'system',
        recipientPubky: STORE_SELLER,
      },
    ] as never);

    expect(ids(await CommerceController.getMarketplaceNotifications())).toEqual([
      'n-order-store',
      'n-pay-store',
      'n-conv-store',
    ]);
    expect(ids(await CommerceController.getOwnMarketplaceReviews())).toEqual(['rev-store']);
    expect((await CommerceController.getAwaitingReleaseOwnMarketplaceReviews()).map((r) => r.orderId)).toEqual([
      'order-store',
    ]);
  });

  it('fails closed on notifications and own reviews when claim mode is unclaimed or unavailable', async () => {
    for (const state of [
      { kind: 'unclaimed', claimMode: true } as const,
      { kind: 'unavailable', claimMode: true } as const,
    ]) {
      setStoreState(state);
      expect(await CommerceController.getMarketplaceNotifications()).toEqual([]);
      expect(await CommerceController.getOwnMarketplaceReviews()).toEqual([]);
      expect(await CommerceController.getAwaitingReleaseOwnMarketplaceReviews()).toEqual([]);
    }
  });

  it('shows every seller outside store mode, without fetching orders for notifications', async () => {
    expect(ids(await CommerceController.getCartItems())).toEqual(['cart-store', 'cart-other']);
    expect(ids(await CommerceController.getFavorites())).toEqual(['fav-store', 'fav-other']);
    expect(await CommerceController.isFavorite(`${OTHER_SELLER}:fav-other`)).toBe(true);
    expect(ids(await CommerceController.getMarketplaceConversations())).toEqual(['conv-store', 'conv-other']);
    expect(ids(await CommerceController.getMarketplaceOffers())).toEqual(['offer-store', 'offer-other']);
    expect((await CommerceController.getMarketplaceOrder('order-other'))?.id).toBe('order-other');
    expect(await CommerceController.getMarketplaceNotifications()).toHaveLength(3);
    expect(ids(await CommerceController.getOwnMarketplaceReviews())).toEqual(['rev-store', 'rev-other']);
    expect((await CommerceController.getAwaitingReleaseOwnMarketplaceReviews()).map((r) => r.orderId)).toEqual([
      'order-store',
      'order-other',
    ]);
    expect(CommerceApplication.getMarketplaceOrders).not.toHaveBeenCalled();
  });
});
