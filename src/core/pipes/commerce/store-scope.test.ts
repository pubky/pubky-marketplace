import { describe, expect, it } from 'vitest';
import {
  isSellerInStore,
  scopeListingRowsToStore,
  scopeNotificationsToStore,
  scopeSellerRowsToStore,
  sellerOfListingCompositeId,
} from './store-scope';

const STORE_SELLER = 's'.repeat(52);
const OTHER_SELLER = 'o'.repeat(52);
const BUYER = 'b'.repeat(52);

describe('sellerOfListingCompositeId', () => {
  it('reads the seller part of a composite listing id', () => {
    expect(sellerOfListingCompositeId(`${STORE_SELLER}:listing-1`)).toBe(STORE_SELLER);
    expect(sellerOfListingCompositeId('no-seller')).toBeNull();
    expect(sellerOfListingCompositeId(':listing-1')).toBeNull();
  });
});

describe('isSellerInStore', () => {
  it('allows any seller outside store mode, only the claimed seller in a store, and fails closed unclaimed/unavailable', () => {
    expect(isSellerInStore(OTHER_SELLER, { kind: 'off' })).toBe(true);
    expect(isSellerInStore(STORE_SELLER, STORE_SELLER)).toBe(true);
    expect(isSellerInStore(OTHER_SELLER, STORE_SELLER)).toBe(false);
    expect(isSellerInStore(STORE_SELLER, { kind: 'unclaimed', claimMode: true })).toBe(false);
    expect(isSellerInStore(STORE_SELLER, { kind: 'unavailable', claimMode: true })).toBe(false);
  });
});

describe('scopeListingRowsToStore', () => {
  const rows = [
    { id: 'a', listing_id: `${STORE_SELLER}:1` },
    { id: 'b', listing_id: `${OTHER_SELLER}:2` },
    { id: 'c', listing_id: 'malformed' },
  ];

  it('keeps only the store seller rows in a store', () => {
    expect(scopeListingRowsToStore(rows, STORE_SELLER).map((row) => row.id)).toEqual(['a']);
  });

  it('keeps every row outside store mode', () => {
    expect(scopeListingRowsToStore(rows, null)).toBe(rows);
    expect(scopeListingRowsToStore(rows, { kind: 'off' })).toBe(rows);
  });

  it('fails closed when claim mode is unclaimed or unavailable, and filters once claimed', () => {
    expect(scopeListingRowsToStore(rows, { kind: 'unclaimed', claimMode: true })).toEqual([]);
    expect(scopeListingRowsToStore(rows, { kind: 'unavailable', claimMode: true })).toEqual([]);
    expect(
      scopeListingRowsToStore(rows, { kind: 'claimed', seller: STORE_SELLER, source: 'claim', claimMode: true }).map(
        (row) => row.id,
      ),
    ).toEqual(['a']);
  });
});

describe('scopeSellerRowsToStore', () => {
  const rows = [
    { id: 'a', sellerPubky: STORE_SELLER },
    { id: 'b', sellerPubky: OTHER_SELLER },
  ];

  it('keeps only rows sold by the store seller in a store', () => {
    expect(scopeSellerRowsToStore(rows, STORE_SELLER).map((row) => row.id)).toEqual(['a']);
  });

  it('keeps every row outside store mode', () => {
    expect(scopeSellerRowsToStore(rows, null)).toBe(rows);
    expect(scopeSellerRowsToStore(rows, { kind: 'off' })).toBe(rows);
  });

  it('fails closed when claim mode is unclaimed or unavailable, and filters once claimed', () => {
    expect(scopeSellerRowsToStore(rows, { kind: 'unclaimed', claimMode: true })).toEqual([]);
    expect(scopeSellerRowsToStore(rows, { kind: 'unavailable', claimMode: true })).toEqual([]);
    expect(
      scopeSellerRowsToStore(rows, { kind: 'claimed', seller: STORE_SELLER, source: 'claim', claimMode: true }).map(
        (row) => row.id,
      ),
    ).toEqual(['a']);
  });
});

describe('scopeNotificationsToStore', () => {
  const context = {
    orders: [
      { id: 'order-store', sellerPubky: STORE_SELLER },
      { id: 'order-other', sellerPubky: OTHER_SELLER },
    ],
    offers: [
      { id: 'offer-store', sellerPubky: STORE_SELLER },
      { id: 'offer-other', sellerPubky: OTHER_SELLER },
    ],
    paymentSellers: new Map([
      ['pay-store', STORE_SELLER],
      ['pay-other', OTHER_SELLER],
    ]),
  };
  const row = (id: string, aggregateId: string, actorPubky = 'system', recipientPubky = BUYER) => ({
    id,
    aggregateId,
    actorPubky,
    recipientPubky,
  });

  it('keeps notifications about the store seller listings, drops, orders, offers, payments, and conversations', () => {
    const notifications = [
      row('order-store', 'order:order-store'),
      row('order-other', 'order:order-other'),
      row('order-unknown', 'order:missing'),
      row('offer-store', 'offer:offer-store'),
      row('offer-other', 'offer:offer-other'),
      row('payment-store', 'payment:pay-store'),
      row('payment-other', 'payment:pay-other'),
      row('payment-unknown', 'payment:missing'),
      row('listing-store', `listing:${STORE_SELLER}_1`),
      row('listing-store-colon', `listing:${STORE_SELLER}:1`),
      row('listing-other', `listing:${OTHER_SELLER}_1`),
      row('drop-store', `drop:${STORE_SELLER}_d1`),
      row('drop-other', `drop:${OTHER_SELLER}_d1`),
      row('conv-store', `conversation:${STORE_SELLER}_${BUYER}_l1`, BUYER, STORE_SELLER),
      row('conv-store-colon', `conversation:${STORE_SELLER}:${BUYER}:l1`, BUYER, STORE_SELLER),
      row('conv-other', `conversation:${OTHER_SELLER}_${STORE_SELLER}_l1`, OTHER_SELLER, STORE_SELLER),
      row('conv-malformed', 'conversation:1', OTHER_SELLER, STORE_SELLER),
    ];

    expect(scopeNotificationsToStore(notifications, STORE_SELLER, context).map(({ id }) => id)).toEqual([
      'order-store',
      'offer-store',
      'payment-store',
      'listing-store',
      'listing-store-colon',
      'drop-store',
      'conv-store',
      'conv-store-colon',
    ]);
  });

  it('keeps review moderation notifications only when the target review subject resolves to the store seller', () => {
    const reviewStoreUri = `pubky://${BUYER}/pub/pubky.app/marketplace/v1/reviews/r1`;
    const reviewOtherUri = `pubky://${BUYER}/pub/pubky.app/marketplace/v1/reviews/r2`;
    const reviewMissingUri = `pubky://${BUYER}/pub/pubky.app/marketplace/v1/reviews/r3`;
    const notifications = [
      {
        id: 'mod-store',
        type: 'moderation_decision',
        aggregateId: 'moderation:1',
        recipientPubky: STORE_SELLER,
        moderationDecision: { restriction: 'review_text_hidden', targetUri: reviewStoreUri },
      },
      {
        id: 'mod-other',
        type: 'moderation_decision',
        aggregateId: 'moderation:2',
        recipientPubky: STORE_SELLER,
        moderationDecision: { restriction: 'review_excluded', targetUri: reviewOtherUri },
      },
      {
        id: 'mod-unresolvable',
        type: 'moderation_decision',
        aggregateId: 'moderation:3',
        recipientPubky: STORE_SELLER,
        moderationDecision: { restriction: 'review_text_hidden', targetUri: reviewMissingUri },
      },
      {
        id: 'mod-no-decision',
        type: 'moderation_decision',
        aggregateId: 'moderation:4',
        recipientPubky: STORE_SELLER,
      },
    ];
    expect(
      scopeNotificationsToStore(notifications, STORE_SELLER, {
        orderSellers: new Map(),
        offerSellers: new Map(),
        reviewSubjects: new Map([
          [reviewStoreUri, STORE_SELLER],
          [reviewOtherUri, OTHER_SELLER],
        ]),
      }).map(({ id }) => id),
    ).toEqual(['mod-store']);
  });

  it('fails closed on checkout, unknown, and foreign seller-addressed notifications even when recipient is the store seller', () => {
    const notifications = [
      row('checkout-foreign', 'checkout:chk-other', 'system', STORE_SELLER),
      row('payment-unmapped', 'payment:pay-unknown', 'system', STORE_SELLER),
      row('conv-foreign-seller', `conversation:${OTHER_SELLER}_${STORE_SELLER}_item`, OTHER_SELLER, STORE_SELLER),
      row('actor-is-store-unknown', 'unknown:1', STORE_SELLER, OTHER_SELLER),
      { id: 'unrecognized', recipientPubky: STORE_SELLER },
    ];

    expect(scopeNotificationsToStore(notifications, STORE_SELLER, context)).toEqual([]);
  });

  it('fails closed when claim mode is unclaimed or unavailable, and keeps every notification outside store mode', () => {
    const notifications = [
      row('order-store', 'order:order-store', STORE_SELLER, STORE_SELLER),
      row('order-other', 'order:order-other'),
      { id: 'unrecognized' },
    ];
    expect(scopeNotificationsToStore(notifications, { kind: 'unclaimed', claimMode: true }, context)).toEqual([]);
    expect(scopeNotificationsToStore(notifications, { kind: 'unavailable', claimMode: true }, context)).toEqual([]);
    expect(
      scopeNotificationsToStore(
        notifications,
        { kind: 'claimed', seller: STORE_SELLER, source: 'claim', claimMode: true },
        context,
      ).map(({ id }) => id),
    ).toEqual(['order-store']);
    expect(scopeNotificationsToStore(notifications, null, context)).toBe(notifications);
    expect(scopeNotificationsToStore(notifications, { kind: 'off' }, context)).toBe(notifications);
  });
});
