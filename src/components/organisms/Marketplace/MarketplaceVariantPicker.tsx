'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import { isVariantSoldOut, MADE_TO_ORDER_LABEL } from '@/libs/commerce/listing-variants';
import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import { formatStockQuantity, UNLIMITED_STOCK_LABEL } from '@/libs/commerce/unlimited-stock';

export const VARIANT_SOLD_OUT_LABEL = 'Sold out';

export interface MarketplaceVariantPickerProps {
  record: Pick<CommerceListingRecord, 'variants' | 'fulfillmentMethods'>;
  selectedVariantId: string | undefined;
  onSelect: (variantId: string) => void;
  /** Sizes the service reports sold out. Every one stays listed, disabled. */
  soldOutVariantIds: ReadonlySet<string>;
  /** Sizes the seller's store makes to order: never sold out, and shown without a count. */
  madeToOrderVariantIds?: ReadonlySet<string>;
  /**
   * Sizes absent from the service's explicit per-size availability rows.
   * Omitted from selectable options so removed sizes cannot be picked with stale stock counts.
   */
  unavailableVariantIds?: ReadonlySet<string>;
  /** Shown while no size is chosen. A caller that wants no default size passes no `selectedVariantId`. */
  placeholder?: string;
  /** False when the surrounding row already says what is being chosen. */
  showHeading?: boolean;
  className?: string;
}

/** The size picker. A sold-out size stays visible, disabled and labelled. */
export function MarketplaceVariantPicker({
  record,
  selectedVariantId,
  onSelect,
  soldOutVariantIds,
  madeToOrderVariantIds,
  unavailableVariantIds,
  placeholder,
  showHeading = true,
  className,
}: MarketplaceVariantPickerProps) {
  const ui = useTranslations('MarketplaceVariantPicker');
  const pointerTypeRef = useRef('touch');
  const confirmedThisOpenRef = useRef(false);
  const visibleVariants = unavailableVariantIds?.size
    ? record.variants.filter((variant) => !unavailableVariantIds.has(variant.id))
    : record.variants;
  const effectiveValue =
    selectedVariantId && visibleVariants.some((variant) => variant.id === selectedVariantId) ? selectedVariantId : '';
  // Radix Select suppresses onValueChange when the buyer clicks or confirms the
  // already-selected option; surface that confirmation once per menu open so
  // callers can distinguish an explicit choice from the initial default.
  const confirmAlreadySelected = (variantId: string, itemDisabled: boolean) => {
    if (itemDisabled || variantId !== effectiveValue || confirmedThisOpenRef.current) return;
    confirmedThisOpenRef.current = true;
    onSelect(variantId);
  };
  return (
    <div data-surface="marketplace-variant-picker" className={className}>
      {showHeading && (
        <Typography as="p" className="mb-2 text-sm font-semibold">
          {ui('variant')}
        </Typography>
      )}
      <Select
        value={effectiveValue}
        onValueChange={onSelect}
        onOpenChange={(open) => {
          if (open) confirmedThisOpenRef.current = false;
        }}
        disabled={visibleVariants.length === 0}
      >
        <SelectTrigger theme="secondary" className="w-full" aria-label={ui('chooseListingVariant')}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {visibleVariants.map((variant) => {
            const madeToOrder = madeToOrderVariantIds?.has(variant.id) === true;
            const soldOut = isVariantSoldOut(variant, soldOutVariantIds, madeToOrderVariantIds);
            const itemDisabled = !variant.enabled || soldOut;
            const stock = formatStockQuantity(record, variant.quantity);
            const availability = soldOut
              ? VARIANT_SOLD_OUT_LABEL
              : madeToOrder
                ? MADE_TO_ORDER_LABEL
                : stock === UNLIMITED_STOCK_LABEL
                  ? stock
                  : `${stock} left`;
            return (
              <SelectItem
                key={variant.id}
                value={variant.id}
                disabled={itemDisabled}
                onPointerDown={(event) => {
                  pointerTypeRef.current = event.pointerType;
                }}
                onPointerMove={(event) => {
                  pointerTypeRef.current = event.pointerType;
                }}
                onPointerUp={() => {
                  if (pointerTypeRef.current === 'mouse') {
                    confirmAlreadySelected(variant.id, itemDisabled);
                  }
                }}
                onClick={() => {
                  if (pointerTypeRef.current !== 'mouse') {
                    confirmAlreadySelected(variant.id, itemDisabled);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    confirmAlreadySelected(variant.id, itemDisabled);
                  }
                }}
              >
                {Object.values(variant.options).join(' · ') || variant.sku || ui('default')} · {availability}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );
}
