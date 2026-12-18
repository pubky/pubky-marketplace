import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import {
  quoteAllShippingRatesV2,
  quoteShippingV2,
  type ShippingQuote,
  type ShippingQuoteErrorCode,
  type ShippingZone,
} from '@/libs/commerce/shipping-zones';
import { buildMarketplaceListingAggregateId } from '@/libs/commerce/transaction-commands';

/**
 * How a listing is priced for shipping, when it is priced by zones: by the
 * seller's profile, or by zones of its own. A listing with neither ships at
 * the flat rate of its `shippingOptions`, per line, as it always did.
 */
export type ZonePricing = { kind: 'profile'; profileId: string } | { kind: 'inline'; zones: ShippingZone[] };

export function listingZonePricing(
  record: Pick<CommerceListingRecord, 'shippingProfileId' | 'shippingZones'>,
): ZonePricing | null {
  if (record.shippingProfileId !== undefined) return { kind: 'profile', profileId: record.shippingProfileId };
  if (record.shippingZones !== undefined) return { kind: 'inline', zones: record.shippingZones };
  return null;
}

export type ZonedLine = {
  id: string;
  sellerPubky: string;
  listingId: string;
  quantity: number;
  /** Post-coupon merchandise subtotal for this line in minor units, before any Bitcoin-rail discount. */
  subtotalMinor?: number;
  pricing: ZonePricing | null;
};

/**
 * One shipping group of a seller's order: the lines that share a profile, or
 * the one listing whose inline zones price it. The group is quoted as a whole
 * under one rate the buyer picks, so `per_item` rates count its units across
 * lines, `flat` rates charge once, and `*_free_over` thresholds evaluate on
 * the group's cumulative post-coupon merchandise subtotal.
 */
export type ShippingGroup = {
  key: string;
  sellerPubky: string;
  profileId?: string;
  listingAggregateId?: string;
  units: number;
  subtotalMinor: number;
  lineIds: string[];
  zones?: ShippingZone[];
};

export function shippingGroupKey(sellerPubky: string, pricing: ZonePricing, listingAggregateId: string): string {
  return pricing.kind === 'profile' ? `profile:${sellerPubky}:${pricing.profileId}` : `inline:${listingAggregateId}`;
}

function isValidLineSubtotal(subtotal: number): boolean {
  return Number.isSafeInteger(subtotal) && subtotal >= 0;
}

/** The zone-priced groups among the shipped lines, in first-seen order; flat lines belong to none. */
export function shippingGroups(lines: readonly ZonedLine[]): ShippingGroup[] {
  const groups = new Map<string, ShippingGroup>();
  for (const line of lines) {
    if (line.pricing === null) continue;
    const listingAggregateId = buildMarketplaceListingAggregateId(line.sellerPubky, line.listingId);
    const key = shippingGroupKey(line.sellerPubky, line.pricing, listingAggregateId);
    const lineSubtotal = line.subtotalMinor ?? 0;
    const lineValid = isValidLineSubtotal(lineSubtotal);
    const existing = groups.get(key);
    if (existing) {
      existing.units += line.quantity;
      if (!lineValid || !isValidLineSubtotal(existing.subtotalMinor)) {
        existing.subtotalMinor = Number.NaN;
      } else {
        const summed = existing.subtotalMinor + lineSubtotal;
        existing.subtotalMinor = isValidLineSubtotal(summed) ? summed : Number.NaN;
      }
      existing.lineIds.push(line.id);
      continue;
    }
    groups.set(key, {
      key,
      sellerPubky: line.sellerPubky,
      ...(line.pricing.kind === 'profile'
        ? { profileId: line.pricing.profileId }
        : { listingAggregateId, zones: line.pricing.zones }),
      units: line.quantity,
      subtotalMinor: lineValid ? lineSubtotal : Number.NaN,
      lineIds: [line.id],
    });
  }
  return [...groups.values()];
}

/** The zones and exclusions that price a group, with the digest of the profile bytes they were read from. */
export type GroupRateCard = {
  zones: readonly ShippingZone[];
  excludedCountries: readonly string[];
  profileSha256?: string;
};

export type GroupOptions =
  | { status: 'ready'; quotes: ShippingQuote[] }
  | { status: 'refused'; code: ShippingQuoteErrorCode };

export function groupOptions(group: ShippingGroup, card: GroupRateCard, destination: string): GroupOptions {
  const quotes = quoteAllShippingRatesV2(
    card.zones,
    card.excludedCountries,
    destination,
    group.units,
    group.subtotalMinor,
  );
  return quotes.ok ? { status: 'ready', quotes: quotes.value } : { status: 'refused', code: quotes.code };
}

/** The buyer's pick when it still exists, otherwise the cheapest rate, first in the zone's order on a tie. */
export function selectedRateId(quotes: readonly ShippingQuote[], picked: string | undefined): string | undefined {
  if (picked !== undefined && quotes.some(({ rateId }) => rateId === picked)) return picked;
  let cheapest: ShippingQuote | undefined;
  for (const quote of quotes) {
    if (cheapest === undefined || quote.amountMinor < cheapest.amountMinor) cheapest = quote;
  }
  return cheapest?.rateId;
}

/** One group's rate as the checkout command carries it. */
export type ShippingChoicePayload = {
  sellerPubky: string;
  rateId: string;
  profileId?: string;
  listingAggregateId?: string;
  profileSha256?: string;
};

export function shippingChoicePayload(
  group: ShippingGroup,
  rateId: string,
  card: Pick<GroupRateCard, 'profileSha256'>,
): ShippingChoicePayload {
  if (group.profileId !== undefined) {
    if (card.profileSha256 === undefined) throw new TypeError('A profile choice needs the digest of the profile read.');
    return {
      sellerPubky: group.sellerPubky,
      profileId: group.profileId,
      rateId,
      profileSha256: card.profileSha256,
    };
  }
  return { sellerPubky: group.sellerPubky, listingAggregateId: group.listingAggregateId, rateId };
}

/** The amount one group charges under a rate, or a refusal code. */
export function groupAmount(
  group: ShippingGroup,
  card: GroupRateCard,
  destination: string,
  rateId: string,
): ShippingQuote | ShippingQuoteErrorCode {
  const quote = quoteShippingV2(
    card.zones,
    card.excludedCountries,
    destination,
    rateId,
    group.units,
    group.subtotalMinor,
  );
  return quote.ok ? quote.value : quote.code;
}
