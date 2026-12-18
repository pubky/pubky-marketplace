'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Container } from '@/atoms/Container/Container';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { decimalMark, displayDecimal, readDecimal } from '@/i18n/decimal-input';
import { type CommerceAsset } from '@/libs/commerce/pricing';
import { AMOUNT_EXAMPLES, amountInputExample, amountInputUnitLabel } from '@/libs/commerce/pricing';
import { SHIPPING_MAX_RATES_PER_ZONE, SHIPPING_MAX_ZONES } from '@/libs/commerce/shipping-zones';
import {
  emptyShippingRate,
  emptyShippingZone,
  type ShippingRateFormValue,
  type ShippingZoneFormValue,
} from '@/libs/commerce/shipping-zones-form';

const PRICING_LABEL_KEYS: Record<
  ShippingRateFormValue['pricing'],
  'pricingFlat' | 'pricingPerItem' | 'pricingFlatFreeOver' | 'pricingPerItemFreeOver' | 'pricingFree'
> = {
  flat: 'pricingFlat',
  per_item: 'pricingPerItem',
  flat_free_over: 'pricingFlatFreeOver',
  per_item_free_over: 'pricingPerItemFreeOver',
  free: 'pricingFree',
};

const PRICING_OPTIONS = Object.keys(PRICING_LABEL_KEYS) as Array<ShippingRateFormValue['pricing']>;
const THRESHOLD_PRICING_OPTIONS = new Set<ShippingRateFormValue['pricing']>(['flat_free_over', 'per_item_free_over']);

function pricingOptionsForRate(
  currentPricing: ShippingRateFormValue['pricing'],
  shippingThresholdsAvailable: boolean,
): Array<ShippingRateFormValue['pricing']> {
  if (shippingThresholdsAvailable) return PRICING_OPTIONS;
  return PRICING_OPTIONS.filter((pricing) => !THRESHOLD_PRICING_OPTIONS.has(pricing) || pricing === currentPricing);
}

type Props = {
  /** Distinguishes the field ids of two editors on one page. */
  idPrefix: string;
  zones: ShippingZoneFormValue[];
  onChange: (zones: ShippingZoneFormValue[]) => void;
  asset: CommerceAsset;
  disabled?: boolean;
  /**
   * Whether the deployment advertises `capabilities.shipping_thresholds`.
   * Defaults to `false` (fail closed): new rates omit `flat_free_over` /
   * `per_item_free_over`, while already-stored threshold rates keep their
   * current option so sellers can still edit or downgrade them cleanly.
   */
  shippingThresholdsAvailable?: boolean;
};

/**
 * The zones of a shipping profile or of one listing: each zone names the
 * countries it serves (or the rest of the world) and carries the rates a
 * buyer picks from. Every field is typed text; `shippingZonesFromForm`
 * turns the result into the exact record, or says what to fix.
 */
export function MarketplaceShippingZonesEditor({
  idPrefix,
  zones,
  onChange,
  asset,
  disabled = false,
  shippingThresholdsAvailable = false,
}: Props) {
  const separator = decimalMark(useLocale());
  const ui = useTranslations('MarketplaceShippingZonesEditor');
  const unit = amountInputUnitLabel(asset);
  const example = amountInputExample(asset, AMOUNT_EXAMPLES.shipping);

  const updateZone = (zoneIndex: number, next: Partial<ShippingZoneFormValue>) =>
    onChange(zones.map((zone, index) => (index === zoneIndex ? { ...zone, ...next } : zone)));

  const updateRate = (zoneIndex: number, rateIndex: number, next: Partial<ShippingRateFormValue>) =>
    updateZone(zoneIndex, {
      rates: zones[zoneIndex].rates.map((rate, index) => (index === rateIndex ? { ...rate, ...next } : rate)),
    });

  return (
    <div className="grid gap-6" data-testid="shipping-zones-editor">
      {zones.map((zone, zoneIndex) => {
        const zoneId = `${idPrefix}-zone-${zoneIndex}`;
        return (
          <fieldset
            key={zone.zoneId}
            className="grid min-w-0 gap-4 rounded-md border border-border p-4"
            disabled={disabled}
          >
            <legend className="px-2 text-sm font-semibold">
              {ui('zone')} {zoneIndex + 1}
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Container className="gap-2">
                <Label htmlFor={`${zoneId}-name`} className={FORM_LABEL_CLASSES}>
                  {ui('zoneName')}
                </Label>
                <Input
                  theme="dashed"
                  id={`${zoneId}-name`}
                  value={zone.name}
                  placeholder={ui('europe')}
                  onChange={(event) => updateZone(zoneIndex, { name: event.target.value })}
                />
              </Container>
              <Container className="gap-2">
                <Label htmlFor={`${zoneId}-countries`} className={FORM_LABEL_CLASSES}>
                  {ui('countries')}
                </Label>
                <Input
                  theme="dashed"
                  id={`${zoneId}-countries`}
                  value={zone.countries}
                  placeholder={ui('deFrPt')}
                  onChange={(event) => updateZone(zoneIndex, { countries: event.target.value })}
                />
              </Container>
            </div>
            <Checkbox
              id={`${zoneId}-rest`}
              label={ui('everyOtherCountryNotNamedInAnotherZone')}
              checked={zone.restOfWorld}
              onCheckedChange={(checked) => updateZone(zoneIndex, { restOfWorld: checked === true })}
            />
            <div className="grid gap-4">
              {zone.rates.map((rate, rateIndex) => {
                const hasThreshold = rate.pricing === 'flat_free_over' || rate.pricing === 'per_item_free_over';
                const rateId = `${zoneId}-rate-${rateIndex}`;
                return (
                  <div key={rate.rateId} className="grid gap-3 rounded-md bg-muted/40 p-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Container className="gap-2">
                        <Label htmlFor={`${rateId}-label`} className={FORM_LABEL_CLASSES}>
                          {ui('rateLabel')}
                        </Label>
                        <Input
                          theme="dashed"
                          id={`${rateId}-label`}
                          value={rate.label}
                          placeholder={ui('standard')}
                          onChange={(event) => updateRate(zoneIndex, rateIndex, { label: event.target.value })}
                        />
                      </Container>
                      <Container className="gap-2">
                        <Label htmlFor={`${rateId}-pricing`} className={FORM_LABEL_CLASSES}>
                          {ui('chargedAs')}
                        </Label>
                        <Select
                          value={rate.pricing}
                          onValueChange={(pricing) =>
                            updateRate(zoneIndex, rateIndex, { pricing: pricing as ShippingRateFormValue['pricing'] })
                          }
                        >
                          <SelectTrigger
                            theme="dashed"
                            id={`${rateId}-pricing`}
                            className="min-h-12 text-left whitespace-normal data-[size=default]:h-auto"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {pricingOptionsForRate(rate.pricing, shippingThresholdsAvailable).map((pricing) => (
                              <SelectItem key={pricing} value={pricing}>
                                {ui(PRICING_LABEL_KEYS[pricing])}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Container>
                    </div>
                    <div
                      className={
                        rate.pricing === 'per_item_free_over'
                          ? 'grid gap-3 sm:grid-cols-5'
                          : 'grid gap-3 sm:grid-cols-4'
                      }
                    >
                      {rate.pricing !== 'free' && (
                        <Container className="gap-2">
                          <Label htmlFor={`${rateId}-amount`} className={FORM_LABEL_CLASSES}>
                            {rate.pricing === 'per_item' || rate.pricing === 'per_item_free_over'
                              ? ui('firstItemUnit', { unit: String(unit) })
                              : ui('priceUnit', { unit: String(unit) })}
                          </Label>
                          <Input
                            theme="dashed"
                            id={`${rateId}-amount`}
                            value={displayDecimal(rate.amount, separator)}
                            placeholder={displayDecimal(example, separator)}
                            onChange={(event) =>
                              updateRate(zoneIndex, rateIndex, { amount: readDecimal(event.target.value, separator) })
                            }
                          />
                        </Container>
                      )}
                      {(rate.pricing === 'per_item' || rate.pricing === 'per_item_free_over') && (
                        <Container className="gap-2">
                          <Label htmlFor={`${rateId}-additional`} className={FORM_LABEL_CLASSES}>
                            {ui('eachAdditional')}
                            {unit})
                          </Label>
                          <Input
                            theme="dashed"
                            id={`${rateId}-additional`}
                            value={displayDecimal(rate.additionalAmount, separator)}
                            placeholder={displayDecimal(example, separator)}
                            onChange={(event) =>
                              updateRate(zoneIndex, rateIndex, {
                                additionalAmount: readDecimal(event.target.value, separator),
                              })
                            }
                          />
                        </Container>
                      )}
                      {hasThreshold && (
                        <Container className="gap-2">
                          <Label htmlFor={`${rateId}-free-over`} className={FORM_LABEL_CLASSES}>
                            {ui('freeOverUnit', { unit: String(unit) })}
                          </Label>
                          <Input
                            theme="dashed"
                            id={`${rateId}-free-over`}
                            aria-describedby={`${rateId}-threshold-hint`}
                            value={displayDecimal(rate.freeOverAmount ?? '', separator)}
                            placeholder={displayDecimal(example, separator)}
                            onChange={(event) =>
                              updateRate(zoneIndex, rateIndex, {
                                freeOverAmount: readDecimal(event.target.value, separator),
                              })
                            }
                          />
                        </Container>
                      )}
                      <Container className="gap-2">
                        <Label htmlFor={`${rateId}-min`} className={FORM_LABEL_CLASSES}>
                          {ui('minDays')}
                        </Label>
                        <Input
                          theme="dashed"
                          id={`${rateId}-min`}
                          inputMode="numeric"
                          value={rate.minDays}
                          onChange={(event) => updateRate(zoneIndex, rateIndex, { minDays: event.target.value })}
                        />
                      </Container>
                      <Container className="gap-2">
                        <Label htmlFor={`${rateId}-max`} className={FORM_LABEL_CLASSES}>
                          {ui('maxDays')}
                        </Label>
                        <Input
                          theme="dashed"
                          id={`${rateId}-max`}
                          inputMode="numeric"
                          value={rate.maxDays}
                          onChange={(event) => updateRate(zoneIndex, rateIndex, { maxDays: event.target.value })}
                        />
                      </Container>
                    </div>
                    {hasThreshold && (
                      <Typography as="p" id={`${rateId}-threshold-hint`} className="text-xs text-muted-foreground">
                        {ui('freeOverHint')}
                      </Typography>
                    )}
                    {zone.rates.length > 1 && (
                      <div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="rounded-full"
                          aria-label={ui('removeRateValue1OfZoneValue2', {
                            value1: String(rateIndex + 1),
                            value2: String(zoneIndex + 1),
                          })}
                          onClick={() =>
                            updateZone(zoneIndex, { rates: zone.rates.filter((_, index) => index !== rateIndex) })
                          }
                        >
                          <Trash2 className="size-4" />
                          {ui('removeRate')}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {zone.rates.length < SHIPPING_MAX_RATES_PER_ZONE && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="rounded-full"
                  onClick={() =>
                    updateZone(zoneIndex, {
                      rates: [...zone.rates, emptyShippingRate({ label: ui('express'), minDays: '2', maxDays: '5' })],
                    })
                  }
                >
                  <Plus className="size-4" />
                  {ui('addARate')}
                </Button>
              )}
              {zones.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-full"
                  aria-label={ui('removeZoneValue1', { value1: String(zoneIndex + 1) })}
                  onClick={() => onChange(zones.filter((_, index) => index !== zoneIndex))}
                >
                  <Trash2 className="size-4" />
                  {ui('removeZone')}
                </Button>
              )}
            </div>
          </fieldset>
        );
      })}
      {zones.length < SHIPPING_MAX_ZONES && (
        <div>
          <Button
            type="button"
            variant="secondary"
            className="rounded-full"
            disabled={disabled}
            onClick={() => onChange([...zones, emptyShippingZone()])}
          >
            <Plus className="size-4" />
            {ui('addAZone')}
          </Button>
        </div>
      )}
      <Typography as="p" className="text-xs text-muted-foreground">
        {ui('aCountryNamedInAZoneUsesThat')} {unit}.
      </Typography>
    </div>
  );
}
