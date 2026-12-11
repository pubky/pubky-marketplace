import { z } from 'zod';
import {
  COMMERCE_SHOP_BIO_MAX_CHARS,
  COMMERCE_SHOP_NAME_MAX_CHARS,
  COMMERCE_SHOP_POLICY_MAX_CHARS,
  COMMERCE_SHOP_TERM_DAYS_MAX,
  COMMERCE_SHOP_TERM_DAYS_MIN,
} from '@/config/commerce';
import { isStoreMode } from '@/config/store-mode';
import { countryFieldError, parseShipsToField, shipsToFieldError } from '@/libs/commerce/ships-to';

const TERM_DAYS_MESSAGE = `Use a whole number from ${COMMERCE_SHOP_TERM_DAYS_MIN} to ${COMMERCE_SHOP_TERM_DAYS_MAX}, or leave it empty.`;

/** A whole number of days in range, or empty for "not set" (the default applies). */
const termDaysField = z
  .string()
  .trim()
  .refine((value) => {
    if (value === '') return true;
    if (!/^\d+$/.test(value)) return false;
    const days = Number(value);
    return days >= COMMERCE_SHOP_TERM_DAYS_MIN && days <= COMMERCE_SHOP_TERM_DAYS_MAX;
  }, TERM_DAYS_MESSAGE);

/** The record's optional integer-day period for a form field: undefined when the field is empty. */
export function termDaysFromField(value: string): number | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : Number(trimmed);
}

/** The record's optional destination list for the form field: undefined when the field is empty (ships anywhere). */
export function shipsToCountriesFromField(value: string): string[] | undefined {
  const codes = parseShipsToField(value);
  return codes.length > 0 ? codes : undefined;
}

export const marketplaceShopSettingsSchema = z
  .object({
    name: z.string().trim().min(1, 'Shop name is required.').max(COMMERCE_SHOP_NAME_MAX_CHARS),
    bio: z.string().trim().max(COMMERCE_SHOP_BIO_MAX_CHARS),
    countryCode: z
      .string()
      .trim()
      .min(1, 'Country is required.')
      .superRefine((value, context) => {
        const message = value === '' ? null : countryFieldError(value);
        if (message) context.addIssue({ code: 'custom', message });
      }),
    region: z.string().trim().max(100),
    shippingPolicy: z.string().trim().max(COMMERCE_SHOP_POLICY_MAX_CHARS),
    shipsToCountries: z.string().superRefine((value, context) => {
      const message = shipsToFieldError(value);
      if (message) context.addIssue({ code: 'custom', message });
    }),
    returnPolicy: z.string().trim().max(COMMERCE_SHOP_POLICY_MAX_CHARS),
    vacationMode: z.boolean(),
    deliveryAssumeDays: termDaysField,
    autoCompleteDays: termDaysField,
    // Who the seller says they are (legal launch plan C1): required in Marketplace mode,
    // optional in Solo shop (store) mode.
    sellerStatus: z.string(),
    // Ticked to re-confirm a private seller's status (plan C4); stamps `sellerStatusConfirmedAt`.
    confirmPrivateStatus: z.boolean(),
    // True when the seller confirms their own Bitcoin payments (plan B4); published as
    // `bitcoinConfirmation: "seller"`, and absent when off.
    confirmBitcoinPayments: z.boolean(),
  })
  .superRefine((data, context) => {
    const soloShop = isStoreMode();
    if (!soloShop && data.shippingPolicy === '') {
      context.addIssue({
        code: 'custom',
        path: ['shippingPolicy'],
        message: 'Shipping policy is required.',
      });
    }
    if (!soloShop && data.returnPolicy === '') {
      context.addIssue({
        code: 'custom',
        path: ['returnPolicy'],
        message: 'Return policy is required.',
      });
    }
    const validStatus = data.sellerStatus === 'private' || data.sellerStatus === 'trader';
    if (!validStatus && (!soloShop || data.sellerStatus !== '')) {
      context.addIssue({
        code: 'custom',
        path: ['sellerStatus'],
        message: 'Choose whether you sell as a private individual or as a business.',
      });
    }
  });

export type MarketplaceShopSettingsData = z.infer<typeof marketplaceShopSettingsSchema>;

export const marketplaceShopSettingsDefaults: MarketplaceShopSettingsData = {
  name: '',
  bio: '',
  countryCode: '',
  region: '',
  shippingPolicy: '',
  shipsToCountries: '',
  returnPolicy: '',
  vacationMode: false,
  deliveryAssumeDays: '',
  autoCompleteDays: '',
  sellerStatus: '',
  confirmPrivateStatus: false,
  confirmBitcoinPayments: false,
};
