import { z } from 'zod';
import { COMMERCE_CONTRACT_VERSION } from '@/config/commerce';

export { COMMERCE_CONTRACT_VERSION } from '@/config/commerce';

const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

export const commercePubkySchema = z
  .string()
  .regex(/^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/, 'Expected a 52-character z-base-32 Pubky');

export const commerceEntityIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, 'Expected a path-safe commerce identifier');

export const commerceAggregateIdSchema = z
  .string()
  .min(3)
  .max(289)
  .regex(/^[a-z][a-z0-9_-]{1,31}:[A-Za-z0-9_-]{1,256}$/, 'Expected type:identifier aggregate format');

const RFC3339_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

/**
 * Parses a strict RFC 3339 timestamp matching `pubky-market-specs` Rust
 * `parse_rfc3339_instant`: requires `YYYY-MM-DDTHH:MM:SS`, valid Gregorian
 * calendar date and `00..=59` clock fields, optional 1-9 fractional digits,
 * and `Z` or `[+-]HH:MM` offset within `00..=23` / `00..=59`.
 */
export function parseRfc3339Instant(value: string): { epochSeconds: number; subsecNanos: number } | null {
  const match = RFC3339_INSTANT_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetSeconds = 0;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) return null;
    const magnitude = offsetHour * 3_600 + offsetMinute * 60;
    offsetSeconds = match[9] === '+' ? magnitude : -magnitude;
  }

  const subsecNanos = match[7] ? Number(match[7].padEnd(9, '0')) : 0;
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  utc.setUTCHours(hour, minute, second, 0);
  return {
    epochSeconds: Math.trunc(utc.getTime() / 1_000) - offsetSeconds,
    subsecNanos,
  };
}

/**
 * Exact nanosecond comparison of two strict RFC 3339 timestamps. Returns `null`
 * if either side is not a valid strict RFC 3339 instant (never falls back to
 * lossy `Date.parse`).
 */
export function compareRfc3339Instants(left: string, right: string): -1 | 0 | 1 | null {
  const leftInstant = parseRfc3339Instant(left);
  const rightInstant = parseRfc3339Instant(right);
  if (!leftInstant || !rightInstant) return null;
  if (leftInstant.epochSeconds !== rightInstant.epochSeconds) {
    return leftInstant.epochSeconds < rightInstant.epochSeconds ? -1 : 1;
  }
  if (leftInstant.subsecNanos === rightInstant.subsecNanos) return 0;
  return leftInstant.subsecNanos < rightInstant.subsecNanos ? -1 : 1;
}

export const commerceTimestampSchema = z
  .string()
  .refine((value) => parseRfc3339Instant(value) !== null, 'Expected a strict RFC 3339 timestamp with offset');

export const commerceRevisionSchema = z.number().int().min(0).max(MAX_SAFE_INTEGER);

export const commerceCurrencySchema = z
  .string()
  .min(3)
  .max(12)
  .regex(/^[A-Z][A-Z0-9]*$/, 'Expected an uppercase asset code');

export const commerceMoneySchema = z
  .object({
    amountMinor: z.number().int().min(0).max(MAX_SAFE_INTEGER),
    currency: commerceCurrencySchema,
    exponent: z.number().int().min(0).max(18),
  })
  .strict();

export const commercePositiveMoneySchema = commerceMoneySchema.refine(({ amountMinor }) => amountMinor > 0, {
  message: 'Expected a positive monetary amount',
  path: ['amountMinor'],
});

export const commerceCommandBaseSchema = z
  .object({
    version: z.literal(COMMERCE_CONTRACT_VERSION),
    commandId: z.uuid(),
    aggregateId: commerceAggregateIdSchema,
    expectedRevision: commerceRevisionSchema,
    issuedAt: commerceTimestampSchema,
  })
  .strict();

export function createCommerceCommandSchema<const TKind extends string, TPayload extends z.ZodType>(
  kind: TKind,
  payload: TPayload,
) {
  return commerceCommandBaseSchema
    .extend({
      kind: z.literal(kind),
      payload,
    })
    .strict();
}

export const commerceEventBaseSchema = z
  .object({
    version: z.literal(COMMERCE_CONTRACT_VERSION),
    eventId: z.uuid(),
    commandId: z.uuid(),
    aggregateId: commerceAggregateIdSchema,
    revision: commerceRevisionSchema.refine((revision) => revision > 0, 'Event revision must be positive'),
    actorPubky: commercePubkySchema,
    occurredAt: commerceTimestampSchema,
  })
  .strict();

export function createCommerceEventSchema<const TKind extends string, TPayload extends z.ZodType>(
  kind: TKind,
  payload: TPayload,
) {
  return commerceEventBaseSchema
    .extend({
      kind: z.literal(kind),
      payload,
    })
    .strict();
}

export function createCommerceCommandResultSchema<TResult extends z.ZodType>(result: TResult) {
  return z
    .object({
      version: z.literal(COMMERCE_CONTRACT_VERSION),
      commandId: z.uuid(),
      aggregateId: commerceAggregateIdSchema,
      revision: commerceRevisionSchema,
      eventIds: z.array(z.uuid()),
      result,
    })
    .strict();
}

// -----------------------------------------------------------------------------
// Aggregate state enums.
//
// These mirror the Marketplace Transaction Service's canonical contract
// artifact (`contracts/state-machines.json`, vendored at
// `src/libs/commerce/contracts/state-machines.json`); the service is the
// authority when the two disagree (ADR-0022). `state-machines.contract.test.ts`
// fails whenever these enums or the transition tables drift from the artifact.
// -----------------------------------------------------------------------------

/**
 * The transaction authority tracks inventory availability only; the catalog
 * lifecycle (drafts, pauses, removal) belongs to seller-signed homeserver
 * records, not to this enum.
 */
export const listingStateSchema = z.enum(['available', 'reserved', 'sold']);

export const reservationStateSchema = z.enum(['active', 'converted', 'released', 'expired']);

export const offerStateSchema = z.enum(['pending', 'countered', 'accepted', 'rejected', 'withdrawn', 'expired']);

export const auctionStateSchema = z.enum(['scheduled', 'active', 'sold', 'unsold', 'cancelled']);

export const paymentStateSchema = z.enum(['awaiting_entitlement', 'detected', 'confirmed', 'expired', 'manual_review']);

export const orderStateSchema = z.enum([
  'pending_payment',
  'paid',
  // Wave 7 local pickup (local pickup design §A6): the seller armed the
  // handover; the buyer confirms on receipt. Declared between `paid` and
  // `processing`, matching the vendored artifact's state list.
  'ready_for_pickup',
  'processing',
  'shipped',
  'delivered',
  'completed',
  'cancel_requested',
  'cancelled',
  'return_requested',
  'return_approved',
  'return_received',
  'refunded_external',
  'closed',
]);

/**
 * Order state a later service revision can emit when the recorded refund is
 * below the order total. It is not part of `orderStateSchema`: that enum
 * matches the vendored service artifact, which still lands
 * `refund.record_external` on `refunded_external`. The order projection
 * accepts this value so the order stays readable when the service starts
 * emitting it.
 */
export const PARTIAL_REFUND_ORDER_STATE = 'refunded_partial' as const;

/**
 * The unit a recorded refund's `amountMinor` is in: `order` (the order
 * total's minor units), `sat`, or `usdt0` (USDT0 base units). The service
 * names it on every refund record (`externalRefund.amountUnit`) and on the
 * seller's `refundCap`; a record without one predates it.
 */
export const refundUnitSchema = z.enum(['order', 'sat', 'usdt0']);

export type RefundUnit = z.infer<typeof refundUnitSchema>;

/** Seller-only: what `refund.record_external` takes, the amount it caps at and the unit it is entered in. */
export type RefundCap = {
  amountMinor: number;
  unit: RefundUnit;
  exponent: number;
};

export const returnStateSchema = z.enum(['requested', 'approved', 'received', 'refunded']);

/**
 * Drop lifecycle (ADR 0026). `live` begins at server-time `startsAt`;
 * `ended_sold_out` is terminal paid-out quantity, `ended_closed` the
 * schedule's end, `ended_cancelled` the seller's kill switch.
 */
export const dropStateSchema = z.enum(['announced', 'live', 'ended_sold_out', 'ended_closed', 'ended_cancelled']);

export type CommerceJsonValue =
  | null
  | boolean
  | number
  | string
  | CommerceJsonValue[]
  | { [key: string]: CommerceJsonValue };

export type CommerceMoney = z.infer<typeof commerceMoneySchema>;
export type ListingState = z.infer<typeof listingStateSchema>;
export type ReservationState = z.infer<typeof reservationStateSchema>;
export type OfferState = z.infer<typeof offerStateSchema>;
export type AuctionState = z.infer<typeof auctionStateSchema>;
export type PaymentState = z.infer<typeof paymentStateSchema>;
export type OrderState = z.infer<typeof orderStateSchema>;
export type ReturnState = z.infer<typeof returnStateSchema>;
export type DropState = z.infer<typeof dropStateSchema>;
