import { z } from 'zod';
import {
  normalizeStoreClaimCode,
  type StoreClaimCodeValidationError,
  validateStoreClaimCode,
} from '@/libs/store-claim/store-claim-code';

export const STORE_CLAIM_FORM_FIELDS = {
  CODE: 'code',
} as const;

export const STORE_CLAIM_CODE_ERROR_MESSAGES: Record<StoreClaimCodeValidationError, string> = {
  length:
    'Setup code must be 32 letters or digits (A-Z, 0-9) or 64 hexadecimal characters (0-9, A-F) after removing spaces and hyphens.',
  'alphabet-32':
    'A 32-character setup code may contain only ASCII letters (A-Z, including U) and digits (0-9), ignoring spaces and hyphens.',
  'alphabet-64':
    'A 64-character setup code may contain only hexadecimal characters (0-9, A-F), ignoring spaces and hyphens.',
  distinct:
    'Setup code must contain at least 10 distinct characters after normalization (O counts as 0; I and L count as 1).',
};

export const storeClaimFormSchema = z.object({
  [STORE_CLAIM_FORM_FIELDS.CODE]: z.string().superRefine((value, ctx) => {
    const error = validateStoreClaimCode(normalizeStoreClaimCode(value));
    if (error !== null) {
      ctx.addIssue({
        code: 'custom',
        message: STORE_CLAIM_CODE_ERROR_MESSAGES[error],
      });
    }
  }),
});

export type StoreClaimFormData = z.infer<typeof storeClaimFormSchema>;

export const storeClaimFormDefaults: StoreClaimFormData = {
  [STORE_CLAIM_FORM_FIELDS.CODE]: '',
};
