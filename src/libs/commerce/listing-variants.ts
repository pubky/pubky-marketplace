import { COMMERCE_LISTING_MAX_QUANTITY } from '@/config/commerce';

/** The money shape of a record's variant price. */
export interface ListingVariantMoney {
  amountMinor: number;
  currency: string;
  exponent: number;
}

/** The slice of a record variant that stock and price logic reads. */
export interface ListingVariantStockInput {
  id: string;
  sku?: string;
  quantity: number;
  enabled: boolean;
  priceOverride?: ListingVariantMoney;
}

/**
 * Sentinel `variant_identity` persisted on a legacy cart row when its prior
 * variant cannot be identified (missing, disabled, or no prior cached listing).
 * Valid `variantIdentityKey` strings are JSON arrays (`"[...]"`), so this
 * sentinel can never match any incoming variant until explicit reselection.
 */
export const UNIDENTIFIED_VARIANT_IDENTITY = 'missing';

/**
 * Normalized buyer-facing identity fingerprint for a variant: combines its
 * id, trimmed SKU, and sorted option entries. Used to detect when a seller
 * edit removes a variant and shifts another option into the same positional
 * id (for example, `variant_1` changing from S to M).
 */
export function variantIdentityKey(
  variant: Pick<ListingVariantStockInput, 'id' | 'sku'> & { options: Readonly<Record<string, string>> },
): string {
  const normalizedOptions = Object.entries(variant.options)
    .map(([key, value]) => [key.trim(), value.trim()] as const)
    .sort(([keyA, valueA], [keyB, valueB]) =>
      keyA < keyB ? -1 : keyA > keyB ? 1 : valueA < valueB ? -1 : valueA > valueB ? 1 : 0,
    );
  return JSON.stringify([variant.id, (variant.sku ?? '').trim(), normalizedOptions]);
}

/**
 * Buyer-facing option values (or SKU fallback when options are empty) for a
 * variant, captured on cart rows so a changed line still labels what the buyer
 * originally added instead of a newly shifted replacement.
 */
export function variantDisplayDetails(
  variant: Pick<ListingVariantStockInput, 'sku'> & { options: Readonly<Record<string, string>> },
): string[] {
  const optionValues = Object.values(variant.options)
    .map((value) => value.trim())
    .filter(Boolean);
  if (optionValues.length > 0) return optionValues;
  const trimmedSku = (variant.sku ?? '').trim();
  return trimmedSku ? [trimmedSku] : [];
}

/** Minimal cart-item shape needed to check whether a cart line's variant still matches the cached listing. */
export interface CartItemVariantCheckInput {
  variantId: string;
  variantIdentity?: string;
  variantNeedsReselection?: boolean;
  pricingSource?: 'listing' | 'offer';
  listing: {
    record: {
      variants: readonly (Pick<ListingVariantStockInput, 'id' | 'sku' | 'quantity'> & {
        enabled?: boolean;
        options?: Readonly<Record<string, string>>;
      })[];
    };
  };
}

/**
 * True when a cart line carries a captured variant identity (or explicit flag)
 * that no longer matches the listing's current variant row for `variantId`
 * (removed, disabled, or reassigned to a different option/SKU).
 */
export function cartItemHasVariantIdentityMismatch(item: CartItemVariantCheckInput): boolean {
  if (item.pricingSource === 'offer') return false;
  if (item.variantNeedsReselection === true) return true;
  if (item.variantIdentity === undefined) return false;
  if (item.variantIdentity === UNIDENTIFIED_VARIANT_IDENTITY) return true;
  const variant = item.listing.record.variants.find(({ id }) => id === item.variantId);
  if (!variant || variant.enabled === false) return true;
  return (
    variantIdentityKey({
      id: variant.id,
      sku: variant.sku,
      options: variant.options ?? {},
    }) !== item.variantIdentity
  );
}

/**
 * True when a cart line cannot be checked out as-is and requires the buyer to
 * reselect a variant (or remove the line): either its captured variant identity
 * no longer matches the listing's current row for `variantId`, or the listing
 * tracks multiple variants and `variantId` is gone/disabled.
 */
export function cartItemVariantNeedsReselection(item: CartItemVariantCheckInput): boolean {
  if (item.pricingSource === 'offer') return false;
  if (cartItemHasVariantIdentityMismatch(item)) return true;
  const variants = item.listing.record.variants;
  const variant = variants.find(({ id }) => id === item.variantId);
  if (!variant || variant.enabled === false) {
    const enabledCount = variants.filter((candidate) => candidate.enabled !== false).length;
    return enabledCount >= VARIANT_TRACKING_MIN_ENABLED;
  }
  return false;
}

/** One enabled variant as `listing.register` carries it. */
export interface RegisterListingVariant {
  id: string;
  quantity: number;
  sku?: string;
  /** The variant's own price, when it differs from the listing's. */
  unitPrice?: ListingVariantMoney;
}

/** One size's availability as the service serves it: no quantity on the public read. */
export interface ProjectedVariantAvailability {
  variantId: string;
  soldOut: boolean;
  /** The seller's store sells this size without a stock count (print-on-demand): never sold out. */
  madeToOrder?: boolean;
}

/** The service's view of a listing's stock that the sold-out logic reads. */
export interface ServiceListingAvailability {
  state: string;
  /** Present and true while any offered size is made to order. */
  madeToOrder?: boolean;
  variants?: readonly ProjectedVariantAvailability[] | null;
}

const NONE: ReadonlySet<string> = new Set();

/** How a made-to-order listing or size reads to a buyer in place of a stock count. */
export const MADE_TO_ORDER_LABEL = 'Made to order';

/** The smallest number of enabled variants the service tracks per size. */
export const VARIANT_TRACKING_MIN_ENABLED = 2;

/** True when the record offers two or more enabled variants, which the service tracks per size. */
export function tracksVariantStock(variants: readonly ListingVariantStockInput[]): boolean {
  return variants.filter((variant) => variant.enabled).length >= VARIANT_TRACKING_MIN_ENABLED;
}

/**
 * The `variants` a `listing.register` carries: the enabled variants in
 * record order, when the record offers two or more or an enabled variant sells
 * at its own price. Otherwise the listing registers one implicit row at its
 * own price exactly as before, so the field is omitted. The listing
 * `quantity` stays the sum of every record variant and is not built here.
 */
export function buildRegisterVariants(
  variants: readonly ListingVariantStockInput[],
): RegisterListingVariant[] | undefined {
  const enabled = variants.filter((variant) => variant.enabled);
  if (!tracksVariantStock(variants) && !enabled.some((variant) => variant.priceOverride)) return undefined;
  return enabled.map((variant) => ({
    id: variant.id,
    quantity: Math.min(variant.quantity, COMMERCE_LISTING_MAX_QUANTITY),
    ...(variant.sku ? { sku: variant.sku } : {}),
    ...(variant.priceOverride
      ? {
          unitPrice: {
            amountMinor: variant.priceOverride.amountMinor,
            currency: variant.priceOverride.currency,
            exponent: variant.priceOverride.exponent,
          },
        }
      : {}),
  }));
}

/** The ids the service reports sold out; empty when it reports no per-size rows. */
export function soldOutVariantIds(
  variants: readonly ProjectedVariantAvailability[] | undefined | null,
): ReadonlySet<string> {
  return new Set((variants ?? []).filter((variant) => variant.soldOut).map((variant) => variant.variantId));
}

/**
 * The sizes a listing's projection or public read reports sold out. The
 * service flags a size once it has no free unit, held units included, so
 * while the listing is held (`reserved`) a flag cannot tell a sold size from a
 * held one and none is taken as sold out.
 */
export function listingSoldOutVariantIds(
  availability: { state: string; variants?: readonly ProjectedVariantAvailability[] | null } | null | undefined,
): ReadonlySet<string> {
  if (!availability || availability.state === 'reserved') return new Set();
  return soldOutVariantIds(availability.variants);
}

/**
 * The sizes the service sells made to order. A listing that sells one variant
 * reports it on the listing only, so then every record variant is made to order.
 */
export function madeToOrderVariantIds(
  availability: ServiceListingAvailability | null | undefined,
  variants: readonly Pick<ListingVariantStockInput, 'id'>[],
): ReadonlySet<string> {
  if (!availability) return NONE;
  const rows = availability.variants ?? [];
  if (rows.length > 0) return new Set(rows.filter((row) => row.madeToOrder === true).map((row) => row.variantId));
  return availability.madeToOrder === true ? new Set(variants.map((variant) => variant.id)) : NONE;
}

/**
 * True when the service reports explicit per-size rows and the requested
 * variant id is absent from them. When the service omits per-size rows
 * (an implicit single-variant listing) or availability is absent, returns false.
 */
export function isVariantMissingFromAvailability(
  variantId: string,
  availability: { variants?: readonly ProjectedVariantAvailability[] | null } | null | undefined,
): boolean {
  const rows = availability?.variants;
  if (!rows || rows.length === 0) return false;
  return !rows.some((row) => row.variantId === variantId);
}

/**
 * The record variant ids absent from the service's explicit per-size rows.
 * Empty when the service omits per-size rows (an implicit single-variant
 * listing) or availability is absent.
 */
export function missingAvailabilityVariantIds(
  variants: readonly Pick<ListingVariantStockInput, 'id'>[],
  availability: { variants?: readonly ProjectedVariantAvailability[] | null } | null | undefined,
): ReadonlySet<string> {
  const rows = availability?.variants;
  if (!rows || rows.length === 0) return NONE;
  const present = new Set(rows.map((row) => row.variantId));
  const missing = variants.filter((variant) => !present.has(variant.id)).map((variant) => variant.id);
  return missing.length > 0 ? new Set(missing) : NONE;
}

/**
 * A size is sold out when the service says so or the seller's record has none
 * left. A made-to-order size is never sold out: its record quantity is not a count.
 */
export function isVariantSoldOut(
  variant: ListingVariantStockInput,
  serviceSoldOut: ReadonlySet<string>,
  madeToOrder: ReadonlySet<string> = NONE,
): boolean {
  if (madeToOrder.has(variant.id)) return false;
  return variant.quantity === 0 || serviceSoldOut.has(variant.id);
}

/**
 * True when the listing offers sizes and every offered size is sold out. A
 * listing with no enabled variant is not judged here.
 */
export function everyOfferedVariantSoldOut(
  variants: readonly ListingVariantStockInput[],
  serviceSoldOut: ReadonlySet<string>,
  madeToOrder: ReadonlySet<string> = NONE,
): boolean {
  const offered = variants.filter((variant) => variant.enabled);
  return offered.length > 0 && offered.every((variant) => isVariantSoldOut(variant, serviceSoldOut, madeToOrder));
}

/** The first size a buyer can pick: enabled and not sold out. */
export function firstAvailableVariantId(
  variants: readonly ListingVariantStockInput[],
  serviceSoldOut: ReadonlySet<string>,
  madeToOrder: ReadonlySet<string> = NONE,
): string | undefined {
  return variants.find((variant) => variant.enabled && !isVariantSoldOut(variant, serviceSoldOut, madeToOrder))?.id;
}

/**
 * The listing reads sold out from the service's own view: its state, a zero
 * listing quantity, or every size reported sold out. A held listing
 * (`reserved`) keeps reading as held. A made-to-order listing has no count, so
 * its zero quantity is not sold out.
 */
export function projectionReadsSoldOut(
  projection: ServiceListingAvailability & { availableQuantity?: number },
): boolean {
  if (projection.state === 'sold') return true;
  if (projection.madeToOrder === true) return false;
  if (projection.state === 'available' && projection.availableQuantity === 0) return true;
  const rows = projection.variants ?? [];
  return projection.state === 'available' && rows.length > 0 && rows.every((row) => row.soldOut);
}
