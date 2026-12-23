import type { BitcoinText } from '@/libs/commerce/bitcoin-buyer-status';
import type { CommerceFlowContext } from '@/libs/commerce/flow-copy';
import { PAYMENT_ASSETS, type PaymentAsset } from '@/libs/commerce/payment-options';
import type { MarketplaceHealth } from '@/libs/commerce/pickup';

/**
 * One Paykit checkout entry ("Bitcoin via Bitkit") carries every asset the seller accepts;
 * the buyer picks Bitcoin or USDT in Bitkit. The order therefore binds the
 * method `paykit`, and the rail is known only from the OBSERVED asset
 * (`paymentAsset`, null until the service sees a payment). Orders placed
 * before the single bind carry `bitcoin` or `usdt` as the method and keep
 * rendering through the same helpers.
 *
 * Every rail-keyed copy table (`bitcoin-buyer-status.ts`, `usdt-buyer-status.ts`,
 * the refund and review copy) is reached through `observedPaymentRail`; nothing
 * here duplicates one.
 */

/** The rail a Paykit payment settled on. */
export type PaymentRail = 'bitcoin' | 'usdt';

type RailOrder = {
  paymentMethod?: string | null;
  paymentAsset?: string | null;
};

export const PAYKIT_PAYMENT_METHOD = 'paykit';

/**
 * The rail the buyer actually paid on: the observed `paymentAsset`, else the
 * legacy method label of an order placed before the single bind. Null for a
 * `paykit` order nothing has been paid on yet, and for PayPal and unbound
 * orders.
 */
export function observedPaymentRail(order: RailOrder): PaymentRail | null {
  if (order.paymentAsset === 'USDT') return 'usdt';
  if (order.paymentAsset === 'BTC') return 'bitcoin';
  if (order.paymentMethod === 'usdt') return 'usdt';
  if (order.paymentMethod === 'bitcoin') return 'bitcoin';
  return null;
}

/**
 * A provider lifecycle error can enter review and time out without a transfer.
 * Its request state can already be "confirmed". Only use independent payment
 * evidence when deciding whether to show refund instructions for that review,
 * and for one whose reason this version does not know.
 */
export function isUnverifiedUpstreamPayment(
  order: {
    paymentMethod?: string | null;
    paymentAsset?: string | null;
    paymentAmountMinor?: number | null;
    receiptId?: string | null;
    externalRefund?: unknown;
    paymentFinality?: string | null;
  },
  payment:
    | {
        state?: string | null;
        reviewReason?: string | null;
        resolutionOutcome?: string | null;
        confirmations?: number | null;
      }
    | null
    | undefined,
): boolean {
  if (payment?.reviewReason !== 'upstream_inconsistent' && payment?.reviewReason !== 'unknown') return false;
  const closedWithoutPayment = payment.state === 'expired' && payment.resolutionOutcome === 'abandoned';
  if (payment.state !== 'manual_review' && !closedWithoutPayment) return false;
  if (order.receiptId || order.externalRefund) return false;

  if (observedPaymentRail(order) === 'usdt') {
    return order.paymentFinality !== 'final' || (order.paymentAmountMinor ?? 0) <= 0;
  }
  return (payment.confirmations ?? 0) === 0;
}

/**
 * The transfer had already paid for something else, and its review ended
 * `abandoned`. That money belongs to the other payment, so this order owes no
 * refund and asks for none.
 */
export function isAbandonedUsedElsewhere(
  order: { externalRefund?: unknown },
  payment:
    | { state?: string | null; reviewReason?: string | null; resolutionOutcome?: string | null }
    | null
    | undefined,
): boolean {
  return (
    payment?.reviewReason === 'used_elsewhere' &&
    payment.state === 'expired' &&
    payment.resolutionOutcome === 'abandoned' &&
    !order.externalRefund
  );
}

/** Any Paykit order, single-bind or legacy. */
export function isPaykitOrder(order: RailOrder): boolean {
  return order.paymentMethod === PAYKIT_PAYMENT_METHOD || observedPaymentRail(order) !== null;
}

/** A single-bind order whose payment the service has not yet observed on either rail. */
export function isUnobservedPaykitOrder(order: RailOrder): boolean {
  return order.paymentMethod === PAYKIT_PAYMENT_METHOD && observedPaymentRail(order) === null;
}

/**
 * Bitcoin is, or still may become, the rail: observed Bitcoin, or a single-bind
 * order nothing has been paid on yet (the amount the buyer would send in Bitcoin
 * is already on the order).
 */
export function mayPayInBitcoin(order: RailOrder): boolean {
  return observedPaymentRail(order) === 'bitcoin' || isUnobservedPaykitOrder(order);
}

/** Request states that mean the service has already seen a payment. */
const SEEN_REQUEST_STATES = new Set(['detected', 'awaiting_seller_confirmation', 'confirmed']);

/**
 * Bitcoin is paid through a seller-confirmation window, so the service sees the
 * payment (request state `detected`) before `paymentAsset` is recorded. Such a
 * `paykit` order already follows the Bitcoin tables.
 */
export function followsBitcoinFlow(order: RailOrder & { paykitRequestState?: string | null }): boolean {
  const rail = observedPaymentRail(order);
  if (rail !== null) return rail === 'bitcoin';
  return (
    order.paymentMethod === PAYKIT_PAYMENT_METHOD &&
    order.paykitRequestState != null &&
    SEEN_REQUEST_STATES.has(order.paykitRequestState)
  );
}

/**
 * A bound Paykit checkout the buyer can still cancel: the service refuses the
 * cancel once it has seen money on the request, on either rail.
 */
export function paykitCheckoutCancellable(order: RailOrder & { paykitRequestState?: string | null }): boolean {
  return (
    isPaykitOrder(order) && (order.paykitRequestState == null || !SEEN_REQUEST_STATES.has(order.paykitRequestState))
  );
}

/** The refusal a checkout cancel gets once the service has seen its payment (#347). */
export const CHECKOUT_CANCEL_PAYMENT_SEEN_COPY = "We've seen a payment for this order, so it can't be cancelled now.";

/**
 * Whether the buyer is offered a cancel for an order: a Paykit checkout only
 * while no payment has been seen on its request (#345); any other unpaid,
 * paid or processing order as before.
 */
export function buyerCancelOffered(
  order: RailOrder & { state: string; fulfillment?: string | null; paykitRequestState?: string | null },
): boolean {
  if (order.state === 'pending_payment') return !isPaykitOrder(order) || paykitCheckoutCancellable(order);
  return (
    ['paid', 'processing'].includes(order.state) ||
    (order.fulfillment === 'pickup' && order.state === 'ready_for_pickup')
  );
}

const ASSET_WORD: Record<PaymentAsset, string> = { BTC: 'Bitcoin', USDT: 'USDT' };

/** "Bitcoin", "USDT", "Bitcoin or USDT"; "Bitkit" when no asset is known. */
export function paykitAssetsLabel(assets: readonly PaymentAsset[], locale?: string): string {
  const words = PAYMENT_ASSETS.filter((asset) => assets.includes(asset)).map((asset) => ASSET_WORD[asset]);
  return words.length === 0 ? 'Bitkit' : new Intl.ListFormat(locale ?? 'en-US', { type: 'disjunction' }).format(words);
}

/**
 * The assets a single-bind order offered, from its own `acceptedAssets`. An
 * order that carries none was bound before the service reported them, which
 * only ever meant Bitcoin.
 */
export function orderOfferedAssets(order: { acceptedAssets?: readonly PaymentAsset[] | null }): PaymentAsset[] {
  const assets = order.acceptedAssets ?? [];
  return assets.length > 0 ? [...assets] : ['BTC'];
}

/** A Paykit order the buyer may pay, or did pay, in USDT. */
export function orderMayPayInUsdt(order: RailOrder & { acceptedAssets?: readonly PaymentAsset[] | null }): boolean {
  if (observedPaymentRail(order) === 'usdt') return true;
  return isUnobservedPaykitOrder(order) && orderOfferedAssets(order).includes('USDT');
}

/**
 * An order with no method bound yet pays on whatever the picker beside it
 * offers. `offeredAssets` is null until those assets load, when USDT may still
 * be among them.
 */
export function unboundOrderMayPayInUsdt(order: RailOrder, offeredAssets: readonly PaymentAsset[] | null): boolean {
  if (order.paymentMethod) return false;
  return offeredAssets === null || offeredAssets.includes('USDT');
}

/**
 * Staging runs Bitcoin on regtest, but Bitkit has no test USDT: its USDT is
 * real USDT0 on Arbitrum One on staging builds too. The staging note claims no
 * real funds move only when USDT cannot be paid.
 */
export const STAGING_USDT_FUNDS_NOTE =
  'Staging environment. Bitcoin payments use test funds; USDT is real USDT0 on Arbitrum One.';

/** The assets every seller in a cart accepts, Bitcoin first: what one entry can honestly name. */
export function sharedPaykitAssets(assetSets: readonly (readonly PaymentAsset[])[]): PaymentAsset[] {
  if (assetSets.length === 0) return [];
  return PAYMENT_ASSETS.filter((asset) => assetSets.every((assets) => assets.includes(asset)));
}

/** Every Paykit asset accepted by at least one seller in a cart, Bitcoin first. */
export function unionPaykitAssets(assetSets: readonly (readonly PaymentAsset[])[]): PaymentAsset[] {
  if (assetSets.length === 0) return [];
  return PAYMENT_ASSETS.filter((asset) => assetSets.some((assets) => assets.includes(asset)));
}

/**
 * The checkout method tile names what the buyer pays with and where, so it
 * never reads like the submit button: "Bitcoin via Bitkit", "Bitcoin or USDT
 * via Bitkit". When a multi-seller cart has disjoint Paykit assets (e.g. one
 * BTC-only seller and one USDT-only seller), `sharedAssets` is empty and
 * `fallbackAssets` names the combined assets ("Bitcoin & USDT") instead of
 * mislabeling the cart as Bitcoin-only.
 */
export function paykitPickerLabel(
  assets: readonly PaymentAsset[],
  text: CommerceFlowContext['text'],
  fallbackAssets?: readonly PaymentAsset[],
): { assets: string; wallet: string } {
  if (assets.length > 0) {
    const hasUsdt = assets.includes('USDT');
    return {
      assets: hasUsdt ? (assets.includes('BTC') ? text('assetChoices') : 'USDT') : 'Bitcoin',
      wallet: text('viaBitkit'),
    };
  }
  if (fallbackAssets && fallbackAssets.length > 0) {
    const hasUsdt = fallbackAssets.includes('USDT');
    return {
      assets: hasUsdt ? (fallbackAssets.includes('BTC') ? text('assetBothSellers') : 'USDT') : 'Bitcoin',
      wallet: text('viaBitkit'),
    };
  }
  return { assets: 'Paykit', wallet: text('viaBitkit') };
}

/**
 * The checkout submit button says what happens next, per selected rail. Paykit
 * sends the request without opening Bitkit until Bitkit ships a link to its
 * payment requests (issue #357).
 */
/** A Locks checkout creates the order and pays on the order page, so it sends nothing to Bitkit yet. */
export const LOCKS_CHECKOUT_SUBMIT_LABEL = 'Continue to payment';

export const CHECKOUT_SUBMIT_LABEL: Record<'paykit' | 'paypal', string> = {
  paykit: 'Send request to Bitkit',
  paypal: 'Continue to PayPal',
};

/**
 * Why checkout says Bitkit is needed. A Bitcoin-only entry keeps the existing
 * on-chain wording; an entry that also offers USDT says the buyer chooses the
 * asset in Bitkit; a disjoint multi-seller cart says sellers accept different
 * assets across separate orders.
 */
export function paykitRequirementCopy(
  assets: readonly PaymentAsset[],
  text: CommerceFlowContext['text'],
  fallbackAssets?: readonly PaymentAsset[],
): string {
  if (assets.includes('USDT') && assets.includes('BTC')) return text('paykitBoth');
  if (assets.includes('USDT')) return text('paykitUsdt');
  if (assets.includes('BTC')) return text('paykitBitcoin');
  if (fallbackAssets && fallbackAssets.includes('USDT') && fallbackAssets.includes('BTC')) {
    return text('paykitSeparateOrders');
  }
  if (fallbackAssets && fallbackAssets.includes('USDT')) return text('paykitUsdt');
  if (fallbackAssets && fallbackAssets.includes('BTC')) return text('paykitBitcoin');
  return text('paykitGeneric');
}

/** The neutral status before any payment is seen: the buyer has not chosen an asset yet. */
export function paykitAwaitingTitle(assets: readonly PaymentAsset[], t?: BitcoinText, locale?: string): string {
  if (t) return t('awaitTitle', { assets: paykitAssetsLabel(assets, locale) });
  return `Pay in Bitkit (${paykitAssetsLabel(assets)})`;
}

export function paykitAwaitingBody(assets: readonly PaymentAsset[], t?: BitcoinText, locale?: string): string {
  if (t) return assets.length > 1 ? t('awaitChoice', { assets: paykitAssetsLabel(assets, locale) }) : t('awaitBody');
  return assets.length > 1
    ? `Open Bitkit, approve the payment request and choose ${paykitAssetsLabel(assets)}. This page updates when the payment is seen.`
    : 'Open Bitkit and approve the payment request. This page updates when the payment is seen.';
}

/** Order-card and payment-card badge for the rail actually paid; the neutral Paykit badge before. */
export const PAYMENT_RAIL_BADGE: Record<PaymentRail | 'paykit', string> = {
  bitcoin: '₿ Bitcoin',
  usdt: 'USDT',
  paykit: 'Paykit',
};

/**
 * The Bitcoin rail runs through Paykit. While Paykit is down the service stops
 * offering Bitcoin everywhere (`bitcoin_offer_available: false`, and after its
 * stale window `bitcoin_available: false` as well), so a seller's public
 * payment config alone cannot tell "not set up" from "Paykit is down". The
 * service's `/health` carries the last rail probe, which can.
 */
export type PaykitRailStatus = 'ready' | 'unreachable' | 'unknown';

/**
 * The service serves the last known rail value for `PAYKIT_RAIL_STALE_SECONDS`
 * (default 60) after a failed probe, and `/health` reports that value with its
 * age. A last good probe older than this means every probe since has failed.
 */
export const PAYKIT_RAIL_STALE_AGE_SECONDS = 120;

export const PAYKIT_OUTAGE_COPY = {
  title: 'Paykit is temporarily unreachable, retrying…',
  /** Seller surfaces: nothing about the seller's own setup is implied. */
  sellerBody:
    'Your payment settings are unchanged. You can keep preparing drafts; publishing unlocks on its own as soon as Paykit is back.',
  /** Buyer surfaces: the single Paykit entry names no rail. */
  buyerBody: 'Paying with Paykit will unlock on its own as soon as Paykit is back. You do not need to reload.',
  /** Buyer line beside the options that stay available. */
  buyerOthers: 'Paykit returns on its own; PayPal is unaffected.',
  /** Where nothing is retrying on its own, such as a one-off toast. */
  tryAgain: 'Paykit is temporarily unreachable. Try again in a moment.',
} as const;

export function paykitRailStatusFromHealth(health: Pick<MarketplaceHealth, 'paykitRail'>): PaykitRailStatus {
  const rail = health.paykitRail;
  if (!rail || rail.bitcoinOfferAvailable === null || rail.bitcoinOfferAvailable === undefined) return 'unknown';
  if (!rail.bitcoinOfferAvailable) return 'unreachable';
  if (typeof rail.ageSeconds === 'number' && rail.ageSeconds > PAYKIT_RAIL_STALE_AGE_SECONDS) return 'unreachable';
  return 'ready';
}

const PAYKIT_RETRY_BASE_MS = 5_000;
const PAYKIT_RETRY_MAX_MS = 30_000;

/** Delay before retry number `failures` (0-based): 5s, 10s, 20s, then 30s. */
export function paykitRetryDelayMs(failures: number): number {
  return Math.min(PAYKIT_RETRY_BASE_MS * 2 ** Math.max(0, failures), PAYKIT_RETRY_MAX_MS);
}
