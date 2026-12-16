'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type Control, Controller } from 'react-hook-form';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import {
  IMPORT_SETTINGS_FIELDS,
  type ImportSettingsFormData,
} from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { useMarketplaceShippingProfiles } from '@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles';
import { shippingProfileFitsAsset } from '@/libs/commerce/shipping-profile';
import { currencyExponent } from '@/pipes/commerce/import-settings';

type Props = {
  control: Control<ImportSettingsFormData>;
  currency: string;
  idPrefix: string;
};

/** Picks the one shipping profile every imported listing uses; only profiles in the import's currency are offered. */
export function MarketplaceImportShippingProfilePicker({ control, currency, idPrefix }: Props) {
  const ui = useTranslations('MarketplaceImportShippingProfilePicker');
  const { state } = useMarketplaceShippingProfiles();
  const asset = { currency, exponent: currencyExponent(currency) };
  const usable =
    state.status === 'ready' ? state.profiles.filter(({ record }) => shippingProfileFitsAsset(record, asset)) : [];

  return (
    <Controller
      name={IMPORT_SETTINGS_FIELDS.SHIPPING_PROFILE}
      control={control}
      render={({ field, fieldState }) => (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-shipping-profile`}>{ui('shippingProfile')}</Label>
          <Select
            value={field.value === '' ? undefined : field.value}
            onValueChange={field.onChange}
            disabled={state.status !== 'ready'}
          >
            <SelectTrigger
              theme="secondary"
              id={`${idPrefix}-shipping-profile`}
              className="w-full"
              aria-label={ui('shippingProfile')}
            >
              <SelectValue placeholder={state.status === 'loading' ? ui('loadingProfiles') : ui('chooseAProfile')} />
            </SelectTrigger>
            <SelectContent>
              {usable.map(({ record }) => (
                <SelectItem key={record.profileId} value={record.profileId}>
                  {record.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Typography as="p" className="text-xs text-muted-foreground">
            {ui('everyImportedListingUsesThisProfileAndBuyers')}
            {state.status === 'ready' && usable.length === 0 && (
              <>
                {' '}
                {ui('youHaveNoProfileIn')} {currency}.{' '}
                <Link href={MARKETPLACE_ROUTES.SETTINGS_SHIPPING} className="underline">
                  {ui('createOneInYourShippingSettings')}
                </Link>
                .
              </>
            )}
          </Typography>
          {fieldState.error?.message && (
            <Typography as="p" role="alert" className="text-sm text-destructive">
              {fieldState.error.message}
            </Typography>
          )}
        </div>
      )}
    />
  );
}
