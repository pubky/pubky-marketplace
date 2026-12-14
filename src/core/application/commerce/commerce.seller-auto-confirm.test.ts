import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELLER_AUTO_CONFIRM_REASON } from '@/libs/commerce/seller-auto-confirm';
import { MarketplaceGatewayService } from '@/services/marketplace/marketplace';
import { createOrderFixture } from '@/test/fixtures/commerce/orders';
import { CommerceApplication } from './commerce';

const SELLER = 's'.repeat(52);

const bitcoin = createOrderFixture('pending_payment', {
  id: '00000000-0000-4000-8000-000000000001',
  sellerPubky: SELLER,
  paymentMethod: 'paykit',
  paymentConfirmation: 'seller',
  paykitRequestState: 'awaiting_seller_confirmation',
});
const paypal = createOrderFixture('pending_payment', {
  id: '00000000-0000-4000-8000-000000000002',
  sellerPubky: SELLER,
  paymentMethod: 'paypal',
  paymentConfirmation: 'seller',
  gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
});
const short = createOrderFixture('pending_payment', {
  id: '00000000-0000-4000-8000-000000000003',
  sellerPubky: SELLER,
  paymentMethod: 'paykit',
  paymentConfirmation: 'seller',
  paykitRequestState: 'awaiting_seller_confirmation',
});
const unrelated = createOrderFixture('paid', { id: '00000000-0000-4000-8000-000000000004', sellerPubky: SELLER });

const live = new AbortController().signal;

describe('CommerceApplication.autoConfirmSellerPayments', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function stubService() {
    vi.spyOn(MarketplaceGatewayService, 'getOrderList').mockResolvedValue({
      orders: [bitcoin, paypal, short, unrelated],
      parseErrors: [],
    });
    const full = new Map([
      [bitcoin.id, { ...bitcoin, paykitObservation: { amountMatched: true, disappeared: false } }],
      [paypal.id, paypal],
      [short.id, { ...short, paykitObservation: { amountMatched: false } }],
    ]);
    const getOrder = vi
      .spyOn(MarketplaceGatewayService, 'getOrder')
      .mockImplementation(async (_actor, orderId) => full.get(orderId) ?? null);
    const confirmPaykit = vi
      .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
      .mockResolvedValue({ order: null, confirmation: {} as never });
    const confirmPaypal = vi.spyOn(MarketplaceGatewayService, 'confirmFiatReceived').mockResolvedValue(paypal);
    return { getOrder, confirmPaykit, confirmPaypal };
  }

  it('confirms, as the seller, each matching payment on its own rail and leaves the rest', async () => {
    const { getOrder, confirmPaykit, confirmPaypal } = stubService();

    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live)).resolves.toEqual([
      bitcoin.id,
      paypal.id,
    ]);
    expect(getOrder).toHaveBeenCalledTimes(3);
    expect(getOrder).not.toHaveBeenCalledWith(SELLER, unrelated.id);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).toHaveBeenCalledWith(SELLER, bitcoin.id, SELLER_AUTO_CONFIRM_REASON, false, { signal: live });
    expect(confirmPaypal).toHaveBeenCalledTimes(1);
    expect(confirmPaypal).toHaveBeenCalledWith(SELLER, paypal.id, false, { signal: live });
  });

  it('releases a digital purchase in the same confirmation', async () => {
    const { confirmPaykit } = stubService();
    vi.spyOn(MarketplaceGatewayService, 'getOrderList').mockResolvedValue({ orders: [bitcoin], parseErrors: [] });
    vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue({
      ...bitcoin,
      fulfillment: 'digital',
      lines: bitcoin.lines.map((line) => ({ ...line, fulfillment: 'digital' as const, digitalKind: 'text' as const })),
      paykitObservation: { amountMatched: true },
    });

    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live)).resolves.toEqual([
      bitcoin.id,
    ]);
    expect(confirmPaykit).toHaveBeenCalledWith(SELLER, bitcoin.id, SELLER_AUTO_CONFIRM_REASON, true, { signal: live });
  });

  it('keeps going past a confirmation the service refuses', async () => {
    const { confirmPaykit, confirmPaypal } = stubService();
    confirmPaykit.mockRejectedValueOnce(new Error('order_not_awaiting_confirmation'));

    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live)).resolves.toEqual([paypal.id]);
    expect(confirmPaypal).toHaveBeenCalledTimes(1);
  });

  it('confirms nothing more once the seller turns the setting off mid-pass', async () => {
    const { confirmPaykit, confirmPaypal } = stubService();
    let enabled = true;
    confirmPaykit.mockImplementationOnce(async () => {
      enabled = false;
      return { order: null, confirmation: {} as never };
    });

    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => enabled, live)).resolves.toEqual([
      bitcoin.id,
    ]);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);
    expect(confirmPaypal).not.toHaveBeenCalled();
  });

  it('ends the pass once its signal aborts, even while a confirmation never answers', async () => {
    const { confirmPaykit, confirmPaypal } = stubService();
    const pass = new AbortController();
    confirmPaykit.mockImplementationOnce(
      (_actor, _orderId, _reason, _releaseDigital, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );

    const result = CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, pass.signal);
    await vi.waitFor(() => expect(confirmPaykit).toHaveBeenCalledTimes(1));
    pass.abort();

    await expect(result).resolves.toEqual([]);
    expect(confirmPaypal).not.toHaveBeenCalled();
  });

  it('reports whether any open seller-confirmed orders remain at the end of a pass', async () => {
    const summary = vi.fn();
    stubService();
    // `short` stays unconfirmed while `bitcoin` and `paypal` confirm -> remaining seller-confirmed order exists.
    await CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live, summary);
    expect(summary).toHaveBeenLastCalledWith({ checkedOrders: true, hasRemainingSellerConfirmed: true });

    // Once only `bitcoin` (which confirms) and `unrelated` (already paid) exist -> zero remaining.
    vi.spyOn(MarketplaceGatewayService, 'getOrderList').mockResolvedValue({
      orders: [bitcoin, unrelated],
      parseErrors: [],
    });
    await CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live, summary);
    expect(summary).toHaveBeenLastCalledWith({ checkedOrders: true, hasRemainingSellerConfirmed: false });

    // Non-empty parseErrors keep hasRemainingSellerConfirmed true even when zero parsed seller-confirmed rows remain,
    // while still confirming any valid parsed row on that same pass.
    const malformedRowError = {
      kind: 'parse_error' as const,
      index: 0,
      orderId: '00000000-0000-4000-8000-000000000099',
      issues: [{ path: 'orders[0].state', message: 'invalid' }],
    };
    vi.spyOn(MarketplaceGatewayService, 'getOrderList').mockResolvedValue({
      orders: [],
      parseErrors: [malformedRowError],
    });
    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live, summary)).resolves.toEqual([]);
    expect(summary).toHaveBeenLastCalledWith({ checkedOrders: true, hasRemainingSellerConfirmed: true });

    vi.spyOn(MarketplaceGatewayService, 'getOrderList').mockResolvedValue({
      orders: [bitcoin],
      parseErrors: [malformedRowError],
    });
    await expect(CommerceApplication.autoConfirmSellerPayments(SELLER, () => true, live, summary)).resolves.toEqual([
      bitcoin.id,
    ]);
    expect(summary).toHaveBeenLastCalledWith({ checkedOrders: true, hasRemainingSellerConfirmed: true });
  });
});
