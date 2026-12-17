import { z } from 'zod';
import { getCommerceAdapterMode, getMarketplaceUrl, isDurableCommerceMode } from '@/config/commerce';
import {
  type MarketplaceEditionAttestation,
  marketplaceEditionAttestationSchema,
  type MarketplaceReceiptAttestation,
  marketplaceReceiptAttestationSchema,
  type MarketplaceReviewAttestationPending,
  readReviewAttestationPending,
} from '@/libs/commerce/attestation';
import {
  classifyDigitalReadRefusal,
  DIGITAL_READ_REFUSAL_COPY,
  type MarketplaceOrderDeliveryEmail,
  marketplaceOrderDeliveryEmailSchema,
  type MarketplaceOrderDigitalDelivery,
  marketplaceOrderDigitalDeliverySchema,
  type MarketplaceOrderDigitalEvidence,
  marketplaceOrderDigitalEvidenceSchema,
  type MarketplaceSellerDigitalDelivery,
  marketplaceSellerDigitalDeliverySchema,
} from '@/libs/commerce/digital';
import { marketplacePaymentMethodReasonMessage } from '@/libs/commerce/failure-messages';
import {
  sellerPaymentConfirmationSchema,
  sellerPaymentResolutionSchema,
  sellerPaymentReviewReasonCopy,
  sellerPaymentReviewReasonSchema,
} from '@/libs/commerce/marketplace-payment-review';
import {
  type PaymentMethodFilter,
  type PaymentMethodSellersPage,
  paymentMethodSellersPageSchema,
} from '@/libs/commerce/payment-method-filter';
import {
  type BindDeliveryAddress,
  type PaymentMethodKind,
  type SellerPaymentConfig,
  type SellerPaymentConfigOwnView,
  sellerPaymentConfigOwnViewSchema,
  sellerPaymentConfigSchema,
} from '@/libs/commerce/payment-methods';
import {
  classifyMarketplacePickupRefusal,
  type MarketplaceHealth,
  marketplaceHealthSchema,
  type MarketplacePickupReveal,
  marketplacePickupRevealSchema,
  type MarketplaceSellerPickupDetails,
  marketplaceSellerPickupDetailsSchema,
  parseRawShippingThresholdsCapability,
  PICKUP_REFUSAL_FAILURE_MESSAGES,
  pickupRefusalFailureMessage,
} from '@/libs/commerce/pickup';
import {
  type MarketplacePrivKeysRead,
  marketplacePrivKeysSchema,
  privKeyringFromResponse,
} from '@/libs/commerce/priv-keys';
import {
  type MarketplaceCommand,
  type MarketplaceCommandResponse,
  marketplaceCommandResponseSchema,
} from '@/libs/commerce/transaction-commands';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { toCamelCaseWire, toSnakeCaseWire } from '@/libs/commerce/wire-casing';
import { AuthErrorCode, ClientErrorCode, RateLimitErrorCode, ServerErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { httpResponseToError, safeFetch } from '@/libs/error/error.http';
import { ErrorService } from '@/libs/error/error.types';
import { HttpStatusCode } from '@/libs/http/http.types';
import { linkAbortSignals, withIoDeadline } from '@/libs/http/io-deadline';
import { PARSE_JSON_WITH_BODY_EXCERPT, parseResponseOrThrow } from '@/libs/http/response.utils';
import { marketplaceSessionRequired } from './marketplace-approval-failure';
import { reportMarketplaceNotificationInvalidTypes } from './marketplace-notification-diagnostics';
import { reportMarketplaceOrderParseErrors } from './marketplace-order-diagnostics';
import {
  listingHasSellerReserveAuthority,
  type MarketplaceBidHistory,
  marketplaceBidHistorySchema,
  type MarketplaceDropReadyCheck,
  marketplaceDropReadyCheckSchema,
  type MarketplaceListingProjection,
  marketplaceListingProjectionSchema,
  type MarketplaceNotificationEntry,
  type MarketplaceOffer,
  marketplaceOfferSchema,
  type MarketplaceOrder,
  marketplaceOrderDiagnosticIssues,
  type MarketplaceOrderListResult,
  marketplaceOrderSchema,
  type MarketplaceParticipantOrder,
  type MarketplacePayment,
  marketplacePaymentSchema,
  type MarketplacePublicDrop,
  marketplacePublicDropSchema,
  type MarketplacePublicListingAvailability,
  marketplacePublicListingAvailabilitySchema,
  type MarketplaceReceipt,
  marketplaceReceiptSchema,
  type MarketplaceSellerAnnualLimit,
  marketplaceSellerAnnualLimitSchema,
  type MarketplaceSellerDrop,
  marketplaceSellerDropSchema,
  type MarketplaceSellerListingProjection,
  marketplaceSellerListingProjectionSchema,
  parseMarketplaceNotificationEntries,
  parseMarketplaceOrderList,
  stripSellerReserveAuthorityFields,
} from './marketplace-projections';
import { MarketplaceSessionService } from './marketplace-session';

/** In-memory TTL for public `GET /health` capability responses. */
export const HEALTH_CACHE_TTL_MS = 20_000;
/** Bounded timeout for a single `GET /health` read so a hung socket cannot wedge the single-flight slot. */
const HEALTH_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Command kinds the durable Rust service implements (its envelope contract
 * rejects everything else until it is ported with its tests). Kinds the
 * service does NOT implement are rejected here, before any bytes leave the
 * client, so simulated affordances cannot reach the authority:
 *
 * - `payment.sandbox_advance` exists on the service (it drives the sandbox
 *   payment adapter end to end in its own tests), but this client refuses to
 *   send it as a matter of policy — simulate buttons are sandbox-only.
 * - `payment.prepare_locks` and `payment.register_locks` ARE sent: they prepare and register the buyer's Locks
 *   lifecycle correlation and never advances the payment — the service's
 *   worker independently verifies the Locks lifecycle and confirms exactly
 *   once (ADR-0019 §7). Deployments without Locks configured refuse it.
 * - `message.send` and `notification.*` have no durable tables; messaging
 *   and notification preferences remain sandbox-only.
 */
const TRANSACTION_SERVICE_COMMAND_KINDS: ReadonlySet<MarketplaceCommand['kind']> = new Set([
  'listing.register',
  'listing.sync',
  'inventory.reserve',
  'drop.sync',
  'drop.cancel',
  'drop.release_listings',
  'checkout.create',
  'offer.create',
  'offer.counter',
  'offer.accept',
  'offer.checkout',
  'offer.reject',
  'offer.withdraw',
  'auction.place_bid',
  'auction.close',
  'payment.prepare_locks',
  'payment.register_locks',
  'fulfillment.ship',
  'fulfillment.update_tracking',
  'fulfillment.confirm_delivery',
  // Local pickup (Wave 7 safe subset, §A7): the sealed-details commands and
  // the pickup handover path. The service refuses them on sandbox-payments
  // deployments; this client additionally gates them to durable modes at the
  // application layer.
  'pickup_details.set',
  'pickup_details.clear',
  // Digital delivery seller setup (digital delivery design §6 C1–C5).
  'digital_delivery.set',
  'digital_delivery.clear',
  'order.set_delivery_email',
  'fulfillment.deliver_digital',
  'fulfillment.release_digital',
  'fulfillment.mark_ready',
  'fulfillment.confirm_pickup',
  'order.cancel_request',
  'order.cancel_approve',
  'return.request',
  'return.approve',
  'return.cancel',
  'return.receive',
  'refund.record_external',
  'refund.confirm_destination',
  'review.create',
  'review.update',
  'review.withdraw',
] satisfies MarketplaceCommand['kind'][]);

/** A hung public config read must end in Checkout's retryable failure state, not an endless skeleton. */
const SELLER_PAYMENT_CONFIG_TIMEOUT_MS = 10_000;
/** Bounded deadline for public availability polls so a stalled socket cannot freeze single-flight pollers. */
export const PUBLIC_LISTING_AVAILABILITY_TIMEOUT_MS = 10_000;
/** Default deadline for polled projection reads when the caller does not supply its own AbortSignal. */
export const PROJECTION_READ_TIMEOUT_MS = 15_000;
/** Bounded deadline for polled `listing.sync` registration commands so a hung POST cannot stall listing polling. */
export const LISTING_SYNC_TIMEOUT_MS = 15_000;

/**
 * Transport for the durable Rust Marketplace Transaction Service
 * (`pubky-marketplace-service`). Differences from the sandbox transport are
 * deliberate and load-bearing:
 *
 * - **Identity comes from the session**, never from a header. Requests carry
 *   the opaque bearer token issued by `POST /v1/auth/sessions`; the service
 *   resolves the actor from its stored hash. There is no `x-pubky-actor`.
 * - **Wire casing is snake_case** per ADR-0019 §3. The client's internal
 *   camelCase contracts are converted at this boundary only.
 * - **Role-scoped projection reads.** The service serves listings, offers,
 *   orders (with embedded payment/shipment/return/refund/review
 *   sub-objects), payments, receipts, and notifications; every
 *   endpoint requires the same bearer session as `/v1/commands`, and
 *   participation is enforced server-side in SQL. Deliberate redactions
 *   (ADR-0019 §8): no `delivery_address`, no `locks_bundle_id`, and
 *   notifications carry no `revision`. Conversations and notification preferences
 *   have NO durable tables and are not served at all — those stay sandbox-only.
 */
export class MarketplaceTransactionService {
  private constructor() {}

  static async execute(
    actor: string,
    command: MarketplaceCommand,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<MarketplaceCommandResponse> {
    this.assertTransactionServiceMode('execute');
    if (!TRANSACTION_SERVICE_COMMAND_KINDS.has(command.kind)) {
      throw Err.client(
        ClientErrorCode.BAD_REQUEST,
        `The marketplace transaction service does not support '${command.kind}' commands.`,
        {
          service: ErrorService.Marketplace,
          operation: 'execute',
          context: { kind: command.kind },
        },
      );
    }
    const session = this.requireSession('execute', actor);
    const url = `${getMarketplaceUrl()}/v1/commands`;
    const run = async (signal?: AbortSignal): Promise<MarketplaceCommandResponse> => {
      const response = await safeFetch(
        url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify(toSnakeCaseWire(command)),
          ...(signal ? { signal } : {}),
        },
        ErrorService.Marketplace,
        'execute',
      );
      this.throwIfSessionRejected(response.status, 'execute', session.token);
      const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, 'execute', url);
      const parsed = marketplaceCommandResponseSchema.safeParse(toCamelCaseWire(raw));
      if (!parsed.success) {
        throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned an invalid command response.', {
          service: ErrorService.Marketplace,
          operation: 'execute',
          context: { statusCode: response.status },
        });
      }
      return parsed.data;
    };
    if (options.timeoutMs === undefined) {
      return await run(options.signal);
    }
    return await withIoDeadline(
      async (deadlineSignal) => {
        const linked = linkAbortSignals(deadlineSignal, options.signal);
        try {
          return await run(linked.signal);
        } finally {
          linked.cleanup();
        }
      },
      {
        service: ErrorService.Marketplace,
        operation: 'execute',
        timeoutMs: options.timeoutMs,
      },
    );
  }

  /**
   * `GET /v1/listings/{aggregate_id}`: public catalog data, but still behind
   * the bearer session like every durable read. 404 means the aggregate was
   * never registered with the transaction authority.
   */
  static async getListing(
    actor: string,
    aggregateId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceListingProjection | null> {
    const raw = await this.readProjection('getListing', actor, `/v1/listings/${encodeURIComponent(aggregateId)}`, {
      nullOnNotFound: true,
      signal: options.signal,
    });
    if (raw === null) return null;
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).sellerPubky === actor &&
      listingHasSellerReserveAuthority(raw)
    ) {
      const seller = marketplaceSellerListingProjectionSchema.safeParse(raw);
      const publicInput = seller.success ? seller.data : stripSellerReserveAuthorityFields(raw);
      return this.parseProjection(
        'getListing',
        marketplaceListingProjectionSchema,
        stripSellerReserveAuthorityFields(publicInput),
        'Marketplace returned an invalid listing projection.',
      );
    }
    return this.parseProjection(
      'getListing',
      marketplaceListingProjectionSchema,
      raw,
      'Marketplace returned an invalid listing projection.',
    );
  }

  static async getSellerListing(
    actor: string,
    aggregateId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceSellerListingProjection | null> {
    const raw = await this.readProjection(
      'getSellerListing',
      actor,
      `/v1/listings/${encodeURIComponent(aggregateId)}`,
      {
        nullOnNotFound: true,
        signal: options.signal,
      },
    );
    if (raw === null) return null;
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      (raw as Record<string, unknown>).sellerPubky !== actor
    ) {
      throw Err.auth(AuthErrorCode.FORBIDDEN, 'Only the listing seller may read the private reserve projection.', {
        service: ErrorService.Marketplace,
        operation: 'getSellerListing',
      });
    }
    return this.parseProjection(
      'getSellerListing',
      marketplaceSellerListingProjectionSchema,
      raw,
      'Marketplace returned an invalid seller listing projection.',
    );
  }

  /**
   * `GET /v1/listings/{aggregateId}/bids`: the auction's bid history as the
   * visible price progression (never anyone's proxy maximum), with the live
   * auction terms and the service clock for countdown correction.
   */
  static async getListingBids(actor: string, aggregateId: string): Promise<MarketplaceBidHistory | null> {
    const raw = await this.readProjection(
      'getListingBids',
      actor,
      `/v1/listings/${encodeURIComponent(aggregateId)}/bids`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    return this.parseProjection(
      'getListingBids',
      marketplaceBidHistorySchema,
      raw,
      'Marketplace returned an invalid bid history.',
    );
  }

  /**
   * `GET /v1/sellers/{pubky}/annual-limit`: whether a seller can take another sale under the
   * service's EU annual limit, with the seller's own counters when the caller is the seller.
   */
  static async getSellerAnnualLimit(actor: string, sellerPubky: string): Promise<MarketplaceSellerAnnualLimit> {
    const raw = await this.readProjection(
      'getSellerAnnualLimit',
      actor,
      `/v1/sellers/${encodeURIComponent(sellerPubky)}/annual-limit`,
    );
    return this.parseProjection(
      'getSellerAnnualLimit',
      marketplaceSellerAnnualLimitSchema,
      raw,
      'Marketplace returned an invalid annual-limit read.',
    );
  }

  /** `GET /v1/offers`: offers where the session's pubky is buyer or seller. */
  static async getOffers(actor: string): Promise<MarketplaceOffer[]> {
    const raw = await this.readProjection('getOffers', actor, '/v1/offers');
    return this.parseProjection(
      'getOffers',
      z.object({ offers: z.array(marketplaceOfferSchema) }),
      raw,
      'Marketplace returned invalid offers.',
    ).offers;
  }

  /**
   * `GET /v1/orders`: participant-scoped orders, each carrying its embedded
   * `payment` projection plus shipment/return/refund/review
   * sub-objects. `receipt_id` stays null until payment confirmation issues
   * the durable receipt. Each order is parsed independently so one malformed
   * row surfaces inline diagnostics without hiding valid orders.
   */
  static async getOrderList(
    actor: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceOrderListResult> {
    const raw = await this.readProjection('getOrders', actor, '/v1/orders', { signal: options.signal });
    return parseMarketplaceOrderList(raw, reportMarketplaceOrderParseErrors);
  }

  static async getOrders(
    actor: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceParticipantOrder[]> {
    return (await this.getOrderList(actor, options)).orders;
  }

  /** `GET /v1/payments/{id}`: participants only; foreign payments are 404. */
  static async getPayment(actor: string, paymentId: string): Promise<MarketplacePayment | null> {
    const raw = await this.readProjection('getPayment', actor, `/v1/payments/${encodeURIComponent(paymentId)}`, {
      nullOnNotFound: true,
    });
    if (raw === null) return null;
    const parsed = marketplacePaymentSchema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned an invalid payment.', {
        service: ErrorService.Marketplace,
        operation: 'getPayment',
        context: {
          parseIssues: marketplaceOrderDiagnosticIssues(parsed.error.issues, 'payment'),
        },
      });
    }
    return parsed.data;
  }

  /** `GET /v1/receipts/{id}`: issuer and recipient only; foreign receipts are 404. */
  static async getReceipt(actor: string, receiptId: string): Promise<MarketplaceReceipt | null> {
    const raw = await this.readProjection('getReceipt', actor, `/v1/receipts/${encodeURIComponent(receiptId)}`, {
      nullOnNotFound: true,
    });
    if (raw === null) return null;
    return this.parseProjection(
      'getReceipt',
      marketplaceReceiptSchema,
      raw,
      'Marketplace returned an invalid receipt.',
    );
  }

  /** `GET /v1/orders/{id}`: participant-scoped order read; foreign orders are 404. */
  static async getOrder(
    actor: string,
    orderId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceOrder | null> {
    const raw = await this.readProjection('getOrder', actor, `/v1/orders/${encodeURIComponent(orderId)}`, {
      nullOnNotFound: true,
      noStore: true,
      signal: options.signal,
    });
    if (raw === null) return null;
    const parsed = marketplaceOrderSchema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned an invalid order.', {
        service: ErrorService.Marketplace,
        operation: 'getOrder',
        context: {
          parseIssues: marketplaceOrderDiagnosticIssues(parsed.error.issues, 'order'),
        },
      });
    }
    return parsed.data;
  }

  /**
   * `GET /v1/orders/{id}/pickup-details` (local pickup §A3): the paying
   * buyer's per-line reveal of the PINNED pickup-details snapshot recorded
   * at payment — never the listing's current details — with the
   * version-change and withdrawn-by-seller flags. Buyer only; the service
   * re-evaluates the entitlement (durable payment fact + terminal cutoff)
   * on every read and answers `Cache-Control: no-store`.
   *
   * The revealed details are restricted personal data: they are returned in
   * their self-redacting wrapper, held IN MEMORY ONLY, and are never
   * persisted to Dexie or any store (§A1). This module never logs the
   * response body.
   *
   * Refusals are typed: the service's INVALID_STATE answers map to
   * `Err.client(CONFLICT)` carrying the classified
   * `context.refusal` (`pickup_unavailable` for the key-absent /
   * sandbox-payments deployment boundary, `no_pinned_details` for the empty
   * reveal, `sandbox_confirmed`, `order_terminal`, `payment_unconfirmed`,
   * `not_pickup_order`); a non-buyer maps to `Err.auth(FORBIDDEN)` and an
   * absent/foreign order to `Err.client(NOT_FOUND)`.
   */
  static async getOrderPickupDetails(actor: string, orderId: string): Promise<MarketplacePickupReveal> {
    const raw = await this.readPickupEntitled(
      'getOrderPickupDetails',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/pickup-details`,
    );
    return this.parseProjection(
      'getOrderPickupDetails',
      marketplacePickupRevealSchema,
      raw,
      'Marketplace returned an invalid pickup-details reveal.',
    );
  }

  /**
   * `GET /v1/listings/{aggregate_id}/pickup-details` (§A4): the seller's
   * owner read — their own current details alongside the surviving version
   * counter, so the next `pickup_details.set` can compare-and-swap without
   * a hidden second read. After a clear, `current` is null and the counter
   * still answers. Seller only; a foreign or absent listing maps to
   * `Err.client(NOT_FOUND)`.
   */
  static async getListingPickupDetails(actor: string, aggregateId: string): Promise<MarketplaceSellerPickupDetails> {
    const raw = await this.readPickupEntitled(
      'getListingPickupDetails',
      actor,
      `/v1/listings/${encodeURIComponent(aggregateId)}/pickup-details`,
    );
    return this.parseProjection(
      'getListingPickupDetails',
      marketplaceSellerPickupDetailsSchema,
      raw,
      'Marketplace returned an invalid seller pickup-details read.',
    );
  }

  /**
   * The seller's owner read of their listing's digital delivery (digital
   * delivery design §2, §6 C5): the current delivery as set, the version
   * counter for the next set, and the live orders pinning each version. The
   * seller's own link or text is held in memory only.
   */
  static async getListingDigitalDelivery(
    actor: string,
    aggregateId: string,
  ): Promise<MarketplaceSellerDigitalDelivery> {
    const raw = await this.readDigitalEntitled(
      'getListingDigitalDelivery',
      actor,
      `/v1/listings/${encodeURIComponent(aggregateId)}/digital-delivery`,
    );
    return this.parseProjection(
      'getListingDigitalDelivery',
      marketplaceSellerDigitalDeliverySchema,
      raw,
      'Marketplace returned an invalid seller digital-delivery read.',
    );
  }

  /**
   * `GET /v1/orders/{id}/digital-delivery/{line_index}` (digital delivery
   * design §4.2, §6 D5–D11): the paying buyer's pinned payload for ONE
   * instant line. Each read releases and records access for that line only
   * (an opened line stays sold on cancel, E8), so it is issued only when the
   * buyer opens it. Refusals (`not_paid`, `delivery_ended`,
   * `sandbox_confirmed`, `rate_limited`, unavailable) are typed as in the
   * owner read; a seller maps to FORBIDDEN, and an outsider or a line with no
   * download to NOT_FOUND.
   */
  static async getOrderDigitalDelivery(
    actor: string,
    orderId: string,
    lineIndex: number,
  ): Promise<MarketplaceOrderDigitalDelivery> {
    const raw = await this.readDigitalEntitled(
      'getOrderDigitalDelivery',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/digital-delivery/${lineIndex}`,
    );
    return this.parseProjection(
      'getOrderDigitalDelivery',
      marketplaceOrderDigitalDeliverySchema,
      raw,
      'Marketplace returned an invalid digital-delivery read.',
    );
  }

  /**
   * `GET /v1/orders/{id}/delivery-email` (§4.3, §6 F5–F10): the address an
   * email-kind order is sent to, and when the seller marked it emailed.
   * `email_missing` (purged, or never stored) is a typed refusal.
   */
  static async getOrderDeliveryEmail(actor: string, orderId: string): Promise<MarketplaceOrderDeliveryEmail> {
    const raw = await this.readDigitalEntitled(
      'getOrderDeliveryEmail',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/delivery-email`,
    );
    return this.parseProjection(
      'getOrderDeliveryEmail',
      marketplaceOrderDeliveryEmailSchema,
      raw,
      'Marketplace returned an invalid delivery-email read.',
    );
  }

  /**
   * `GET /v1/orders/{id}/digital-evidence` (§3 "Seller's orders"): the
   * seller's delivery evidence on their digital order. Seller only; anyone
   * else is NOT_FOUND.
   */
  static async getOrderDigitalEvidence(actor: string, orderId: string): Promise<MarketplaceOrderDigitalEvidence> {
    const raw = await this.readDigitalEntitled(
      'getOrderDigitalEvidence',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/digital-evidence`,
    );
    return this.parseProjection(
      'getOrderDigitalEvidence',
      marketplaceOrderDigitalEvidenceSchema,
      raw,
      'Marketplace returned an invalid digital-evidence read.',
    );
  }

  /**
   * One bearer-authenticated digital read (`no-store` on both sides). A
   * refusal becomes a typed `Err.client` carrying only the refusal reason
   * from the fixed set and the status; the service's message, which can
   * describe the order, is never copied. The body is parsed locally so no
   * parse error can attach an excerpt of a link, text or key.
   */
  private static async readDigitalEntitled(operation: string, actor: string, path: string): Promise<unknown> {
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}${path}`;
    const response = await safeFetch(
      url,
      { method: 'GET', headers: { authorization: `Bearer ${session.token}` }, cache: 'no-store' },
      ErrorService.Marketplace,
      operation,
    );
    this.throwIfSessionRejected(response.status, operation, session.token);
    if (!response.ok) {
      throw await this.digitalReadRefusal(response, operation);
    }
    const text = await response.text();
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw Err.server(
        ServerErrorCode.INVALID_RESPONSE,
        'Marketplace returned an unreadable digital-delivery response.',
        {
          service: ErrorService.Marketplace,
          operation,
          context: { statusCode: response.status },
        },
      );
    }
    return toCamelCaseWire(raw);
  }

  private static async digitalReadRefusal(response: Response, operation: string): Promise<Error> {
    let code: string | undefined;
    let reason: unknown;
    try {
      const body = (await response.json()) as { error?: { code?: unknown; reason?: unknown } };
      code = typeof body.error?.code === 'string' ? body.error.code : undefined;
      reason = body.error?.reason;
    } catch {
      code = undefined;
    }
    const refusal = classifyDigitalReadRefusal(reason);
    const context = { statusCode: response.status, ...(refusal ? { refusal } : {}) };
    if (code === 'NOT_FOUND' || response.status === 404) {
      return Err.client(ClientErrorCode.NOT_FOUND, DIGITAL_READ_REFUSAL_COPY.not_found, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (refusal === 'rate_limited') {
      return Err.rateLimit(RateLimitErrorCode.RATE_LIMITED, DIGITAL_READ_REFUSAL_COPY.rate_limited, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (refusal) {
      return Err.client(ClientErrorCode.CONFLICT, DIGITAL_READ_REFUSAL_COPY[refusal], {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (code === 'UNAUTHORIZED' || response.status === 403) {
      return Err.auth(AuthErrorCode.FORBIDDEN, DIGITAL_READ_REFUSAL_COPY.failed, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    return Err.server(ServerErrorCode.INVALID_RESPONSE, DIGITAL_READ_REFUSAL_COPY.failed, {
      service: ErrorService.Marketplace,
      operation,
      context,
    });
  }

  private static healthCache: { url: string; value: MarketplaceHealth; expiresAt: number } | null = null;
  private static healthInFlight: { url: string; promise: Promise<MarketplaceHealth> } | null = null;

  /** Clears the in-memory `/health` TTL and in-flight cache (for tests and explicit resets). */
  static resetHealthCache(): void {
    this.healthCache = null;
    this.healthInFlight = null;
  }

  /**
   * `GET /health` — deliberately public (no bearer): the service's
   * health/capability surface. `pickupAvailable` is on iff the deployment
   * has the pickup sealing key configured AND sandbox payments are disabled
   * (§A7); the client hides the pickup option everywhere when it is off.
   *
   * Cached in memory for 20 seconds with single-flight deduplication so
   * concurrent capability checks (e.g. Checkout mount) share one request.
   */
  static async getHealth(): Promise<MarketplaceHealth> {
    this.assertTransactionServiceMode('getHealth');
    const url = `${getMarketplaceUrl()}/health`;
    const now = Date.now();
    if (this.healthCache && this.healthCache.url === url && this.healthCache.expiresAt > now) {
      return this.healthCache.value;
    }
    if (this.healthInFlight && this.healthInFlight.url === url) {
      return await this.healthInFlight.promise;
    }
    const promise = withIoDeadline(
      async (signal) => {
        const response = await safeFetch(url, { method: 'GET', signal }, ErrorService.Marketplace, 'getHealth');
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw httpResponseToError(response, ErrorService.Marketplace, 'getHealth', url);
        }
        const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, 'getHealth', url);
        const shippingThresholds = parseRawShippingThresholdsCapability(raw);
        const parsedBase = this.parseProjection(
          'getHealth',
          marketplaceHealthSchema,
          toCamelCaseWire(raw),
          'Marketplace returned an invalid health read.',
        );
        const parsed: MarketplaceHealth = parsedBase.capabilities
          ? {
              ...parsedBase,
              capabilities: {
                ...parsedBase.capabilities,
                shippingThresholds,
              },
            }
          : parsedBase;
        if (!signal.aborted) {
          this.healthCache = { url, value: parsed, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS };
        }
        return parsed;
      },
      {
        service: ErrorService.Marketplace,
        operation: 'getHealth',
        timeoutMs: HEALTH_REQUEST_TIMEOUT_MS,
      },
    ).finally(() => {
      if (this.healthInFlight?.promise === promise) this.healthInFlight = null;
    });
    this.healthInFlight = { url, promise };
    return await promise;
  }

  /**
   * One bearer-authenticated entitled-details read with the pickup refusal
   * mapping of §A3/§A7 applied before the generic HTTP error mapping: the
   * service answers refusals as `{ok:false, error:{code, message}}` with
   * the wire code carrying the HTTP status (403 buyer-only, 404
   * absent/foreign, 409 INVALID_STATE for every pickup refusal).
   */
  private static async readPickupEntitled(operation: string, actor: string, path: string): Promise<unknown> {
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}${path}`;
    const response = await safeFetch(
      url,
      // `cache: 'no-store'` mirrors the service's `Cache-Control: no-store`
      // response header (WEB-03) on the request side: revealed details must
      // never sit in the browser's HTTP cache either.
      { method: 'GET', headers: { authorization: `Bearer ${session.token}` }, cache: 'no-store' },
      ErrorService.Marketplace,
      operation,
    );
    this.throwIfSessionRejected(response.status, operation, session.token);
    if (!response.ok) {
      await this.throwPickupRefusal(response, operation);
    }
    const raw = await this.parsePickupEntitledBody(response, operation);
    return toCamelCaseWire(raw);
  }

  /**
   * Reads and parses an entitled-details body WITHOUT the generic
   * `parseResponseOrThrow`: even with excerpts opt-in off, a `cause` on the
   * generic path used to carry V8 parse-error text. Pickup plaintext must
   * never appear in logs. The body is read locally and any parse failure throws
   * INVALID_RESPONSE with NO excerpt: the context carries the status code
   * only.
   */
  private static async parsePickupEntitledBody(response: Response, operation: string): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // No `cause`: a V8 parse-error message can embed a window of the source
      // text — here the revealed pickup plaintext — and Sentry's linkedErrors
      // would attach it. The status-code context is enough.
      throw Err.server(
        ServerErrorCode.INVALID_RESPONSE,
        'Marketplace returned an unreadable pickup-details response.',
        {
          service: ErrorService.Marketplace,
          operation,
          context: { statusCode: response.status },
        },
      );
    }
  }

  /**
   * Maps an entitled-read failure body to a typed `Err.*`. Classify the
   * service's stable INVALID_STATE message locally, then throw a client-owned
   * string from `PICKUP_REFUSAL_FAILURE_MESSAGES` — never copy `error.message`,
   * which can echo request content or sealed pickup details into logs and the
   * reporter. Falls through (returns) when the body is not the service's
   * refusal shape, letting the generic response parser report it.
   */
  private static async throwPickupRefusal(response: Response, operation: string): Promise<void> {
    let code: string | undefined;
    let message: string | undefined;
    try {
      const body = (await response.clone().json()) as { error?: { code?: unknown; message?: unknown } };
      code = typeof body.error?.code === 'string' ? body.error.code : undefined;
      message = typeof body.error?.message === 'string' ? body.error.message : undefined;
    } catch {
      return; // A non-JSON failure body falls through to the generic parse error.
    }
    if (!code || !message) return;
    if (code === 'NOT_FOUND') {
      throw Err.client(ClientErrorCode.NOT_FOUND, PICKUP_REFUSAL_FAILURE_MESSAGES.not_found, {
        service: ErrorService.Marketplace,
        operation,
        context: { statusCode: response.status },
      });
    }
    if (code === 'UNAUTHORIZED') {
      throw Err.auth(AuthErrorCode.FORBIDDEN, PICKUP_REFUSAL_FAILURE_MESSAGES.forbidden, {
        service: ErrorService.Marketplace,
        operation,
        context: { statusCode: response.status },
      });
    }
    if (code === 'INVALID_STATE') {
      const refusal = classifyMarketplacePickupRefusal(message);
      throw Err.client(ClientErrorCode.CONFLICT, pickupRefusalFailureMessage(refusal), {
        service: ErrorService.Marketplace,
        operation,
        context: { statusCode: response.status, refusal },
      });
    }
  }

  /**
   * `GET /v1/sellers/{pubky}/band-consent`: the seller's standing
   * amount-band consent (ratified D2, ADR 0024). Readable by any
   * authenticated session — it is a disclosure preference, not private
   * order data — so a buyer's review dialog can honestly decide whether to
   * surface the per-review band opt-in. Absent row means false.
   */
  static async getBandConsent(actor: string, sellerPubky: string): Promise<boolean> {
    const raw = await this.readProjection(
      'getBandConsent',
      actor,
      `/v1/sellers/${encodeURIComponent(sellerPubky)}/band-consent`,
    );
    return this.parseProjection(
      'getBandConsent',
      z.object({ sellerPubky: commercePubkySchema, allowsAmountBand: z.boolean() }),
      raw,
      'Marketplace returned an invalid band-consent read.',
    ).allowsAmountBand;
  }

  /**
   * `GET /v1/orders/{id}/review-attestation`: the caller's own stored
   * purchase attestation for the order — idempotent re-fetch for
   * re-publication (issuance is deterministic per order+reviewer). Null when
   * the caller has not reviewed the order or the deployment issues no
   * attestations. While a double-blind window withholds it, the answer is
   * the `{ status: "pending", releaseAt }` the route sends.
   */
  static async getReviewAttestation(
    actor: string,
    orderId: string,
  ): Promise<unknown | MarketplaceReviewAttestationPending | null> {
    const raw = await this.readProjection(
      'getReviewAttestation',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/review-attestation`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    const pending = readReviewAttestationPending(raw);
    if (pending !== null) return pending;
    return this.parseProjection(
      'getReviewAttestation',
      z.object({ attestation: z.object({ jws: z.string().min(32) }).passthrough() }),
      raw,
      'Marketplace returned an invalid review attestation.',
    ).attestation;
  }

  /**
   * `GET /v1/orders/{id}/review-attestations`: every purchase attestation
   * the caller was issued for the order, one per reviewed listing in line
   * order and all sharing the order's `order_ref`. Idempotent re-fetch for
   * re-publication of any item record. Empty when the caller has reviewed
   * nothing or the deployment issues no attestations; null when the order is
   * unknown or foreign. While a double-blind window withholds them, the
   * answer is the `{ status: "pending", releaseAt }` the route sends.
   */
  static async getReviewAttestations(
    actor: string,
    orderId: string,
  ): Promise<unknown[] | MarketplaceReviewAttestationPending | null> {
    const raw = await this.readProjection(
      'getReviewAttestations',
      actor,
      `/v1/orders/${encodeURIComponent(orderId)}/review-attestations`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    const pending = readReviewAttestationPending(raw);
    if (pending !== null) return pending;
    return this.parseProjection(
      'getReviewAttestations',
      z.object({
        attestations: z.array(z.object({ listingId: z.string().min(1), jws: z.string().min(32) }).passthrough()),
      }),
      raw,
      'Marketplace returned invalid review attestations.',
    ).attestations;
  }

  /**
   * `GET /v1/receipts/{id}/attestation`: the compact JWS the service's
   * attestor signs over the receipt's facts (participants, order/receipt
   * ids, total, `paid_at`), for the portable receipt document the buyer or
   * seller publishes to their own homeserver. Issuance is deterministic per
   * receipt, so re-fetching for re-publication is idempotent. Null when the
   * receipt is absent/foreign or the deployment has no attestor.
   */
  static async getReceiptAttestation(actor: string, receiptId: string): Promise<MarketplaceReceiptAttestation | null> {
    const raw = await this.readProjection(
      'getReceiptAttestation',
      actor,
      `/v1/receipts/${encodeURIComponent(receiptId)}/attestation`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    return this.parseProjection(
      'getReceiptAttestation',
      z.object({ receiptAttestation: marketplaceReceiptAttestationSchema }),
      raw,
      'Marketplace returned an invalid receipt attestation.',
    ).receiptAttestation;
  }

  /**
   * `GET /v1/me/priv-keys`: the session owner's `/priv` data keys. The
   * service releases them only to a session whose grant covers
   * `/priv/pubky.app/` with read and write; it answers 403 `needs_reauth`
   * otherwise and 503 `priv_keys_unavailable` when the deployment holds no
   * sealing key. Never cached: the request asks for `no-store`.
   */
  static async getPrivKeys(actor: string): Promise<MarketplacePrivKeysRead> {
    const operation = 'getPrivKeys';
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}/v1/me/priv-keys`;
    const response = await safeFetch(
      url,
      { method: 'GET', headers: { authorization: `Bearer ${session.token}` }, cache: 'no-store' },
      ErrorService.Marketplace,
      operation,
    );
    this.throwIfSessionRejected(response.status, operation, session.token);
    if (
      response.status === HttpStatusCode.FORBIDDEN ||
      response.status === HttpStatusCode.SERVICE_UNAVAILABLE ||
      response.status === HttpStatusCode.CONFLICT
    ) {
      const code = await response
        .clone()
        .json()
        .then((body: unknown) => z.object({ error: z.object({ code: z.string() }) }).parse(body).error.code)
        .catch(() => null);
      if (response.status === HttpStatusCode.CONFLICT && code === 'custody_released') return { kind: 'released' };
      if (response.status === HttpStatusCode.FORBIDDEN && code === 'needs_reauth') return { kind: 'needs_reauth' };
      if (response.status === HttpStatusCode.SERVICE_UNAVAILABLE && code === 'priv_keys_unavailable') {
        return { kind: 'unavailable' };
      }
    }
    if (!response.ok) throw httpResponseToError(response, ErrorService.Marketplace, operation, url);
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, operation, url);
    const parsed = this.parseProjection(
      operation,
      marketplacePrivKeysSchema,
      toCamelCaseWire(raw),
      'Marketplace returned invalid private data keys.',
    );
    const keyring = privKeyringFromResponse(parsed, actor);
    if (!keyring) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned invalid private data keys.', {
        service: ErrorService.Marketplace,
        operation,
      });
    }
    return { kind: 'keys', keyring };
  }

  /**
   * `POST /v1/me/priv-keys/release`: asks the service to drop its sealed
   * copies of the owner's data keys, named by `keyIds`, after the owner's own
   * wrapped copies were written and read back (priv-encryption Phase 4). The
   * service refuses with 409 `key_set_changed` when `keyIds` is not exactly the
   * set it holds, so a key issued since the read is never dropped unseen. After
   * a release the service answers key reads with `custody_released` and never
   * creates a key for that owner again. Repeating a completed release succeeds.
   * Resolves `released` once the service holds no key for the owner;
   * `needs_reauth` and `unavailable` mirror {@link getPrivKeys}; `key_set_changed`
   * tells the caller to read the keys again.
   */
  static async releasePrivKeyCustody(
    actor: string,
    keyIds: readonly string[],
  ): Promise<'released' | 'needs_reauth' | 'unavailable' | 'key_set_changed'> {
    const operation = 'releasePrivKeyCustody';
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}/v1/me/priv-keys/release`;
    const response = await safeFetch(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ key_ids: keyIds }),
        cache: 'no-store',
      },
      ErrorService.Marketplace,
      operation,
    );
    this.throwIfSessionRejected(response.status, operation, session.token);
    if (response.ok) {
      const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, operation, url);
      this.parseProjection(
        operation,
        z.object({ released: z.literal(true) }).passthrough(),
        toCamelCaseWire(raw),
        'Marketplace returned an invalid private key release.',
      );
      return 'released';
    }
    const code = await response
      .clone()
      .json()
      .then((body: unknown) => z.object({ error: z.object({ code: z.string() }) }).parse(body).error.code)
      .catch(() => null);
    if (response.status === HttpStatusCode.FORBIDDEN && code === 'needs_reauth') return 'needs_reauth';
    if (response.status === HttpStatusCode.SERVICE_UNAVAILABLE && code === 'priv_keys_unavailable') {
      return 'unavailable';
    }
    if (response.status === HttpStatusCode.CONFLICT && code === 'key_set_changed') return 'key_set_changed';
    throw httpResponseToError(response, ErrorService.Marketplace, operation, url);
  }

  /**
   * `GET /v0/drops/{seller}/{dropId}` — deliberately public (no bearer):
   * the transaction service's authoritative drop state, with stock
   * redaction applied server-side and `serverTime` for countdown
   * correction. Null when the drop is not registered.
   */
  static async getPublicDrop(sellerPubky: string, dropId: string): Promise<MarketplacePublicDrop | null> {
    this.assertTransactionServiceMode('getPublicDrop');
    const url = `${getMarketplaceUrl()}/v0/drops/${encodeURIComponent(sellerPubky)}/${encodeURIComponent(dropId)}`;
    const response = await safeFetch(url, { method: 'GET' }, ErrorService.Marketplace, 'getPublicDrop');
    if (response.status === 404) return null;
    const raw = await parseResponseOrThrow<unknown>(
      response,
      ErrorService.Marketplace,
      'getPublicDrop',
      url,
      PARSE_JSON_WITH_BODY_EXCERPT,
    );
    return this.parseProjection(
      'getPublicDrop',
      z.object({ drop: marketplacePublicDropSchema }),
      toCamelCaseWire(raw),
      'Marketplace returned an invalid public drop projection.',
    ).drop;
  }

  /**
   * `GET /v0/listings/{seller}/{listingId}/availability` — deliberately
   * public (no bearer): the listing's stock state, so a viewer whose
   * marketplace session has lapsed still sees another buyer's hold. Null when
   * the listing is unknown or removed.
   */
  static async getPublicListingAvailability(
    sellerPubky: string,
    listingId: string,
  ): Promise<MarketplacePublicListingAvailability | null> {
    this.assertTransactionServiceMode('getPublicListingAvailability');
    const url = `${getMarketplaceUrl()}/v0/listings/${encodeURIComponent(sellerPubky)}/${encodeURIComponent(listingId)}/availability`;
    return await withIoDeadline(
      async (signal) => {
        const response = await safeFetch(
          url,
          { method: 'GET', signal },
          ErrorService.Marketplace,
          'getPublicListingAvailability',
        );
        if (response.status === 404) return null;
        const raw = await parseResponseOrThrow<unknown>(
          response,
          ErrorService.Marketplace,
          'getPublicListingAvailability',
          url,
          PARSE_JSON_WITH_BODY_EXCERPT,
        );
        return this.parseProjection(
          'getPublicListingAvailability',
          marketplacePublicListingAvailabilitySchema,
          toCamelCaseWire(raw),
          'Marketplace returned an invalid listing availability.',
        );
      },
      {
        service: ErrorService.Marketplace,
        operation: 'getPublicListingAvailability',
        timeoutMs: PUBLIC_LISTING_AVAILABILITY_TIMEOUT_MS,
      },
    );
  }

  /** `GET /v1/drops/{aggregateId}` — the seller's own full-detail drop read. */
  static async getDrop(actor: string, aggregateId: string): Promise<MarketplaceSellerDrop | null> {
    const raw = await this.readProjection('getDrop', actor, `/v1/drops/${encodeURIComponent(aggregateId)}`, {
      nullOnNotFound: true,
      noStore: true,
    });
    if (raw === null) return null;
    return this.parseProjection(
      'getDrop',
      z.object({ drop: marketplaceSellerDropSchema }),
      raw,
      'Marketplace returned an invalid drop projection.',
    ).drop;
  }

  /** `GET /v1/drops/{aggregateId}/me` — the buyer's ready-check allowance. */
  static async getDropReadyCheck(actor: string, aggregateId: string): Promise<MarketplaceDropReadyCheck | null> {
    const raw = await this.readProjection(
      'getDropReadyCheck',
      actor,
      `/v1/drops/${encodeURIComponent(aggregateId)}/me`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    return this.parseProjection(
      'getDropReadyCheck',
      marketplaceDropReadyCheckSchema,
      raw,
      'Marketplace returned an invalid drop ready-check.',
    );
  }

  /**
   * `GET /v1/receipts/{id}/edition-attestation`: the deterministic
   * `pubky-drop-edition+v1` JWS for a paid drop order's receipt. Null for
   * non-drop orders, absent/foreign receipts, or attestor-less deployments.
   */
  static async getEditionAttestation(actor: string, receiptId: string): Promise<MarketplaceEditionAttestation | null> {
    const raw = await this.readProjection(
      'getEditionAttestation',
      actor,
      `/v1/receipts/${encodeURIComponent(receiptId)}/edition-attestation`,
      { nullOnNotFound: true },
    );
    if (raw === null) return null;
    return this.parseProjection(
      'getEditionAttestation',
      z.object({ editionAttestation: marketplaceEditionAttestationSchema }),
      raw,
      'Marketplace returned an invalid edition attestation.',
    ).editionAttestation;
  }

  /**
   * `GET /v1/notifications`: recipient-scoped delivered outbox rows. They
   * carry no `revision` — there is no notification command surface on the
   * durable service, so nothing can mark them read.
   */
  static async getNotifications(actor: string): Promise<MarketplaceNotificationEntry[]> {
    const raw = await this.readProjection('getNotifications', actor, '/v1/notifications');
    return parseMarketplaceNotificationEntries(raw, reportMarketplaceNotificationInvalidTypes);
  }

  /**
   * Performs one bearer-authenticated projection read and returns the
   * camelCased body. Returns null for a 404 only when the endpoint is a
   * single-object read (`nullOnNotFound`), where the service deliberately
   * answers 404 for absent AND foreign aggregates; and for a 403 only when
   * the endpoint is role-gated (`nullOnForbidden`), where 403 means "the
   * session's pubky does not hold the required role".
   */
  /**
   * `GET /v0/sellers/{pubky}/payment-config` — deliberately public (no
   * bearer): buyers see a seller's available rails before committing to an
   * order. `bitcoinAvailable` is service-verified against paykit-server
   * (enabled AND actually claimed); a paykit outage surfaces as an error,
   * never a silent `false`. The response carries availability booleans
   * only, never the seller's PayPal email.
   */
  static async getSellerPaymentConfig(sellerPubky: string): Promise<SellerPaymentConfig> {
    this.assertTransactionServiceMode('getSellerPaymentConfig');
    const url = `${getMarketplaceUrl()}/v0/sellers/${encodeURIComponent(sellerPubky)}/payment-config`;
    const response = await safeFetch(
      url,
      { method: 'GET', signal: AbortSignal.timeout(SELLER_PAYMENT_CONFIG_TIMEOUT_MS) },
      ErrorService.Marketplace,
      'getSellerPaymentConfig',
    );
    await this.throwPaymentMethodError(response, 'getSellerPaymentConfig');
    // No body excerpt: a service that predates the boolean rails sends the
    // seller's PayPal email in this body.
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, 'getSellerPaymentConfig', url);
    return this.parseProjection(
      'getSellerPaymentConfig',
      sellerPaymentConfigSchema,
      toCamelCaseWire(raw),
      'Marketplace returned an invalid seller payment configuration.',
    );
  }

  /**
   * `GET /v0/payment-methods/{method}/sellers` — deliberately public (no
   * bearer): one page of the sellers whose stored configuration has `method`
   * enabled, for the marketplace payment-method filter. Seller keys only.
   */
  static async getPaymentMethodSellers(
    method: PaymentMethodFilter,
    after: string | null,
  ): Promise<PaymentMethodSellersPage> {
    this.assertTransactionServiceMode('getPaymentMethodSellers');
    const query = after ? `?after=${encodeURIComponent(after)}` : '';
    const url = `${getMarketplaceUrl()}/v0/payment-methods/${encodeURIComponent(method)}/sellers${query}`;
    const response = await safeFetch(
      url,
      { method: 'GET', signal: AbortSignal.timeout(SELLER_PAYMENT_CONFIG_TIMEOUT_MS) },
      ErrorService.Marketplace,
      'getPaymentMethodSellers',
    );
    await this.throwPaymentMethodError(response, 'getPaymentMethodSellers');
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, 'getPaymentMethodSellers', url);
    return this.parseProjection(
      'getPaymentMethodSellers',
      paymentMethodSellersPageSchema,
      toCamelCaseWire(raw),
      'Marketplace returned an invalid payment-method seller page.',
    );
  }

  /**
   * `GET /v0/sellers/me/payment-config` — the seller's own STORED
   * configuration (no paykit availability lookup). `null` when nothing was
   * ever saved.
   */
  static async getMyPaymentConfig(actor: string): Promise<SellerPaymentConfigOwnView | null> {
    const raw = await this.readProjection('getMyPaymentConfig', actor, '/v0/sellers/me/payment-config');
    const parsed = this.parseProjection(
      'getMyPaymentConfig',
      z.object({ paymentConfig: sellerPaymentConfigOwnViewSchema.nullable() }),
      raw,
      'Marketplace returned an invalid payment configuration.',
    );
    return parsed.paymentConfig;
  }

  /**
   * `PUT /v0/sellers/me/payment-config` — the seller's own rails.
   */
  static async putMyPaymentConfig(
    actor: string,
    input: {
      bitcoinEnabled: boolean;
      paypalMerchantEmail: string | null;
      usdtEnabled?: boolean;
    },
  ): Promise<SellerPaymentConfigOwnView> {
    const raw = await this.paymentMethodRequest('putMyPaymentConfig', actor, '/v0/sellers/me/payment-config', {
      method: 'PUT',
      body: input,
    });
    const parsed = this.parseProjection(
      'putMyPaymentConfig',
      z.object({ paymentConfig: sellerPaymentConfigOwnViewSchema }),
      raw,
      'Marketplace returned an invalid payment configuration response.',
    );
    return parsed.paymentConfig;
  }

  /**
   * `POST /v0/orders/{id}/payment-method` — one-shot buyer binding. Binding
   * `bitcoin` creates the signed Paykit payment request inside the same
   * transaction, so a paykit refusal leaves the order unbound and retryable.
   */
  static async bindPaymentMethod(
    actor: string,
    orderId: string,
    method: PaymentMethodKind,
    delivery?: BindDeliveryAddress,
  ): Promise<MarketplaceOrder> {
    const raw = await this.paymentMethodRequest(
      'bindPaymentMethod',
      actor,
      `/v0/orders/${encodeURIComponent(orderId)}/payment-method`,
      { method: 'POST', body: { method, ...delivery }, boundPaymentMethod: method },
    );
    return this.parseOrderEnvelope('bindPaymentMethod', raw);
  }

  /** `POST /v0/orders/{id}/fiat/mark-paid` — buyer's PayPal payment report; never advances the payment itself. */
  static async markFiatPaid(actor: string, orderId: string, transactionRef?: string): Promise<MarketplaceOrder> {
    const raw = await this.paymentMethodRequest(
      'markFiatPaid',
      actor,
      `/v0/orders/${encodeURIComponent(orderId)}/fiat/mark-paid`,
      { method: 'POST', body: transactionRef ? { transactionRef } : {} },
    );
    return this.parseOrderEnvelope('markFiatPaid', raw);
  }

  /**
   * `POST /v0/orders/{id}/fiat/confirm-received` — the seller's confirmation pays a PayPal order.
   * `releaseDigital` also releases its instant digital lines when they wait for the seller.
   */
  static async confirmFiatReceived(
    actor: string,
    orderId: string,
    releaseDigital = false,
    options: { signal?: AbortSignal } = {},
  ): Promise<MarketplaceOrder> {
    const raw = await this.paymentMethodRequest(
      'confirmFiatReceived',
      actor,
      `/v0/orders/${encodeURIComponent(orderId)}/fiat/confirm-received`,
      { method: 'POST', body: releaseDigital ? { releaseDigital: true } : {}, signal: options.signal },
    );
    return this.parseOrderEnvelope('confirmFiatReceived', raw);
  }

  static async confirmBitcoinPayment(
    actor: string,
    orderId: string,
    reason?: string,
    releaseDigital = false,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ order: MarketplaceOrder | null; confirmation: z.infer<typeof sellerPaymentConfirmationSchema> }> {
    const raw = await this.paymentMethodRequest(
      'confirmBitcoinPayment',
      actor,
      `/v0/orders/${encodeURIComponent(orderId)}/confirm-bitcoin-payment`,
      {
        method: 'POST',
        body: { ...(reason ? { reason } : {}), ...(releaseDigital ? { releaseDigital: true } : {}) },
        signal: options.signal,
      },
    );
    const parsed = this.parseProjection(
      'confirmBitcoinPayment',
      z.object({
        ok: z.literal(true),
        order: marketplaceOrderSchema.nullable().optional(),
        confirmation: sellerPaymentConfirmationSchema,
      }),
      raw,
      'Marketplace returned an invalid Bitcoin payment confirmation.',
    );
    return { order: parsed.order ?? null, confirmation: parsed.confirmation };
  }

  static async resolveBitcoinPayment(
    actor: string,
    orderId: string,
    input: {
      outcome: 'paid' | 'refunded' | 'abandoned';
      reason?: string;
      externalRefundReference?: string;
    },
    idempotencyKey: string,
  ): Promise<{ order: MarketplaceOrder; resolution: z.infer<typeof sellerPaymentResolutionSchema> }> {
    const raw = await this.paymentMethodRequest(
      'resolveBitcoinPayment',
      actor,
      `/v0/orders/${encodeURIComponent(orderId)}/bitcoin/resolve`,
      {
        method: 'POST',
        body: input,
        headers: { 'Idempotency-Key': idempotencyKey },
      },
    );
    return this.parseProjection(
      'resolveBitcoinPayment',
      z.object({ ok: z.literal(true), order: marketplaceOrderSchema, resolution: sellerPaymentResolutionSchema }),
      raw,
      'Marketplace returned an invalid Bitcoin payment resolution.',
    );
  }

  private static async paymentMethodRequest(
    operation: string,
    actor: string,
    path: string,
    request: {
      method: 'PUT' | 'POST';
      body: unknown;
      headers?: Record<string, string>;
      /** The rail a bind chose, so a refusal reads in that rail's copy. */
      boundPaymentMethod?: PaymentMethodKind;
      signal?: AbortSignal;
    },
  ): Promise<unknown> {
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}${path}`;
    const response = await safeFetch(
      url,
      {
        method: request.method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.token}`,
          ...Object.fromEntries(
            Object.entries(request.headers ?? {}).filter(([name]) => name.toLowerCase() !== 'authorization'),
          ),
        },
        body: JSON.stringify(toSnakeCaseWire(request.body)),
        ...(request.signal ? { signal: request.signal } : {}),
      },
      ErrorService.Marketplace,
      operation,
    );
    this.throwIfSessionRejected(response.status, operation, session.token);
    if (operation === 'confirmBitcoinPayment' || operation === 'resolveBitcoinPayment') {
      await this.throwSellerPaymentReviewError(response, operation);
    } else {
      await this.throwPaymentMethodError(response, operation, request.boundPaymentMethod);
    }
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, operation, url);
    return toCamelCaseWire(raw);
  }

  private static async throwSellerPaymentReviewError(response: Response, operation: string): Promise<void> {
    if (response.ok) return;
    let reason: string | undefined;
    try {
      const body = (await response.clone().json()) as { error?: { reason?: unknown } };
      reason = typeof body.error?.reason === 'string' ? body.error.reason : undefined;
    } catch {
      // Keep the fallback static; response bodies are never copied into errors.
    }
    const parsedReason = sellerPaymentReviewReasonSchema.safeParse(reason);
    const message = parsedReason.success
      ? sellerPaymentReviewReasonCopy[parsedReason.data]
      : 'The payment review could not be completed.';
    const context = {
      statusCode: response.status,
      ...(parsedReason.success ? { reason: parsedReason.data } : {}),
    };
    if (response.status === HttpStatusCode.FORBIDDEN) {
      throw Err.auth(AuthErrorCode.FORBIDDEN, message, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (response.status === HttpStatusCode.NOT_FOUND) {
      throw Err.client(ClientErrorCode.NOT_FOUND, message, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (response.status === HttpStatusCode.CONFLICT) {
      throw Err.client(ClientErrorCode.CONFLICT, message, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    if (response.status === HttpStatusCode.UNPROCESSABLE_ENTITY) {
      throw Err.client(ClientErrorCode.BAD_REQUEST, message, {
        service: ErrorService.Marketplace,
        operation,
        context,
      });
    }
    throw Err.client(ClientErrorCode.BAD_REQUEST, message, {
      service: ErrorService.Marketplace,
      operation,
      context,
    });
  }

  /**
   * The payment-methods surface answers failures with
   * `{ok:false, error:{code, message, reason}}`. Map `reason`, or `code` when
   * the family ships no reason (`capability_required`, CAS `REVISION_CONFLICT`),
   * to a static client string — never copy `error.message`, which can echo a
   * rejected private value into logs and the reporter.
   */
  private static async throwPaymentMethodError(
    response: Response,
    operation: string,
    boundPaymentMethod?: PaymentMethodKind,
  ): Promise<void> {
    if (response.ok) return;
    let reason: string | undefined;
    let serviceCode: string | undefined;
    try {
      const body = (await response.clone().json()) as { error?: { code?: string; reason?: string } };
      reason = typeof body.error?.reason === 'string' ? body.error.reason : undefined;
      serviceCode = typeof body.error?.code === 'string' ? body.error.code : undefined;
    } catch {
      // A non-JSON failure body falls through to the generic parse error.
      return;
    }
    throw Err.client(
      ClientErrorCode.BAD_REQUEST,
      marketplacePaymentMethodReasonMessage(reason ?? serviceCode, boundPaymentMethod),
      {
        service: ErrorService.Marketplace,
        operation,
        context: {
          statusCode: response.status,
          ...(reason ? { reason } : {}),
          ...(serviceCode ? { serviceCode } : {}),
          ...(boundPaymentMethod === 'paykit' ? { paymentMethod: boundPaymentMethod } : {}),
        },
      },
    );
  }

  private static parseOrderEnvelope(operation: string, raw: unknown): MarketplaceOrder {
    const parsed = z.object({ order: marketplaceOrderSchema }).safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned an invalid order response.', {
        service: ErrorService.Marketplace,
        operation,
        context: {
          parseIssues: marketplaceOrderDiagnosticIssues(parsed.error.issues, ''),
        },
      });
    }
    return parsed.data.order;
  }

  private static async readProjection(
    operation: string,
    actor: string,
    path: string,
    options: { noStore?: boolean; nullOnNotFound?: boolean; nullOnForbidden?: boolean; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    this.assertTransactionServiceMode(operation);
    const session = this.requireSession(operation, actor);
    const url = `${getMarketplaceUrl()}${path}`;
    const execute = async (signal?: AbortSignal): Promise<unknown> => {
      const response = await safeFetch(
        url,
        {
          method: 'GET',
          headers: { authorization: `Bearer ${session.token}` },
          ...(options.noStore ? { cache: 'no-store' } : {}),
          ...(signal ? { signal } : {}),
        },
        ErrorService.Marketplace,
        operation,
      );
      this.throwIfSessionRejected(response.status, operation, session.token);
      if (options.nullOnNotFound && response.status === HttpStatusCode.NOT_FOUND) return null;
      if (options.nullOnForbidden && response.status === HttpStatusCode.FORBIDDEN) return null;
      const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Marketplace, operation, url);
      return toCamelCaseWire(raw);
    };
    if (options.signal) return await execute(options.signal);
    return await withIoDeadline(execute, {
      service: ErrorService.Marketplace,
      operation,
      timeoutMs: PROJECTION_READ_TIMEOUT_MS,
    });
  }

  private static parseProjection<Schema extends z.ZodTypeAny>(
    operation: string,
    schema: Schema,
    raw: unknown,
    invalidMessage: string,
  ): z.infer<Schema> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, invalidMessage, {
        service: ErrorService.Marketplace,
        operation,
      });
    }
    return parsed.data;
  }

  private static requireSession(operation: string, actor: string): { token: string; pubky: string } {
    const session = MarketplaceSessionService.getActiveSession();
    if (!session) {
      throw marketplaceSessionRequired(
        'A marketplace session is required. Approve the marketplace connection on your signer and try again.',
        operation,
      );
    }
    if (session.pubky !== actor) {
      // A session minted for another key must never act for the current user.
      MarketplaceSessionService.clearSessionIfBearer(session.token, 'rejected');
      throw Err.auth(AuthErrorCode.FORBIDDEN, 'The marketplace session belongs to a different pubky.', {
        service: ErrorService.Marketplace,
        operation,
      });
    }
    return session;
  }

  /**
   * Only the auth middleware answers 401 (command failures map to 403/404/409/422),
   * so a 401 always means the session is gone server-side — drop the local copy.
   */
  private static throwIfSessionRejected(statusCode: number, operation: string, token: string): void {
    if (statusCode !== HttpStatusCode.UNAUTHORIZED) return;
    MarketplaceSessionService.clearSessionIfBearer(token, 'rejected');
    throw Err.auth(
      AuthErrorCode.SESSION_EXPIRED,
      'The marketplace session expired. Approve the marketplace connection on your signer and try again.',
      { service: ErrorService.Marketplace, operation },
    );
  }

  private static assertTransactionServiceMode(operation: string): void {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) {
      throw Err.client(ClientErrorCode.BAD_REQUEST, 'Marketplace transaction-service commands are disabled.', {
        service: ErrorService.Marketplace,
        operation,
      });
    }
  }
}
