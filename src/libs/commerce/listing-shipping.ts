import { z } from 'zod';
import type { CommerceShippingOption } from '@/libs/commerce/marketplace-records';
import { amountInputToMoney, assetForListingCurrency, type CommerceAsset } from '@/libs/commerce/pricing';
import { shippingProfileFitsAsset, type ShippingProfileSnapshot } from '@/libs/commerce/shipping-profile';
import { legacyShippingOption, type ShippingZone } from '@/libs/commerce/shipping-zones';
import {
  hasThresholdShippingRate,
  type ShippingZoneFormValue,
  type ShippingZonesFormIssue,
  shippingZonesFromForm,
  shippingZonesToForm,
} from '@/libs/commerce/shipping-zones-form';
import { AppError } from '@/libs/error/error';
import { isAppError } from '@/libs/error/error.utils';

/** How a shipped listing is priced: one flat option, a shared profile, or zones of its own. */
export const listingShippingModeSchema = z.enum(['flat', 'profile', 'custom']);
export type ListingShippingMode = z.infer<typeof listingShippingModeSchema>;

/** The legacy option id a zone-priced listing carries for readers that predate zones. */
export const ZONE_LEGACY_OPTION_ID = 'zone_pricing';

/** The studio fields that decide a listing's shipping. */
export type ListingShippingForm = {
  shippingMode: ListingShippingMode;
  shippingProfileId: string;
  shippingZoneValues: ShippingZoneFormValue[];
  shippingLabel: string;
  freeShipping: boolean;
  shippingPrice: string;
  shippingMinDays: string;
  shippingMaxDays: string;
  currency: Parameters<typeof assetForListingCurrency>[0];
};

/** The members of a listing record that carry its shipping; every other member is left alone. */
export type ListingShippingRecordFields = {
  shippingOptions: CommerceShippingOption[];
  shippingProfileId: string | undefined;
  shippingZones: ShippingZone[] | undefined;
};

type ListingShippingResult =
  | { ok: true; fields: ListingShippingRecordFields }
  | {
      ok: false;
      reason: 'profile-missing' | 'profile-currency' | 'profile-thresholds-unsupported' | 'zones-invalid';
      errors: string[];
      issues?: ShippingZonesFormIssue[];
    };

function flatOption(data: ListingShippingForm, asset: CommerceAsset): CommerceShippingOption {
  const common = {
    id: 'seller_flat_rate',
    label: data.shippingLabel,
    estimatedMinDays: Number(data.shippingMinDays),
    estimatedMaxDays: Number(data.shippingMaxDays),
  };
  return data.freeShipping
    ? { ...common, pricing: 'free' }
    : { ...common, pricing: 'flat', price: amountInputToMoney(data.shippingPrice, asset) };
}

/**
 * The shipping members of a listing record for the studio's choice.
 *
 * A profile listing names the profile and carries the legacy flat option that
 * `legacyShippingOption` derives from the profile as read now, so a reader
 * that predates zones still shows a price. The profile must be in the
 * listing's currency: the service refuses a profile that prices in another
 * asset. A custom listing carries its own zones the same way.
 */
export function buildListingShipping(
  data: ListingShippingForm,
  profile: ShippingProfileSnapshot | null,
  storedZones: readonly ShippingZone[] = [],
  options?: { shippingThresholdsAvailable?: boolean; storedProfileId?: string },
): ListingShippingResult {
  const asset = assetForListingCurrency(data.currency);
  if (data.shippingMode === 'flat') {
    return {
      ok: true,
      fields: { shippingOptions: [flatOption(data, asset)], shippingProfileId: undefined, shippingZones: undefined },
    };
  }
  if (data.shippingMode === 'profile') {
    if (profile === null || profile.record.profileId !== data.shippingProfileId) {
      return { ok: false, reason: 'profile-missing', errors: ['The shipping profile could not be read.'] };
    }
    if (!shippingProfileFitsAsset(profile.record, asset)) {
      return {
        ok: false,
        reason: 'profile-currency',
        errors: [`This profile prices in ${profile.record.currency}; the listing is priced in ${asset.currency}.`],
      };
    }
    const shippingThresholdsAvailable = options?.shippingThresholdsAvailable ?? true;
    const grandfatheredProfile =
      options?.storedProfileId !== undefined && options.storedProfileId === profile.record.profileId;
    if (hasThresholdShippingRate(profile.record.zones) && !shippingThresholdsAvailable && !grandfatheredProfile) {
      return {
        ok: false,
        reason: 'profile-thresholds-unsupported',
        errors: [
          'This shipping profile uses free-shipping thresholds, which are not available on this deployment. Choose another shipping profile or switch shipping mode before saving.',
        ],
      };
    }
    const option = legacyShippingOption(profile.record.zones, asset, ZONE_LEGACY_OPTION_ID, profile.record.name);
    return {
      ok: true,
      fields: { shippingOptions: [option], shippingProfileId: profile.record.profileId, shippingZones: undefined },
    };
  }
  const zones = shippingZonesFromForm(data.shippingZoneValues, asset, storedZones, options);
  if (!zones.ok) return { ok: false, reason: 'zones-invalid', errors: zones.errors, issues: zones.issues };
  return {
    ok: true,
    fields: {
      shippingOptions: [legacyShippingOption(zones.zones, asset, ZONE_LEGACY_OPTION_ID, 'Shipping')],
      shippingProfileId: undefined,
      shippingZones: zones.zones,
    },
  };
}

/** The studio's shipping fields for a record being edited or duplicated. */
export function listingShippingFormFromRecord(
  record: { shippingProfileId?: string; shippingZones?: ShippingZone[] },
  asset: CommerceAsset,
): Pick<ListingShippingForm, 'shippingMode' | 'shippingProfileId' | 'shippingZoneValues'> | null {
  if (record.shippingProfileId !== undefined) {
    return { shippingMode: 'profile', shippingProfileId: record.shippingProfileId, shippingZoneValues: [] };
  }
  if (record.shippingZones !== undefined) {
    return {
      shippingMode: 'custom',
      shippingProfileId: '',
      shippingZoneValues: shippingZonesToForm(record.shippingZones, asset),
    };
  }
  return null;
}

function thresholdRateKey(zoneId: string, rateId: string, pricing: string): string {
  return JSON.stringify([zoneId, rateId, pricing]);
}

function extractPublishedThresholdKeys(publishedZones: unknown): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!Array.isArray(publishedZones)) return keys;
  for (const zone of publishedZones) {
    if (zone === null || typeof zone !== 'object' || Array.isArray(zone)) continue;
    const zoneId = (zone as Record<string, unknown>).zoneId;
    const rates = (zone as Record<string, unknown>).rates;
    if (typeof zoneId !== 'string' || !Array.isArray(rates)) continue;
    for (const rate of rates) {
      if (rate === null || typeof rate !== 'object' || Array.isArray(rate)) continue;
      const rateId = (rate as Record<string, unknown>).rateId;
      const pricing = (rate as Record<string, unknown>).pricing;
      if (typeof rateId === 'string' && (pricing === 'flat_free_over' || pricing === 'per_item_free_over')) {
        keys.add(thresholdRateKey(zoneId, rateId, pricing));
      }
    }
  }
  return keys;
}

export const SHIPPING_THRESHOLDS_UNSUPPORTED_REFUSAL = 'shipping_thresholds_unsupported';
export const SHIPPING_PROFILE_THRESHOLDS_UNSUPPORTED_REFUSAL = 'shipping_profile_thresholds_unsupported';
export const SHIPPING_PROFILE_UNVERIFIED_REFUSAL = 'shipping_profile_unverified';

export const SHIPPING_THRESHOLDS_UNSUPPORTED_MESSAGE =
  'Free-shipping thresholds are not available on this deployment. Switch to a standard rate before publishing.';
export const SHIPPING_PROFILE_THRESHOLDS_UNSUPPORTED_MESSAGE =
  'This shipping profile uses free-shipping thresholds, which are not available on this deployment. Choose another shipping profile or switch shipping mode before publishing.';
export const SHIPPING_PROFILE_UNVERIFIED_MESSAGE =
  'Could not verify this shipping profile on your homeserver. Try again or choose another shipping profile before publishing.';

const SHIPPING_THRESHOLD_REFUSALS = new Set<string>([
  SHIPPING_THRESHOLDS_UNSUPPORTED_REFUSAL,
  SHIPPING_PROFILE_THRESHOLDS_UNSUPPORTED_REFUSAL,
  SHIPPING_PROFILE_UNVERIFIED_REFUSAL,
]);

export function isShippingThresholdsRefusal(error: unknown): error is AppError {
  if (!isAppError(error)) return false;
  const refusal = error.context?.refusal;
  return typeof refusal === 'string' && SHIPPING_THRESHOLD_REFUSALS.has(refusal);
}

/**
 * True when `candidateZones` introduces or changes any threshold shipping rate
 * (`flat_free_over` / `per_item_free_over`) relative to the published record's
 * zones, matched strictly by `(zoneId, rateId, pricing)`.
 */
export function hasNewThresholdShippingRates(
  candidateZones: readonly ShippingZone[] | undefined,
  publishedZones: unknown,
): boolean {
  if (!candidateZones || candidateZones.length === 0) return false;
  const grandfathered = extractPublishedThresholdKeys(publishedZones);
  return candidateZones.some((zone) =>
    zone.rates.some(
      (rate) =>
        (rate.pricing === 'flat_free_over' || rate.pricing === 'per_item_free_over') &&
        !grandfathered.has(thresholdRateKey(zone.zoneId, rate.rateId, rate.pricing)),
    ),
  );
}
