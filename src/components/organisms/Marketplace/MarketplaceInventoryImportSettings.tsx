'use client';

import { useLocale, useTranslations } from 'next-intl';
import { type Control, Controller, useWatch } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Switch } from '@/atoms/Switch/Switch';
import { Typography } from '@/atoms/Typography/Typography';
import {
  IMPORT_SETTINGS_FIELDS,
  type ImportSettingsFormData,
} from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { decimalMark, displayDecimal, readDecimal } from '@/i18n/decimal-input';
import { MarketplaceImportShippingProfilePicker } from '@/organisms/Marketplace/MarketplaceImportShippingProfilePicker';
import type { ImportSourceFormat } from '@/pipes/commerce/import-loss-report';

export type InventoryImportSettingsProps = {
  control: Control<ImportSettingsFormData>;
  currencyOptions: readonly string[];
  conditionOptions: readonly string[];
  format: ImportSourceFormat;
  busy?: boolean;
  onApply?: () => void;
  /** One click on "Use free shipping": chooses it and applies the settings. */
  onChooseFreeShipping?: () => void;
};

const IMPORT_FORMAT_INTRO: Record<ImportSourceFormat, string> = {
  woocommerce: 'WooCommerce export detected. These apply to every listing in this file.',
  woocommerce_store: 'WooCommerce store read. These apply to every listing from this store.',
  shopify: 'Shopify export detected. These apply to every listing in this file.',
};

function conditionLabel(value: string): string {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <Typography as="p" role="alert" className="text-sm text-destructive">
      {message}
    </Typography>
  );
}

export function MarketplaceInventoryImportSettings({
  control,
  currencyOptions,
  conditionOptions,
  format,
  busy = false,
  onApply,
  onChooseFreeShipping,
}: InventoryImportSettingsProps) {
  const ui = useTranslations('MarketplaceInventoryImportSettings');
  const separator = decimalMark(useLocale());
  const shippingMode = useWatch({ control, name: IMPORT_SETTINGS_FIELDS.SHIPPING_MODE });
  const currency = useWatch({ control, name: IMPORT_SETTINGS_FIELDS.CURRENCY });
  const minDays = useWatch({ control, name: IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS });
  const maxDays = useWatch({ control, name: IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS });

  return (
    <section className="flex flex-col gap-3" aria-label={ui('importSettings')} data-testid="inventory-import-settings">
      <div className="flex flex-col gap-1">
        <Typography as="h3" className="text-base font-semibold">
          {ui('importSettings')}
        </Typography>
        <Typography as="p" className="text-sm text-muted-foreground">
          {IMPORT_FORMAT_INTRO[format]}
        </Typography>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Controller
          name={IMPORT_SETTINGS_FIELDS.CURRENCY}
          control={control}
          render={({ field, fieldState }) => (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-currency">{ui('listingCurrency')}</Label>
              <Select value={field.value} onValueChange={field.onChange} disabled={format === 'woocommerce_store'}>
                <SelectTrigger
                  theme="secondary"
                  id="import-currency"
                  className="w-full"
                  aria-label={ui('listingCurrency')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Typography as="p" className="text-xs text-muted-foreground">
                {format === 'woocommerce_store'
                  ? ui('setByYourStorePricesAreReadAs')
                  : ui('pricesAreReadAsIsInThisCurrency')}
              </Typography>
              <FieldError message={fieldState.error?.message} />
            </div>
          )}
        />

        <Controller
          name={IMPORT_SETTINGS_FIELDS.CONDITION}
          control={control}
          render={({ field, fieldState }) => (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-condition">{ui('condition')}</Label>
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger theme="secondary" id="import-condition" className="w-full" aria-label={ui('condition')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {conditionOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {conditionLabel(option)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError message={fieldState.error?.message} />
            </div>
          )}
        />

        <Controller
          name={IMPORT_SETTINGS_FIELDS.COUNTRY_CODE}
          control={control}
          render={({ field, fieldState }) => (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-country">{ui('shipsFromCountryCode')}</Label>
              <Input
                {...field}
                id="import-country"
                theme="outline"
                maxLength={2}
                autoCapitalize="characters"
                aria-invalid={fieldState.error ? true : undefined}
              />
              <Typography as="p" className="text-xs text-muted-foreground">
                {ui('requiredFilledInFromYourShopSettingsWhen')}
              </Typography>
              <FieldError message={fieldState.error?.message} />
            </div>
          )}
        />

        <Controller
          name={IMPORT_SETTINGS_FIELDS.SHIPPING_MODE}
          control={control}
          render={({ field, fieldState }) => (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-shipping">{ui('defaultShipping')}</Label>
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger
                  theme="secondary"
                  id="import-shipping"
                  className="w-full"
                  aria-label={ui('defaultShipping')}
                >
                  <SelectValue placeholder={ui('chooseShipping')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="free">{ui('freeShipping')}</SelectItem>
                  <SelectItem value="flat">{ui('flatRate')}</SelectItem>
                  <SelectItem value="profile">{ui('shippingProfile')}</SelectItem>
                </SelectContent>
              </Select>
              {field.value === '' && (
                <Typography as="p" className="text-xs text-muted-foreground">
                  {ui('requiredEveryImportedListingNeedsAShippingOption')}
                </Typography>
              )}
              {field.value === '' && onChooseFreeShipping && (
                <div>
                  <Button variant="secondary" className="rounded-full" onClick={onChooseFreeShipping}>
                    {ui('useFreeShipping')}
                    {minDays}–{maxDays} {ui('days')}
                  </Button>
                </div>
              )}
              <FieldError message={fieldState.error?.message} />
            </div>
          )}
        />

        {shippingMode === 'flat' && (
          <Controller
            name={IMPORT_SETTINGS_FIELDS.SHIPPING_PRICE}
            control={control}
            render={({ field, fieldState }) => (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="import-shipping-price">
                  {ui('flatRate2')}
                  {currency})
                </Label>
                <Input
                  {...field}
                  id="import-shipping-price"
                  value={displayDecimal(field.value, separator)}
                  onChange={(event) => field.onChange(readDecimal(event.target.value, separator))}
                  theme="outline"
                  inputMode="decimal"
                  aria-invalid={fieldState.error ? true : undefined}
                />
                <FieldError message={fieldState.error?.message} />
              </div>
            )}
          />
        )}

        {shippingMode === 'profile' && (
          <MarketplaceImportShippingProfilePicker control={control} currency={currency} idPrefix="import" />
        )}

        {shippingMode !== 'profile' && (
          <>
            <Controller
              name={IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS}
              control={control}
              render={({ field, fieldState }) => (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="import-shipping-min">{ui('deliveryFewestDays')}</Label>
                  <Input
                    {...field}
                    id="import-shipping-min"
                    theme="outline"
                    inputMode="numeric"
                    aria-invalid={fieldState.error ? true : undefined}
                  />
                  <FieldError message={fieldState.error?.message} />
                </div>
              )}
            />

            <Controller
              name={IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS}
              control={control}
              render={({ field, fieldState }) => (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="import-shipping-max">{ui('deliveryMostDays')}</Label>
                  <Input
                    {...field}
                    id="import-shipping-max"
                    theme="outline"
                    inputMode="numeric"
                    aria-invalid={fieldState.error ? true : undefined}
                  />
                  <FieldError message={fieldState.error?.message} />
                </div>
              )}
            />
          </>
        )}

        {(format === 'woocommerce' || format === 'woocommerce_store') && (
          <Controller
            name={IMPORT_SETTINGS_FIELDS.UNMANAGED_STOCK}
            control={control}
            render={({ field, fieldState }) => (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="import-unmanaged-stock">{ui('defaultQuantity')}</Label>
                <Input
                  {...field}
                  id="import-unmanaged-stock"
                  theme="outline"
                  inputMode="numeric"
                  aria-invalid={fieldState.error ? true : undefined}
                />
                <Typography as="p" className="text-xs text-muted-foreground">
                  {format === 'woocommerce_store'
                    ? ui('aStoreSharesACountOnlyWhenStock')
                    : ui('forProductsThatAreInStockWithoutA')}
                </Typography>
                <FieldError message={fieldState.error?.message} />
              </div>
            )}
          />
        )}
      </div>

      {format === 'shopify' && (
        <Controller
          name={IMPORT_SETTINGS_FIELDS.USE_CSV_QUANTITIES}
          control={control}
          render={({ field }) => (
            <div className="flex items-start justify-between gap-3 rounded-md border border-input p-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="import-use-csv-quantities">{ui('useCsvQuantitiesAsTotalStock')}</Label>
                <Typography as="p" className="text-xs text-muted-foreground">
                  {ui('aShopifyExportDoesNotSayWhichLocation')}
                </Typography>
              </div>
              <Switch
                id="import-use-csv-quantities"
                aria-label={ui('useCsvQuantitiesAsTotalStock')}
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            </div>
          )}
        />
      )}

      <div>
        <Button variant="secondary" className="rounded-full" disabled={busy} onClick={onApply}>
          {ui('applySettings')}
        </Button>
      </div>
    </section>
  );
}
