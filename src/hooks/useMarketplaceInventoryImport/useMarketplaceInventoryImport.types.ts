import { z } from 'zod';
import { COMMERCE_LISTING_MAX_QUANTITY } from '@/config/commerce';
import { createMarketplaceListingSchema } from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import { ZONE_LEGACY_OPTION_ID } from '@/libs/commerce/listing-shipping';
import { shippingProfileFitsAsset, type ShippingProfileSnapshot } from '@/libs/commerce/shipping-profile';
import { legacyShippingOption } from '@/libs/commerce/shipping-zones';
import { countryFieldError, publishedCountryCode } from '@/libs/commerce/ships-to';
import {
  currencyExponent,
  type ImportRateShipping,
  type ImportSettings,
  type ImportShipping,
} from '@/pipes/commerce/import-settings';
import { ImportStoreValidators } from '@/pipes/import-store/import-store.validators';
import { parseMajorAmountToMinor } from '@/pipes/money/money.parse';

export const IMPORT_SETTINGS_FIELDS = {
  CURRENCY: 'currency',
  COUNTRY_CODE: 'countryCode',
  CONDITION: 'condition',
  SHIPPING_MODE: 'shippingMode',
  SHIPPING_PROFILE: 'shippingProfileId',
  SHIPPING_PRICE: 'shippingPrice',
  SHIPPING_MIN_DAYS: 'shippingMinDays',
  SHIPPING_MAX_DAYS: 'shippingMaxDays',
  USE_CSV_QUANTITIES: 'useCsvQuantities',
  UNMANAGED_STOCK: 'unmanagedStock',
} as const;

/**
 * The currency and condition choices are the listing form's own enums, so the
 * import offers whatever the Shop can list, with no second list to keep in step.
 */
const listingShape = createMarketplaceListingSchema.shape;

export const IMPORT_CURRENCY_OPTIONS: readonly string[] = listingShape.currency.options;
export const IMPORT_CONDITION_OPTIONS: readonly string[] = listingShape.condition.options;

/** The message for a delivery-day entry that is not a whole number of days up to 365, or null. */
const dayCountError = (label: string, value: string): string | null => {
  if (!/^\d{1,3}$/.test(value)) return `${label} must be a whole number of days.`;
  return Number(value) <= 365 ? null : `${label} must be 365 days or fewer.`;
};

const importSettingsFields = z
  .object({
    [IMPORT_SETTINGS_FIELDS.CURRENCY]: listingShape.currency,
    [IMPORT_SETTINGS_FIELDS.COUNTRY_CODE]: z
      .string()
      .trim()
      .min(1, 'Choose where your listings ship from.')
      .superRefine((value, context) => {
        const message = value === '' ? null : countryFieldError(value);
        if (message) context.addIssue({ code: 'custom', message });
      }),
    [IMPORT_SETTINGS_FIELDS.CONDITION]: listingShape.condition,
    [IMPORT_SETTINGS_FIELDS.SHIPPING_MODE]: z
      .enum(['', 'free', 'flat', 'profile'])
      .refine((mode): boolean => mode !== '', 'Choose a shipping option.'),
    [IMPORT_SETTINGS_FIELDS.SHIPPING_PROFILE]: z.string().trim(),
    [IMPORT_SETTINGS_FIELDS.SHIPPING_PRICE]: z.string().trim(),
    [IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS]: z.string().trim(),
    [IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS]: z.string().trim(),
    [IMPORT_SETTINGS_FIELDS.USE_CSV_QUANTITIES]: z.boolean(),
    [IMPORT_SETTINGS_FIELDS.UNMANAGED_STOCK]: z
      .string()
      .trim()
      .regex(/^[1-9]\d*$/, 'Enter a whole number of copies.')
      .refine((value) => Number(value) < COMMERCE_LISTING_MAX_QUANTITY, 'That is more copies than a listing can hold.'),
  })
  .superRefine((data, context) => {
    // Profile mode hides the delivery-day fields, so only free and flat shipping read them.
    if (data.shippingMode === 'free' || data.shippingMode === 'flat') {
      const minError = dayCountError('Minimum delivery', data.shippingMinDays);
      const maxError = dayCountError('Maximum delivery', data.shippingMaxDays);
      if (minError) {
        context.addIssue({ code: 'custom', path: [IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS], message: minError });
      }
      if (maxError) {
        context.addIssue({ code: 'custom', path: [IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS], message: maxError });
      }
      if (!minError && !maxError && Number(data.shippingMaxDays) < Number(data.shippingMinDays)) {
        context.addIssue({
          code: 'custom',
          path: [IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS],
          message: 'Maximum delivery must not be before the minimum.',
        });
      }
    }
    if (data.shippingMode === 'profile' && data.shippingProfileId === '') {
      context.addIssue({
        code: 'custom',
        path: [IMPORT_SETTINGS_FIELDS.SHIPPING_PROFILE],
        message: 'Choose a shipping profile.',
      });
    }
  });

export function importSettingsSchemaWithPriceError(priceError: (currency: string, decimals: number) => string) {
  return importSettingsFields.superRefine((data, context) => {
    if (data.shippingMode !== 'flat') return;
    const decimals = currencyExponent(data.currency);
    const minor = parseMajorAmountToMinor(data.shippingPrice, decimals);
    if (minor === null || minor <= 0) {
      context.addIssue({
        code: 'custom',
        path: [IMPORT_SETTINGS_FIELDS.SHIPPING_PRICE],
        message: priceError(data.currency, decimals),
      });
    }
  });
}

export const importSettingsFormSchema = importSettingsSchemaWithPriceError((currency, decimals) =>
  decimals > 0
    ? `Enter a ${currency} amount above zero with at most ${decimals} decimal places, without thousands separators.`
    : `Enter a whole ${currency} amount above zero, without thousands separators.`,
);

export type ImportSettingsFormData = z.infer<typeof importSettingsFormSchema>;

export const importSettingsFormDefaults: ImportSettingsFormData = {
  [IMPORT_SETTINGS_FIELDS.CURRENCY]: 'USD',
  [IMPORT_SETTINGS_FIELDS.COUNTRY_CODE]: '',
  [IMPORT_SETTINGS_FIELDS.CONDITION]: 'new',
  [IMPORT_SETTINGS_FIELDS.SHIPPING_MODE]: '',
  [IMPORT_SETTINGS_FIELDS.SHIPPING_PROFILE]: '',
  [IMPORT_SETTINGS_FIELDS.SHIPPING_PRICE]: '',
  [IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS]: '3',
  [IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS]: '10',
  [IMPORT_SETTINGS_FIELDS.USE_CSV_QUANTITIES]: false,
  [IMPORT_SETTINGS_FIELDS.UNMANAGED_STOCK]: '1',
};

/** Form values for a shipping option the seller already has. */
export function shippingFormValues(
  shipping: ImportRateShipping,
  currency: string,
): Pick<ImportSettingsFormData, 'shippingMode' | 'shippingPrice' | 'shippingMinDays' | 'shippingMaxDays'> {
  const price =
    shipping.mode === 'flat'
      ? (shipping.priceMinor / 10 ** currencyExponent(currency)).toFixed(currencyExponent(currency))
      : '';
  return {
    shippingMode: shipping.mode,
    shippingPrice: price,
    shippingMinDays: String(shipping.minDays),
    shippingMaxDays: String(shipping.maxDays),
  };
}

/**
 * The importer's settings for the form as it stands. Shipping and ships-from
 * are `null` until the seller (or their shop) has given a valid answer: there
 * is no silent default, so a plan made before they choose carries neither.
 */
export function toImportSettings(
  data: ImportSettingsFormData,
  profiles: readonly ShippingProfileSnapshot[] = [],
): ImportSettings {
  const dayNumber = (value: string, fallback: number) => (/^\d{1,3}$/.test(value.trim()) ? Number(value) : fallback);
  const minDays = dayNumber(data.shippingMinDays, 3);
  const maxDays = Math.max(minDays, dayNumber(data.shippingMaxDays, 10));
  const priceMinor = parseMajorAmountToMinor(data.shippingPrice, currencyExponent(data.currency));
  let shipping: ImportShipping | null = null;
  if (data.shippingMode === 'free') shipping = { mode: 'free', minDays, maxDays };
  else if (data.shippingMode === 'profile') {
    const profile = profiles.find(({ record }) => record.profileId === data.shippingProfileId);
    const asset = { currency: data.currency, exponent: currencyExponent(data.currency) };
    if (profile && shippingProfileFitsAsset(profile.record, asset)) {
      shipping = {
        mode: 'profile',
        profileId: profile.record.profileId,
        option: legacyShippingOption(profile.record.zones, asset, ZONE_LEGACY_OPTION_ID, profile.record.name),
      };
    }
  } else if (data.shippingMode === 'flat' && priceMinor !== null && priceMinor > 0) {
    shipping = { mode: 'flat', priceMinor, minDays, maxDays };
  }
  const country = data.countryCode.trim();
  const unmanagedStock = /^[1-9]\d*$/.test(data.unmanagedStock.trim()) ? Number(data.unmanagedStock) : 1;
  return {
    currency: data.currency,
    countryCode: country !== '' && countryFieldError(country) === null ? publishedCountryCode(country) : null,
    condition: data.condition,
    shipping,
    useCsvQuantities: data.useCsvQuantities,
    unmanagedStock,
  };
}

export const IMPORT_STORE_FIELDS = { STORE_URL: 'storeUrl' } as const;

export const importStoreUrlFormSchema = z.object({
  [IMPORT_STORE_FIELDS.STORE_URL]: z
    .string()
    .trim()
    .min(1, 'Enter the address of your shop.')
    .refine(
      (value) => ImportStoreValidators.validateStoreUrl(value).ok,
      'Use the https address of your shop, like https://myshop.com.',
    ),
});

export type ImportStoreUrlFormData = z.infer<typeof importStoreUrlFormSchema>;

export const importStoreUrlFormDefaults: ImportStoreUrlFormData = { [IMPORT_STORE_FIELDS.STORE_URL]: '' };
