import { CHECKOUT_HOLD_COPY } from '@/libs/commerce/checkout-hold';
import { DIGITAL_REGION_MESSAGE, REGION_UNAVAILABLE_MESSAGE, SELLER_LIMIT_MESSAGE } from '@/libs/commerce/eu-region';
import type { CommerceFlowContext } from '@/libs/commerce/flow-copy';
import { PAYKIT_OUTAGE_COPY } from '@/libs/commerce/paykit-rail';
import {
  BUYING_FROM_BLOCKED_SHOP_MESSAGE,
  COMMERCE_BLOCKED_MESSAGE,
  COMMERCE_UNKNOWN_REGION_MESSAGE,
  SELLING_BLOCKED_COUNTRY_MESSAGE,
  SELLING_BLOCKED_MESSAGE,
} from '@/libs/commerce/region-modes';
import { SHIPPO_FAILURE_REASONS } from '@/libs/commerce/shipping';
import { isAppError } from '@/libs/error/error';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory } from '@/libs/error/error.types';

/** Client-owned copy for marketplace command and service failures. */
export const MARKETPLACE_FAILURE_MESSAGES = {
  offer: 'Could not update this offer.',
  offerChanged: 'This offer changed since you loaded it. The latest state was reloaded — retry from there.',
  offerCheckoutUnavailable: 'Checkout for this offer is unavailable.',
  offerExpired: 'This accepted offer expired before checkout. Nothing was reserved.',
  offerAlreadyConverted: 'This accepted offer has already been converted.',
  sendOffer: 'Could not send this offer.',
  offerShippingOnly: 'This listing is local pickup only. Offers are available only on listings that ship.',
  counterOffer: 'Could not send this counteroffer.',
  bid: 'Could not place this bid.',
  bidTooLow:
    'Your new maximum is below the minimum next bid and must exceed your previous maximum. Check the minimum shown and try again.',
  bidUnauthorized: 'You cannot bid on your own auction.',
  bidStale: 'The auction changed since you loaded it. Reload the latest price and try again.',
  bidClosed: 'This auction is no longer open for bidding.',
  bidNotOpen: "This auction isn't taking bids right now. Reload the page to see whether it has started or ended.",
  bidNotRegistered:
    "The marketplace doesn't have this auction registered, so it can't take bids. The seller may still need to set it up, or may have removed it.",
  bidServiceProblem:
    "This auction can't take bids right now because of a problem on the marketplace's side. Try again, and let the seller know if it keeps happening.",
  bidRejectedAsSent: "The marketplace couldn't accept this bid as sent. Reload the page and try again.",
  bidSellerUnreachable: "We couldn't reach the seller's shop to check this listing. Try again in a moment.",
  bidModerated: "This listing was removed by moderation, so it can't take bids.",
  message: 'Could not send this message.',
  notifications: 'Could not update commerce notifications.',
  order: 'Could not update this order.',
  orderChanged: 'This order changed since you loaded it. The latest state was reloaded — retry from there.',
  orderReversedMeanwhile:
    'PayPal reversed the payment for this order while you were working on it. The latest state was reloaded.',
  orderRefundedMeanwhile:
    'This order was refunded while you were working on it, so there is nothing left to do here. The latest state was reloaded.',
  orderRefundRecordedMeanwhile:
    'A refund was recorded on this order while you were working on it. The latest state was reloaded — check it and retry.',
  paymentChanged: 'This payment changed since you loaded it. The latest state was reloaded — retry from there.',
  checkout: 'Checkout could not be completed.',
  claim: 'The claim could not be submitted. Check your connection and try again.',
  claimAddress: 'Save a delivery address first — the claim sends it with the checkout.',
  claimListingUnavailable: "This listing isn't available for checkout right now.",
  listingRemoved: 'This listing was removed.',
  claimRefusal: 'The claim could not be completed.',
  drop: 'The transaction service could not be reached.',
  dropRefusal: 'The drop action could not be completed.',
  locksPayment: 'The payment request could not be created. Nothing was charged; you can retry.',
  session: 'Your marketplace session expired. Reconnect and try again.',
  sessionTimeout: 'The approval expired before it was completed. Try again.',
  sessionStart: 'Could not start the marketplace session.',
  sessionGrantUnexpected:
    'That approval did not match the marketplace permissions Shop asked for. Your current session is unchanged. Try again.',
  sessionGrantNarrower:
    'That approval covered less than your current marketplace session, so Shop kept the current session.',
  sessionMissing: 'Connect a marketplace session to continue. This is a new session, not an expired approval.',
  sessionCookieExpired:
    'This marketplace session is no longer valid. Connect a new session. This is not an expired signer approval.',
  soldOut: 'This drop is sold out.',
  listingSoldOut: 'This listing has sold out.',
  dropNotStarted: "This drop hasn't started yet.",
  dropEnded: 'This drop has ended.',
  dropPerBuyerLimit: "You have reached this drop's per-buyer limit.",
  paymentSettings: 'Payment settings are unavailable.',
  bitcoinOfferUnavailable: 'Bitcoin is temporarily unavailable. Other payment methods are unaffected.',
  messagingStart: 'Could not start marketplace messaging.',
  messagingStorage: 'Messaging paused: storage protection unavailable',
  sandboxPayment: 'Could not advance the sandbox payment.',
  offersUnavailable: 'Market offers are unavailable.',
  notificationsUnavailable: 'Commerce notifications are unavailable.',
  notificationsReadUnavailable: 'The durable marketplace service does not store read state yet.',
  notificationsReadFailed: 'Could not mark commerce notifications read.',
  notificationPreferencesUnavailable: 'The durable marketplace service does not store notification preferences yet.',
  notificationPreferencesFailed: 'Could not update commerce notification preferences.',
  ordersUnavailable: 'Market orders are unavailable.',
  unavailable: 'The marketplace service is temporarily unavailable.',
  invalidResponse: 'The marketplace service returned a response that could not be read.',
  shopSettings: 'Could not save shop settings.',
  savedSearch: 'Could not save this search.',
  savedSearchDelete: 'Could not delete this saved search.',
  shippingSettings: 'The shipping settings could not be saved.',
  watchOnlyClaimInvalid: 'That does not look like an account xpub. Export the BIP84 account key from your wallet.',
  watchOnlyClaimStart: 'The watch-only claim could not be started.',
  watchOnlyClaimComplete: 'The watch-only claim could not be completed.',
  paymentSettingsSave: 'The payment settings could not be saved.',
} as const;

type MarketplaceFailureCode = string | null | undefined;

/** The browser's flow cookie binds a different approval, so this one can only be restarted. */
export const APPROVAL_OTHER_TAB = 'This approval belongs to another tab. Start again here.';

const CODE_MESSAGES: ReadonlyMap<string, { key: string; message: string }> = new Map([
  ['INVALID_RESPONSE', { key: 'service_invalidResponse', message: MARKETPLACE_FAILURE_MESSAGES.invalidResponse }],
  ['SESSION_EXPIRED', { key: 'service_session', message: MARKETPLACE_FAILURE_MESSAGES.session }],
  ['UNAUTHORIZED', { key: 'service_session', message: MARKETPLACE_FAILURE_MESSAGES.session }],
  ['shop_session_missing', { key: 'service_sessionMissing', message: MARKETPLACE_FAILURE_MESSAGES.sessionMissing }],
  [
    'shop_session_expired',
    { key: 'service_sessionCookieExpired', message: MARKETPLACE_FAILURE_MESSAGES.sessionCookieExpired },
  ],
  ['flow_expired', { key: 'service_sessionTimeout', message: MARKETPLACE_FAILURE_MESSAGES.sessionTimeout }],
  ['flow_binding_missing', { key: 'otherTab', message: APPROVAL_OTHER_TAB }],
  ['flow_binding_denied', { key: 'otherTab', message: APPROVAL_OTHER_TAB }],
  ['COMMERCE_UNAVAILABLE_IN_REGION', { key: 'commerceBlocked', message: COMMERCE_BLOCKED_MESSAGE }],
  ['SELLER_UNAVAILABLE_IN_REGION', { key: 'sellingBlocked', message: SELLING_BLOCKED_MESSAGE }],
]);

const DROP_REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['INVALID_STATE:The drop has not started.', MARKETPLACE_FAILURE_MESSAGES.dropNotStarted],
  ['INVALID_STATE:The drop has ended.', MARKETPLACE_FAILURE_MESSAGES.dropEnded],
  ['INSUFFICIENT_INVENTORY:The drop is sold out.', MARKETPLACE_FAILURE_MESSAGES.soldOut],
  ["INVALID_STATE:You have reached this drop's per-buyer limit.", MARKETPLACE_FAILURE_MESSAGES.dropPerBuyerLimit],
]);

const CHECKOUT_REFUSAL_MESSAGES: ReadonlyMap<string, { key: string; message: string }> = new Map([
  [
    'INSUFFICIENT_INVENTORY:Checkout quantity is unavailable.',
    { key: 'service_listingSoldOut', message: MARKETPLACE_FAILURE_MESSAGES.listingSoldOut },
  ],
  [
    'INVALID_COMMAND:Checkout aggregate identity or revision is invalid.',
    { key: 'checkoutInvalid', message: 'Checkout could not be started. Review your cart and try again.' },
  ],
  [
    'NOT_FOUND:A checkout listing is unavailable.',
    { key: 'cartListingMissing', message: 'A listing in your cart is no longer available.' },
  ],
  [
    'UNAUTHORIZED:A buyer cannot purchase their own listing.',
    { key: 'ownListing', message: 'You cannot purchase your own listing.' },
  ],
  [
    'INVALID_STATE:Only fixed-price listings can enter checkout.',
    { key: 'fixedPriceOnly', message: 'Only fixed-price listings can be purchased through checkout.' },
  ],
  [
    "INVALID_STATE:Another buyer's payment is holding this item. If it isn't completed in time, the item restocks.",
    {
      key: 'anotherBuyerPaying',
      message:
        'Another buyer is currently paying for this item. If payment does not complete, it will become available again.',
    },
  ],
  [
    'INVALID_STATE:This listing has sold out.',
    { key: 'service_listingSoldOut', message: MARKETPLACE_FAILURE_MESSAGES.listingSoldOut },
  ],
  [
    'INVALID_STATE:Only available fixed-price listings can enter checkout.',
    { key: 'listingNotAvailable', message: 'This listing is not available for checkout.' },
  ],
  [
    "UPSTREAM_UNAVAILABLE:The seller's homeserver could not be reached. Try again shortly.",
    { key: 'sellerUnavailable', message: "We couldn't reach the seller's shop. Try again in a moment." },
  ],
]);

/**
 * Copy for the grant purchase bootstrap (Bitkit or Pubky Passport sign-in).
 * `shop_session_expired` here means the grant sign-in itself ended (its
 * homeserver write was refused), not a marketplace cookie, so it must not use
 * the reconnect copy. Codes that send the user back to the signer name it
 * (see {@link marketplaceBootstrapFailureMessage}).
 */
export const BOOTSTRAP_APPROVAL_EXPIRED = 'This approval expired. Start again.';

export const MARKETPLACE_BOOTSTRAP_CODE_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['origin_denied', 'This request did not come from the Shop. Reload and try again.'],
  ['invalid_request', 'Something went wrong. Try again.'],
  ['retry_later', 'Too many attempts. Wait a minute and try again.'],
  ['challenge_not_found', BOOTSTRAP_APPROVAL_EXPIRED],
  ['challenge_consumed', 'This approval was already used. Start again.'],
  ['homeserver_proof_invalid', 'Your homeserver could not confirm this sign-in. Start again.'],
  ['flow_expired', BOOTSTRAP_APPROVAL_EXPIRED],
  ['flow_cancelled', 'Approval cancelled.'],
  ['result_denied', 'This approval could not be completed. Start again.'],
  ['identity_mismatch', 'This approval came from a different pubky. Approve with your current pubky.'],
  ['flow_binding_missing', APPROVAL_OTHER_TAB],
  ['flow_binding_denied', APPROVAL_OTHER_TAB],
  ['flow_not_found', BOOTSTRAP_APPROVAL_EXPIRED],
  ['claim_in_progress', 'Finishing your approval…'],
  ['shop_session_expired', 'Your Shop session ended. Sign in again.'],
]);

/**
 * The signer a bootstrap message names: whichever approved the Shop sign-in,
 * or either phone signer for a Pubky Ring (cookie) sign-in.
 */
export type BootstrapSignerName = 'Bitkit' | 'Pubky Passport' | 'Pubky Ring' | 'Pubky Ring or Bitkit' | 'your signer';

function signerBootstrapMessage(code: string, signer: BootstrapSignerName): string | undefined {
  switch (code) {
    case 'grant_unavailable':
      return `${signer} approvals are unavailable right now. Try again later.`;
    case 'fresh_approval_required':
      return `Approve again in ${signer}.`;
    case 'approval_invalid':
      return `That approval could not be verified. Approve again in ${signer}.`;
    default:
      return undefined;
  }
}

export function marketplaceBootstrapFailureMessage(
  code: MarketplaceFailureCode,
  signer: BootstrapSignerName = 'Bitkit',
): string {
  return (
    (code && (signerBootstrapMessage(code, signer) ?? MARKETPLACE_BOOTSTRAP_CODE_MESSAGES.get(code))) ||
    marketplaceFailureMessage(code, MARKETPLACE_FAILURE_MESSAGES.sessionStart)
  );
}

export function classifyMarketplaceCheckoutRefusal(code: MarketplaceFailureCode, message: unknown) {
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return CHECKOUT_REFUSAL_MESSAGES.get(`${code}:${message}`) ?? null;
}

export function marketplaceCheckoutRefusalMessage(code: MarketplaceFailureCode, message: unknown): string | null {
  return classifyMarketplaceCheckoutRefusal(code, message)?.message ?? null;
}

export function marketplaceDropRefusalMessage(code: MarketplaceFailureCode, message: unknown): string | null {
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return DROP_REFUSAL_MESSAGES.get(`${code}:${message}`) ?? null;
}

const OFFER_HOLD_MESSAGES = new Set([
  "Another buyer's payment is holding this item. If it isn't completed in time, the item restocks.",
  CHECKOUT_HOLD_COPY.listingReserved,
]);

/** Service `offer.create` refusal for a listing that does not publish shipping (`handlers/offers.rs`). */
export const OFFER_SHIPPING_ONLY_REFUSAL = 'Offers are available only on listings that ship.';

/**
 * Offer.create failures must never use drop copy. `INSUFFICIENT_INVENTORY` on
 * a listing is sold-out or held inventory, not "this drop is sold out."
 */
export function marketplaceOfferFailureMessage(code: MarketplaceFailureCode, message?: unknown): string {
  if (code === 'INSUFFICIENT_INVENTORY') return MARKETPLACE_FAILURE_MESSAGES.listingSoldOut;
  if (code === 'INVALID_STATE' && typeof message === 'string' && OFFER_HOLD_MESSAGES.has(message)) {
    return CHECKOUT_HOLD_COPY.heldWhileAnotherPays;
  }
  if (code === 'INVALID_STATE' && message === OFFER_SHIPPING_ONLY_REFUSAL) {
    return MARKETPLACE_FAILURE_MESSAGES.offerShippingOnly;
  }
  return marketplaceFailureMessage(code, MARKETPLACE_FAILURE_MESSAGES.sendOffer);
}

/** Client-authored Zod parse issue lines attached to an `INVALID_RESPONSE` AppError, if any. */
function marketplaceInvalidResponseDetails(error: unknown): string[] {
  if (!isAppError(error) || error.code !== 'INVALID_RESPONSE') return [];
  const raw = error.context?.parseIssues;
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function marketplaceFailureMessage(
  code: MarketplaceFailureCode,
  fallback: string,
  error?: unknown,
  text?: (key: string) => string,
): string {
  if (
    isAppError(error) &&
    error.category === ErrorCategory.Validation &&
    Object.values(ValidationErrorCode).includes(error.code as ValidationErrorCode)
  ) {
    return error.message;
  }
  if (code === 'INVALID_RESPONSE') {
    const details = marketplaceInvalidResponseDetails(error);
    if (details.length > 0) {
      return `${text?.('service_invalidResponse') ?? MARKETPLACE_FAILURE_MESSAGES.invalidResponse} (${details.join('; ')})`;
    }
  }
  const known = code ? CODE_MESSAGES.get(code) : undefined;
  return known ? (text?.(known.key) ?? known.message) : fallback;
}

/**
 * A buyer whose Paykit wallet has no App Registry yet: Paykit answers
 * `503 reader_setup_pending` and the bind refuses with `409 INVALID_STATE`,
 * reason `buyer_paykit_wallet_setup_needed` (pubky-marketplace-service#84,
 * pubky/paykit-server#45). The buyer finishes setup and tries again; the Shop
 * never retries it on its own.
 */
export const BUYER_PAYKIT_WALLET_SETUP_NEEDED = 'buyer_paykit_wallet_setup_needed';

export const READER_WALLET_SETUP_COPY = {
  title: 'Reader wallet setup needed',
  description: 'Finish setting up Bitkit (or another Paykit wallet) for this pubky, then try again.',
  retry: 'Try again',
} as const;

const USDT_SELLER_NOT_READY_COPY =
  "This seller can't take USDT right now. Choose another payment method, or contact the seller.";

/**
 * Static copy for durable payment-method refusals. Keys are service
 * `error.reason` values and, for families that ship `code` with no `reason`
 * (`capability_required`, CAS `REVISION_CONFLICT`), the wire `error.code`.
 * Never copy the service `error.message` — it can echo a rejected private value.
 */
export const MARKETPLACE_PAYMENT_METHOD_REASON_MESSAGES: ReadonlyMap<string, string> = new Map([
  [
    'auction_payment_window_too_short',
    'Too little time is left on this auction win to pay with Bitcoin. Choose another payment method, or message the seller.',
  ],
  ['bitcoin_unavailable', 'Bitcoin payments are not available for this seller.'],
  ['buyer_region_blocked', COMMERCE_BLOCKED_MESSAGE],
  ['buyer_ip_blocked', COMMERCE_BLOCKED_MESSAGE],
  ['buyer_region_unknown', COMMERCE_UNKNOWN_REGION_MESSAGE],
  ['seller_region_blocked', BUYING_FROM_BLOCKED_SHOP_MESSAGE],
  ['seller_ip_blocked', SELLING_BLOCKED_MESSAGE],
  ['COMMERCE_UNAVAILABLE_IN_REGION', COMMERCE_BLOCKED_MESSAGE],
  ['SELLER_UNAVAILABLE_IN_REGION', SELLING_BLOCKED_MESSAGE],
  [
    'buyer_usdt_wallet_required',
    "Your wallet doesn't support USDT yet. Pay with a Bitkit version that supports USDT, or choose another payment method.",
  ],
  [BUYER_PAYKIT_WALLET_SETUP_NEEDED, `${READER_WALLET_SETUP_COPY.title}. ${READER_WALLET_SETUP_COPY.description}`],
  [
    'buyer_paykit_wallet_required',
    'Connect Bitkit to pay with Bitcoin: this pubky has no Paykit wallet that can receive a payment request.',
  ],
  ['capability_required', 'This payment needs a marketplace grant. Approve access on your signer and try again.'],
  ['currency_unsupported', 'This payment method does not support the checkout currency.'],
  ['auction_window_ended', 'Your window to pay for this auction has ended.'],
  ['delivery_address_and_envelope', 'The delivery address could not be sent. Check it and try again.'],
  ['delivery_address_not_accepted', 'This order already has its delivery address.'],
  ['delivery_address_required', 'Add a delivery address before you choose a payment method.'],
  [
    'encrypted_delivery_required',
    'This marketplace takes only an encrypted delivery address. Reload the page and try again.',
  ],
  ['invalid_delivery_address', 'The delivery address is not valid. Check it and try again.'],
  ['held', CHECKOUT_HOLD_COPY.listingReserved],
  ['hold_unavailable', 'The inventory hold for this checkout is no longer available.'],
  ['INTERNAL', MARKETPLACE_FAILURE_MESSAGES.unavailable],
  ['invalid_method', 'That payment method is not valid for this checkout.'],
  ['invalid_paypal_email', 'The PayPal merchant email is not valid.'],
  ['invalid_pubky', 'The seller identity on this payment configuration is not valid.'],
  ['invalid_sats', 'Enter a whole-number amount greater than ₿0.'],
  ['invalid_transaction_ref', 'The payment reference is not valid.'],
  ['INVALID_RESPONSE', MARKETPLACE_FAILURE_MESSAGES.invalidResponse],
  ['listing_removed', 'The seller removed this listing.'],
  ['locks_managed', 'A Locks-correlated payment advances only by server-side verification.'],
  ['method_mismatch', 'The payment method does not match this checkout.'],
  ['method_unavailable', 'The seller has not configured this payment method.'],
  ['not_buyer', 'Only the buyer may bind the payment method.'],
  ['not_participant', 'Only a participant on this checkout can continue.'],
  ['not_seller', 'Only the seller can continue this payment step.'],
  ['order_not_found', 'The order was not found.'],
  ['order_not_pending', 'Only a checkout pending payment can bind a payment method.'],
  [
    'paykit_expiry_inconsistent',
    'The Bitcoin payment window didn’t match this checkout, so Bitcoin wasn’t started. Try again, or choose another payment method.',
  ],
  ['paykit_rejected', 'The Bitcoin payment request was refused. Try again, or choose another payment method.'],
  [
    'paykit_total_inconsistent',
    'The Bitcoin amount didn’t match this checkout, so Bitcoin wasn’t started. Try again, or choose another payment method.',
  ],
  ['paykit_unavailable', PAYKIT_OUTAGE_COPY.title],
  ['payment_method_already_bound', 'A payment method is already bound to this checkout.'],
  ['payment_not_awaiting', 'The payment is no longer awaiting a method.'],
  ['payment_taken_back', 'PayPal reports this payment refunded or reversed, so it can’t be confirmed as received.'],
  ['payments_disabled', 'Payments are disabled on this marketplace.'],
  ['REVISION_CONFLICT', MARKETPLACE_FAILURE_MESSAGES.paymentChanged],
  ['revision_conflict', MARKETPLACE_FAILURE_MESSAGES.paymentChanged],
  [
    'seller_account_unclaimed',
    'This seller can’t take Bitcoin right now. Choose another payment method, or contact the seller.',
  ],
  ['sold_out', 'This listing no longer has enough inventory.'],
  ['unavailable', 'The payment method request was refused.'],
  ['UPSTREAM_UNAVAILABLE', MARKETPLACE_FAILURE_MESSAGES.unavailable],
  ['usdt_seller_not_ready', USDT_SELLER_NOT_READY_COPY],
  ['usdt_unavailable', "USDT payments aren't available right now. Choose another payment method."],
]);

/**
 * The same service reasons when the buyer chose the single Paykit entry: the
 * request may carry Bitcoin or USDT, so the Bitcoin strings above, which name
 * Bitcoin, and the USDT ones, which name USDT, never show for a `paykit` bind.
 * Every reason in the main table that names one rail needs an entry here.
 */
export const PAYKIT_PAYMENT_METHOD_REASON_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['invalid_sats', 'Enter a whole-number amount greater than zero.'],
  ['bitcoin_unavailable', 'Paykit payments are not available for this seller.'],
  [
    'buyer_usdt_wallet_required',
    'Your Bitkit does not support the asset this seller offers yet. Update Bitkit, or choose another payment method.',
  ],
  [
    'auction_payment_window_too_short',
    'Too little time is left on this auction win to pay with Paykit. Choose another payment method, or message the seller.',
  ],
  [
    'buyer_paykit_wallet_required',
    'Connect Bitkit to pay with Paykit: this pubky has no Paykit wallet that can receive a payment request.',
  ],
  [
    'paykit_expiry_inconsistent',
    'The payment window didn’t match this checkout, so Paykit wasn’t started. Try again, or choose another payment method.',
  ],
  ['paykit_rejected', 'The Paykit payment request was refused. Try again, or choose another payment method.'],
  [
    'paykit_total_inconsistent',
    'The amount didn’t match this checkout, so Paykit wasn’t started. Try again, or choose another payment method.',
  ],
  ['paykit_unavailable', PAYKIT_OUTAGE_COPY.title],
  [
    'seller_account_unclaimed',
    'This seller can’t take Paykit payments right now. Choose another payment method, or contact the seller.',
  ],
  [
    'usdt_seller_not_ready',
    'This seller can’t take Paykit payments right now. Choose another payment method, or contact the seller.',
  ],
  ['usdt_unavailable', 'Paykit payments aren’t available right now. Choose another payment method.'],
  [
    'seller_setup_pending',
    'This seller’s Paykit setup isn’t finished, so they can’t take a payment yet. Choose another payment method, or contact the seller.',
  ],
]);

function paymentMethodRefusalLookupKeys(error: unknown): string[] {
  if (!isAppError(error)) return [];
  const keys: string[] = [];
  const reason = error.context?.reason;
  const serviceCode = error.context?.serviceCode;
  if (typeof reason === 'string' && reason.length > 0) keys.push(reason);
  if (typeof serviceCode === 'string' && serviceCode.length > 0) keys.push(serviceCode);
  if (typeof error.code === 'string' && error.code.length > 0) keys.push(error.code);
  return keys;
}

export function marketplacePaymentMethodReasonMessage(
  reason: string | null | undefined,
  method?: string | null,
): string {
  if (typeof reason !== 'string' || reason.length === 0) {
    return MARKETPLACE_PAYMENT_METHOD_REASON_MESSAGES.get('unavailable') ?? 'The payment method request was refused.';
  }
  return (
    (method === 'paykit' ? PAYKIT_PAYMENT_METHOD_REASON_MESSAGES.get(reason) : undefined) ??
    MARKETPLACE_PAYMENT_METHOD_REASON_MESSAGES.get(reason) ??
    MARKETPLACE_PAYMENT_METHOD_REASON_MESSAGES.get('unavailable') ??
    'The payment method request was refused.'
  );
}

/** True when the service could not reach Paykit to start the payment request. */
export function isPaykitUnavailableRefusal(error: unknown): boolean {
  return paymentMethodRefusalLookupKeys(error).includes('paykit_unavailable');
}

/** True for the bind refusals that ask the buyer to set up a wallet first, or to finish setting it up. */
export function isBuyerWalletRequired(error: unknown): boolean {
  return (
    isReaderWalletSetupNeeded(error) || (isAppError(error) && error.context?.reason === 'buyer_paykit_wallet_required')
  );
}

/** True for the bind refusal that asks the buyer to finish Paykit wallet setup. */
export function isReaderWalletSetupNeeded(error: unknown): boolean {
  return isAppError(error) && error.context?.reason === BUYER_PAYKIT_WALLET_SETUP_NEEDED;
}

/** Buyer/seller payment-action toast: map reason or family code, never a wire message. */
export function marketplacePaymentMethodFailureMessage(error: unknown, fallback: string): string {
  const bindMethod = isAppError(error) ? error.context?.paymentMethod : undefined;
  const paykitBind = bindMethod === 'paykit';
  for (const key of paymentMethodRefusalLookupKeys(error)) {
    const mapped =
      (paykitBind ? PAYKIT_PAYMENT_METHOD_REASON_MESSAGES.get(key) : undefined) ??
      MARKETPLACE_PAYMENT_METHOD_REASON_MESSAGES.get(key);
    if (mapped) return mapped;
  }
  return marketplaceFailureMessage(marketplaceErrorCode(error), fallback, error);
}

/**
 * `auction.place_bid` refusals by service `error.code` (`handlers/auction.rs`
 * and the executor's gates). `AUCTION_CLOSED` covers both before the start and
 * after the end on server time, so its copy names neither.
 */
const BID_CODE_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['BID_TOO_LOW', MARKETPLACE_FAILURE_MESSAGES.bidTooLow],
  ['UNAUTHORIZED', MARKETPLACE_FAILURE_MESSAGES.bidUnauthorized],
  ['REVISION_CONFLICT', MARKETPLACE_FAILURE_MESSAGES.bidStale],
  ['INVALID_STATE', MARKETPLACE_FAILURE_MESSAGES.bidClosed],
  ['AUCTION_CLOSED', MARKETPLACE_FAILURE_MESSAGES.bidNotOpen],
  ['NOT_FOUND', MARKETPLACE_FAILURE_MESSAGES.bidNotRegistered],
  ['INVARIANT_VIOLATION', MARKETPLACE_FAILURE_MESSAGES.bidServiceProblem],
  ['INVALID_COMMAND', MARKETPLACE_FAILURE_MESSAGES.bidRejectedAsSent],
  ['UPSTREAM_UNAVAILABLE', MARKETPLACE_FAILURE_MESSAGES.bidSellerUnreachable],
  ['LISTING_MODERATED', MARKETPLACE_FAILURE_MESSAGES.bidModerated],
]);

export function marketplaceBidFailureMessage(code: MarketplaceFailureCode): string {
  return (code && BID_CODE_MESSAGES.get(code)) || MARKETPLACE_FAILURE_MESSAGES.bid;
}

export function marketplaceOfferCheckoutFailureMessage(
  code: MarketplaceFailureCode,
  text: CommerceFlowContext['text'],
): string {
  switch (code) {
    case 'AWARD_EXPIRED':
      return text('offerExpired');
    case 'AWARD_ALREADY_CONVERTED':
    case 'REVISION_CONFLICT':
      return text('offerConverted');
    case 'AWARD_QUANTITY_MISMATCH':
      return text('offerQuantity');
    case 'AWARD_VARIANT_MISMATCH':
      return text('offerVariant');
    case 'AWARD_LISTING_CHANGED':
      return text('offerChanged');
    case 'AWARD_HOLD_MISSING':
      return text('offerHoldMissing');
    case 'INVALID_STATE':
      return text('acceptedOnly');
    case 'COMMERCE_UNAVAILABLE_IN_REGION':
      return text('commerceBlocked');
    case 'SELLER_UNAVAILABLE_IN_REGION':
      return text('sellingBlocked');
    default:
      return text('checkoutFailed');
  }
}

export function marketplaceErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

const SHIPPING_FAILURE_KEYS: ReadonlyMap<string, string> = new Map([
  [SHIPPO_FAILURE_REASONS.keyInvalid, 'shippoKeyInvalid'],
  [SHIPPO_FAILURE_REASONS.rejected, 'shippoRejected'],
  [SHIPPO_FAILURE_REASONS.unavailable, 'shippoUnavailable'],
  ['shippo_setup_required', 'shippoSetupRequired'],
  ['shippo_token_missing', 'shippoTokenMissing'],
  ['shippo_origin_missing', 'shippoOriginMissing'],
  ['shippo_parcel_invalid', 'shippoParcelInvalid'],
  ['shippo_rate_required', 'shippoRateRequired'],
]);

/** Use client-owned wording. A Shippo error can contain the buyer's address. */
export function shippingFailureMessage(error: unknown, fallback: string, text: (key: string) => string): string {
  if (isAppError(error)) {
    const reason = error.context?.reason;
    const key = typeof reason === 'string' ? SHIPPING_FAILURE_KEYS.get(reason) : undefined;
    if (key) return text(key);
  }
  return marketplaceFailureMessage(marketplaceErrorCode(error), fallback, undefined, text);
}

/**
 * Copy for the service's `LISTING_NOT_ACTIVE` refusal (checkout, offers and
 * bids), keyed by `error.reason`: the seller's listing record is not `active`.
 */
const LISTING_NOT_FOR_SALE = "This item isn't for sale right now.";

const LISTING_NOT_ACTIVE_REASON_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['listing_paused', 'The seller paused this listing. Check back later.'],
  ['listing_ended', 'This listing has ended.'],
  ['listing_removed', 'The seller removed this listing.'],
  ['listing_not_active', LISTING_NOT_FOR_SALE],
]);

/**
 * Copy for the service's regional refusals (legal launch plan C3, C3b, C4 and the blocked regions), or
 * null for any other failure: a seller who does not sell to the EU or UK, a private seller who must
 * re-confirm, a seller at the annual limit, digital items for EU and UK buyers, and commerce blocked
 * for a buyer's or a seller's region. A shop in a blocked country is refused with one reason whoever asks,
 * so the copy follows the `audience`: the seller is told selling isn't available from the country, the
 * buyer that buying from the shop isn't.
 */
export function marketplaceRegionRefusalMessage(
  error: { code?: unknown; reason?: unknown },
  audience: 'buyer' | 'seller' = 'buyer',
  text?: (key: string) => string,
): string | null {
  switch (error.code) {
    case 'COMMERCE_UNAVAILABLE_IN_REGION':
      return error.reason === 'buyer_region_unknown'
        ? (text?.('regionUnknown') ?? COMMERCE_UNKNOWN_REGION_MESSAGE)
        : (text?.('commerceBlocked') ?? COMMERCE_BLOCKED_MESSAGE);
    case 'SELLER_UNAVAILABLE_IN_REGION':
      switch (error.reason) {
        case 'private_seller_reconfirmation_required':
          return text?.('sellerLimit') ?? SELLER_LIMIT_MESSAGE;
        case 'seller_region_blocked':
          return audience === 'seller'
            ? SELLING_BLOCKED_COUNTRY_MESSAGE
            : (text?.('blockedSeller') ?? BUYING_FROM_BLOCKED_SHOP_MESSAGE);
        case 'seller_ip_blocked':
          return text?.('sellingBlocked') ?? SELLING_BLOCKED_MESSAGE;
        default:
          return text?.('euUnavailable') ?? REGION_UNAVAILABLE_MESSAGE;
      }
    case 'SELLER_ANNUAL_LIMIT_REACHED':
      return text?.('sellerLimit') ?? SELLER_LIMIT_MESSAGE;
    case 'DIGITAL_UNAVAILABLE_IN_REGION':
      return error.reason === 'buyer_region_unknown'
        ? (text?.('digitalLocation') ??
            'We couldn’t confirm where you’re connecting from, so digital items aren’t available right now. Try again in a moment.')
        : (text?.('digitalRegion') ?? `${DIGITAL_REGION_MESSAGE}.`);
    default:
      return null;
  }
}

/** Copy for a `LISTING_NOT_ACTIVE` refusal, or null for any other failure. */
export function marketplaceListingNotActiveMessage(
  error: { code?: unknown; reason?: unknown },
  text?: (key: string) => string,
): string | null {
  if (error.code !== 'LISTING_NOT_ACTIVE') return null;
  if (text) {
    const reason = error.reason;
    return text(
      typeof reason === 'string' && reason !== 'listing_not_active' && LISTING_NOT_ACTIVE_REASON_MESSAGES.has(reason)
        ? reason
        : 'listingInactive',
    );
  }
  return (
    (typeof error.reason === 'string' ? LISTING_NOT_ACTIVE_REASON_MESSAGES.get(error.reason) : undefined) ??
    LISTING_NOT_FOR_SALE
  );
}

/** Shown when the seller changed a shipping profile between the buyer's quote and Pay. */
export const SHIPPING_CHANGED_MESSAGE =
  'The seller changed their shipping prices while you were checking out. Review the new shipping rates and pay again.';

/**
 * Service refusals about where and at what price an order ships: a destination no zone serves, a seller's
 * shipping terms that cannot be read, a profile changed since the quote, and a destination the seller's
 * shop does not ship to. `null` for any other refusal.
 */
export function marketplaceShippingRefusalMessage(
  error: {
    code?: unknown;
    reason?: unknown;
    message?: unknown;
  },
  text?: (key: string) => string,
): string | null {
  switch (error.code) {
    case 'SHIPPING_CHANGED':
      return text?.('SHIPPING_CHANGED') ?? SHIPPING_CHANGED_MESSAGE;
    case 'SHIPPING_UNAVAILABLE_TO_COUNTRY':
      return (
        text?.('SHIPPING_UNAVAILABLE_TO_COUNTRY') ??
        'A seller in your cart does not ship to that country. Choose another address or remove their items.'
      );
    case 'SHIPPING_UNAVAILABLE':
      return (
        text?.('SHIPPING_UNAVAILABLE') ??
        'A seller’s shipping prices could not be read or applied right now. Nothing was reserved. Try again in a moment.'
      );
    default:
      return null;
  }
}
