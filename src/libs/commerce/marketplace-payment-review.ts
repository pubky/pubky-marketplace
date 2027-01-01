import { z } from 'zod';
import { trimmedUtf8Text } from './code-point-text';
import { commercePubkySchema } from './transaction-contracts';

export const sellerPaymentReviewReasonSchema = z.enum([
  'confirmation_observation_mismatch',
  'confirmation_effects_failed',
  'invalid_reason',
  'not_order_seller',
  'order_not_awaiting_confirmation',
  'order_not_found',
  'already_resolved',
  'conflict',
  'invalid_idempotency_key',
  'invalid_outcome',
  'invalid_refund_reference',
  'missing_pin',
  'not_in_manual_review',
  'refund_amount_unrecordable',
  'refund_destination_required',
  'refund_payment_unknown',
  'refund_rail_unknown',
  'resolution_not_applicable',
  'stock_unavailable',
]);

export type SellerPaymentReviewReason = z.infer<typeof sellerPaymentReviewReasonSchema>;

export const sellerPaymentObservationSchema = z
  .object({
    txid: z.string().nullable().optional(),
    observedSats: z.number().int().nonnegative().nullable().optional(),
    confirmations: z.number().int().nonnegative().nullable().optional(),
    amountMatched: z.boolean().nullable().optional(),
    disappeared: z.boolean().nullable().optional(),
    observedAt: z.string().nullable().optional(),
    // Single-bind Paykit orders (`payment_method: "paykit"`): the rail observed and, when the
    // buyer also paid on the other rail, what was seen there. Tolerant scalars so a newer
    // service never fails the seller's order parse.
    asset: z.string().nullish().catch(undefined),
    observedUnits: z.union([z.string(), z.number()]).nullish().catch(undefined),
    otherRailAsset: z.string().nullish().catch(undefined),
    otherRailAmount: z.union([z.string(), z.number()]).nullish().catch(undefined),
    otherRailReference: z.string().nullish().catch(undefined),
    // Money is on both rails and Paykit names none as paid first, so the service refuses a refund.
    paidRailUnknown: z.boolean().nullish().catch(undefined),
  })
  .strict();

export const sellerPaymentConfirmationSchema = z
  .object({
    // `seller_wallet_receipt`: the Receipt the seller's wallet issued for the request paid the order
    // before the seller confirmed it; a later confirmation replays that record.
    confirmationBasis: z.enum(['seller_attestation', 'seller_wallet_receipt']),
    confirmationSource: z.literal('seller'),
    confirmedAmountSats: z.number().int().nonnegative().nullable().optional(),
    confirmedAt: z.string(),
    confirmedByPubky: commercePubkySchema,
    confirmedReason: z.string().nullable().optional(),
    confirmedTxid: z.string().nullable().optional(),
    orderId: z.uuid(),
    paykitObservation: sellerPaymentObservationSchema.nullable().optional(),
  })
  .strict();

export const sellerPaymentResolutionSchema = z
  .object({
    basis: z.literal('seller_attestation'),
    orderId: z.uuid(),
    outcome: z.enum(['paid', 'refunded', 'abandoned']),
    resolutionId: z.uuid(),
    resolvedAt: z.string(),
    resolvedByPubky: commercePubkySchema,
  })
  .strict();

export const sellerPaymentResolutionOutcomeSchema = z.enum(['paid', 'refunded', 'abandoned']);

/** The service refuses a payment-review reason over 500 bytes of UTF-8, so non-ASCII text fits fewer characters. */
export const REASON_TOO_LONG_COPY =
  'Use a shorter reason: 500 bytes at most, which is fewer characters for non-English text.';

export const sellerPaymentConfirmationInputSchema = z.object({
  reason: trimmedUtf8Text({ max: 500, message: REASON_TOO_LONG_COPY }).optional(),
});

export const sellerPaymentResolutionInputSchema = z
  .object({
    outcome: sellerPaymentResolutionOutcomeSchema,
    reason: trimmedUtf8Text({ max: 500, message: REASON_TOO_LONG_COPY }).optional(),
    externalRefundReference: z
      .union([
        z.literal(''),
        z
          .string()
          .trim()
          .regex(/^[\x20-\x7E]{1,64}$/),
      ])
      .optional()
      .transform((value) => value || undefined),
  })
  .superRefine((input, context) => {
    if (input.outcome === 'refunded' && !input.externalRefundReference) {
      context.addIssue({
        code: 'custom',
        path: ['externalRefundReference'],
        message: 'A refund reference is required.',
      });
    }
    if (input.outcome !== 'refunded' && input.externalRefundReference !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['externalRefundReference'],
        message: 'A refund reference is only valid for refunds.',
      });
    }
  });

export const sellerPaymentReviewReasonCopy: Readonly<Record<SellerPaymentReviewReason, string>> = {
  confirmation_observation_mismatch: 'The payment evidence changed. Review the latest order state.',
  confirmation_effects_failed: 'The payment could not be confirmed. Review the latest order state.',
  invalid_reason: 'The reason is not valid for this payment review.',
  not_order_seller: 'Only the seller can review this payment.',
  order_not_awaiting_confirmation: 'This payment is no longer awaiting seller confirmation.',
  order_not_found: 'The order was not found.',
  already_resolved: 'This payment was already resolved. The latest order state was reloaded.',
  conflict: 'This payment changed while you were reviewing it. The latest order state was reloaded.',
  invalid_idempotency_key: 'The payment resolution could not be submitted.',
  invalid_outcome: 'Choose a valid payment resolution.',
  invalid_refund_reference: 'The external refund reference is not valid.',
  missing_pin: 'This payment resolution requires the seller confirmation step first.',
  not_in_manual_review: 'This payment is no longer awaiting manual resolution.',
  refund_amount_unrecordable:
    "This USDT amount cannot be recorded as a refund in this order's currency. Contact the marketplace operator.",
  refund_destination_required: "Ask the buyer to confirm a refund address first. It's on their order page.",
  refund_payment_unknown:
    "The Shop has no record of this payment, so it can't record a refund. If you received it and haven't returned it yet, return it from your own wallet and choose Abandoned.",
  refund_rail_unknown:
    'The buyer paid on both rails and the Shop cannot tell which one this refund returns. Resolve the order as paid or abandoned first.',
  resolution_not_applicable: 'This payment cannot be resolved from its current state.',
  stock_unavailable: 'Stock is no longer available. Choose refunded or abandoned.',
};
