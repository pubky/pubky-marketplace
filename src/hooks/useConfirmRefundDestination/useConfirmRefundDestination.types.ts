import { z } from 'zod';
import { isValidArbitrumAddress, USDT_REFUND_VALIDATION } from '@/libs/commerce/usdt-refund';

export const CONFIRM_REFUND_DESTINATION_FIELDS = {
  SOURCE: 'source',
  ADDRESS: 'address',
  NETWORK_CONFIRMED: 'networkConfirmed',
} as const;

/**
 * `payment` is the address the buyer paid from, offered only when the order projection carries it.
 * `paykit` is the USDT endpoint the buyer's Paykit wallet publishes, when it does (pubky/pubky-marketplace#371).
 */
export const REFUND_DESTINATION_SOURCES = ['another', 'payment', 'paykit'] as const;

export const confirmRefundDestinationFormSchema = z
  .object({
    [CONFIRM_REFUND_DESTINATION_FIELDS.SOURCE]: z.enum(REFUND_DESTINATION_SOURCES),
    [CONFIRM_REFUND_DESTINATION_FIELDS.ADDRESS]: z.string().trim(),
    [CONFIRM_REFUND_DESTINATION_FIELDS.NETWORK_CONFIRMED]: z.boolean(),
  })
  .superRefine((data, context) => {
    if (data.source === 'another') {
      if (data.address.length === 0) {
        context.addIssue({ code: 'custom', path: ['address'], message: USDT_REFUND_VALIDATION.addressRequired });
      } else if (!isValidArbitrumAddress(data.address)) {
        context.addIssue({ code: 'custom', path: ['address'], message: USDT_REFUND_VALIDATION.addressInvalid });
      }
    }
    if (!data.networkConfirmed) {
      context.addIssue({
        code: 'custom',
        path: ['networkConfirmed'],
        message: USDT_REFUND_VALIDATION.networkConfirmationRequired,
      });
    }
  });

export type ConfirmRefundDestinationFormData = z.infer<typeof confirmRefundDestinationFormSchema>;

export const confirmRefundDestinationFormDefaults: ConfirmRefundDestinationFormData = {
  source: 'another',
  address: '',
  networkConfirmed: false,
};
