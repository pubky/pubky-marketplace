import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CommerceAdapterMode, PaykitServerApi } from '@/libs/runtime-config/runtime-config.schema';
import type { MarketplacePayment } from '@/services/marketplace/marketplace-projections';

/**
 * Helpers for the real Locks/Paykit buyer payment flow (`locks-paykit` mode).
 *
 * The buyer's side of a real payment is deliberately small: generate a
 * lifecycle handle (the bundle id, via the vendored Locks SDK's
 * `BundleId.generate()` — see `LocksGatewayService.generateBundleId`), submit
 * a proof bundle to the Lock Server, and register the correlation with the
 * transaction service. Everything that ADVANCES the payment happens
 * server-side — the service worker independently verifies the Locks lifecycle
 * and confirms exactly once — so nothing in this module (or anywhere else in
 * the client) moves a payment forward.
 */

/**
 * A public Locks policy lives under `/pub/locks.app/` (the fork Lock Server)
 * or `/pub/app.locks/` (pubky/locks rc10 and later, renamed in pubky/locks#50).
 * Both are accepted in every mode: the path is the lock the seller published,
 * so it is passed on unchanged and never rewritten to the other prefix.
 */
const POLICY_URI_PATTERN =
  /^pubky:\/\/([ybndrfg8ejkmcpqxot1uwisza345h769]{52})\/(pub\/(?:locks\.app|app\.locks)\/[A-Za-z0-9_./-]+\.json)$/;

/**
 * Converts a public Locks policy URI (`pubky://<creator>/pub/<locks.app|app.locks>/<lock>.json`)
 * into the bare addressed form the transaction service's
 * `payment.register_locks` contract expects: `<creator>/pub/<locks.app|app.locks>/<lock>.json`,
 * keeping the policy's own prefix. Returns null when the URI is not a
 * well-formed Locks policy URI.
 */
export function toBareLockResource(policyUri: string): string | null {
  const match = POLICY_URI_PATTERN.exec(policyUri);
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}

/**
 * The BLAKE3 hex the transaction service keeps for a Locks resource it prepared
 * a payment against (`lock_resource_hash` in the `payment.prepare_locks`
 * result): the hash of the canonical bare resource, with the lock id in
 * uppercase Crockford. Null when the policy URI is not a Locks policy URI.
 */
export function preparedLockResourceHash(policyUri: string): string | null {
  const bare = toBareLockResource(policyUri);
  const parts = bare ? /^(.+\/pub\/(?:locks\.app|app\.locks)\/)([^/]+)(\.json)$/.exec(bare) : null;
  if (!parts) return null;
  return bytesToHex(blake3(new TextEncoder().encode(`${parts[1]}${parts[2].toUpperCase()}${parts[3]}`)));
}

/** What `payment.prepare_locks` says the payment was prepared against. */
export type PreparedLockTerms = { lockResourceHash: string; criterionId: string };

/**
 * Whether the listing's current lock is the one the payment was prepared
 * against. The service prepares the checkout-time snapshot, which a seller's
 * later edit of the listing does not move, so a buyer holding the edited
 * listing must not be asked to pay for a lock the order was not prepared for.
 */
export function lockMatchesPreparedTerms(
  prepared: PreparedLockTerms,
  lock: { policyUri: string; criterionId: string },
): boolean {
  return (
    preparedLockResourceHash(lock.policyUri) === prepared.lockResourceHash && lock.criterionId === prepared.criterionId
  );
}

/** Extracts the creator pubky (bare z-base-32) from a public Locks policy URI, or null. */
export function lockPolicyCreator(policyUri: string): string | null {
  return POLICY_URI_PATTERN.exec(policyUri)?.[1] ?? null;
}

/**
 * How a checkout pays when Locks listings are in it, with
 * `paykitServerApi=upstream` in `locks-paykit` mode:
 * - `locks`: every line is a Locks listing. Checkout binds no service
 *   payment method: a `bitcoin` bind would ask the service for its own
 *   Paykit payment request, which upstream Paykit does not serve. The order
 *   page then starts the Locks payment (`beginMarketplaceLocksPayment`) and
 *   `payment.register_locks` hands the payment to the Locks adapter.
 * - `mixed`: Locks and other lines together; refused, never partly bound.
 * - `unavailable`: at least one Locks listing is present, but `PUBKY_RUNTIME_LOCKS_URL`
 *   is not configured in this deployment; refused fail-closed without targeting loopback.
 * - `method`: anything else, and every checkout in the other modes, which
 *   bind the chosen method as before.
 */
export type LocksCheckoutRoute = 'locks' | 'mixed' | 'unavailable' | 'method';

export function locksCheckoutRoute(
  mode: CommerceAdapterMode,
  paykitServerApi: PaykitServerApi,
  items: ReadonlyArray<{ listing: { record: { digitalLock?: unknown } } }>,
  locksConfigured = true,
): LocksCheckoutRoute {
  if (mode !== 'locks-paykit' || items.length === 0) return 'method';
  const locked = items.filter((item) => item.listing.record.digitalLock !== undefined).length;
  if (locked === 0) return 'method';
  if (!locksConfigured) return 'unavailable';
  if (paykitServerApi !== 'upstream') return 'method';
  return locked === items.length ? 'locks' : 'mixed';
}

export const LOCKS_MIXED_CHECKOUT_COPY =
  'Check out digital items unlocked through Locks on their own, apart from other items.';

export const LOCKS_UNAVAILABLE_CHECKOUT_COPY =
  'Digital items unlocked through Locks are not available in this deployment.';

/**
 * The payment states a buyer is shown. This is the whole vocabulary on
 * purpose (upstream contract, implementation-plan "Paykit, Locks, and payment
 * confirmation"): detected/underpaid/overpaid and confirmation counts are
 * internal to Locks/Paykit Server and MUST NOT be surfaced as settled facts —
 * an unconfirmed detection is not a payment. Only the visibly-labeled sandbox
 * may demonstrate the finer-grained simulated states.
 */
export type BuyerVisiblePaymentStatus = 'awaiting_entitlement' | 'confirmed' | 'expired' | 'manual_review';

/**
 * Folds the full payment state machine into the buyer-visible vocabulary:
 * `detected` renders as still-awaiting (the upstream contract keeps
 * detection/confirmation counts internal), everything else maps to itself.
 */
export function buyerVisiblePaymentStatus(state: MarketplacePayment['state']): BuyerVisiblePaymentStatus {
  return state === 'detected' ? 'awaiting_entitlement' : state;
}
