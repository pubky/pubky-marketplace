'use client';

import { useEffect, useRef } from 'react';
import { ImagePlus, Store, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type Control, Controller, useWatch } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Label } from '@/atoms/Label/Label';
import { RadioGroup, RadioGroupItem } from '@/atoms/RadioGroup/RadioGroup';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Switch } from '@/atoms/Switch/Switch';
import { Typography } from '@/atoms/Typography/Typography';
import {
  COMMERCE_DEFAULT_AUTO_COMPLETE_DAYS,
  COMMERCE_DEFAULT_DELIVERY_ASSUME_DAYS,
  COMMERCE_SHOP_TERM_DAYS_MAX,
  COMMERCE_SHOP_TERM_DAYS_MIN,
} from '@/config/commerce';
import { isStoreMode } from '@/config/store-mode';
import type {
  ShopImageSlot,
  useMarketplaceShopSettings,
} from '@/hooks/useMarketplaceShopSettings/useMarketplaceShopSettings';
import type { MarketplaceShopSettingsData } from '@/hooks/useMarketplaceShopSettings/useMarketplaceShopSettings.types';
import { usePaymentConfirmationMode } from '@/hooks/usePaymentConfirmationMode/usePaymentConfirmationMode';
import { useSellerAnnualLimit } from '@/hooks/useSellerAnnualLimit/useSellerAnnualLimit';
import { useSellerPaymentAutoConfirm } from '@/hooks/useSellerPaymentAutoConfirm/useSellerPaymentAutoConfirm';
import { SELLER_STATUS_COPY } from '@/libs/commerce/eu-region';
import { formatShipsToCountries, parseShipsToField, shipsToFieldError } from '@/libs/commerce/ships-to';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { InfoHint } from '@/molecules/InfoHint/InfoHint';
import { SellerAnnualLimitNotice } from '@/molecules/Marketplace/SellerAnnualLimitNotice';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { useAuthStore } from '@/stores/auth/auth.store';

export interface MarketplaceShopSettingsFormProps {
  onSaved?: () => void;
}

export type MarketplaceShopSettings = ReturnType<typeof useMarketplaceShopSettings>;

export interface MarketplaceShopSettingsFormViewProps extends MarketplaceShopSettingsFormProps {
  settings: MarketplaceShopSettings;
}

export function MarketplaceShopSettingsFormView({ settings, onSaved }: MarketplaceShopSettingsFormViewProps) {
  const ui = useTranslations('MarketplaceShopSettingsForm');
  if (settings.isLoading) {
    return <Skeleton className="h-96 w-full" />;
  }

  if (settings.loadError) {
    return (
      <Card className="border">
        <CardContent className="grid gap-4 px-6">
          <Typography as="p" role="alert">
            {ui('couldnTLoadYourCurrentShopSettingsTry')}
          </Typography>
          <Button variant="secondary" className="w-fit rounded-full" onClick={settings.reload}>
            {ui('tryAgain')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  return <MarketplaceShopSettingsLoaded settings={settings} onSaved={onSaved} />;
}

/** Radix radio value for an unset seller declaration in Solo shop mode; maps to `""` in form state. */
const UNDECLARED_SELLER_STATUS = 'undeclared';

function MarketplaceShopSettingsLoaded({ settings, onSaved }: MarketplaceShopSettingsFormViewProps) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceShopSettingsForm');
  const soloShop = isStoreMode();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const annualLimit = useSellerAnnualLimit(currentUserPubky, settings.revision);
  const sellerStatus = useWatch({ control: settings.form.control, name: 'sellerStatus' });
  const reconfirmationRequired =
    annualLimit.status === 'ready' && annualLimit.limit.reconfirmationRequired === true && sellerStatus === 'private';

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    const startPathname = typeof window !== 'undefined' ? window.location.pathname : null;
    const succeeded = await settings.submit();
    const sameRoute =
      startPathname === null || typeof window === 'undefined' || window.location.pathname === startPathname;
    if (succeeded && mountedRef.current && sameRoute) onSaved?.();
  };

  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <div>
          <Typography as="h2" className="text-xl font-semibold">
            {settings.hasShop ? ui('shopDetailsAndPolicies') : ui('createYourStorefront')}
          </Typography>
          <Typography as="p" className="text-sm text-muted-foreground">
            {settings.hasShop
              ? ui('publicOwnerSignedStorefrontSettingsRevisionRevision', { revision: String(settings.revision) })
              : ui('buyersSeeThisOnYourPublicStorefrontAnd')}
          </Typography>
        </div>
        <SettingsSectionContent>
          <ShopImageField
            slot={settings.avatar}
            label={ui('avatar')}
            description={ui('squareImageShownOnYourStorefrontAndNext')}
            shape="avatar"
            disabled={settings.isSaving}
          />
          <ShopImageField
            slot={settings.banner}
            label={ui('banner')}
            description={ui('wideImageAcrossTheTopOfYourStorefront')}
            shape="banner"
            disabled={settings.isSaving}
          />

          <ControlledInputField
            name="name"
            control={settings.form.control}
            label={ui('shopName')}
            placeholder={ui('eGSatoshiVintage')}
          />
          <ControlledTextareaField name="bio" control={settings.form.control} label={ui('aboutYourShop')} />
          <div className="grid gap-4 sm:grid-cols-2">
            <ControlledInputField
              name="countryCode"
              control={settings.form.control}
              label={ui('country')}
              placeholder={ui('twoLetterCode')}
              disabled={settings.countryLocked}
            />
            <ControlledInputField name="region" control={settings.form.control} label={ui('region')} />
          </div>
          {settings.countryLockedMessage && (
            <Typography
              as="p"
              role="status"
              className="-mt-2 text-sm text-muted-foreground"
              data-testid="shop-settings-country-locked"
            >
              {settings.countryLockedMessage}
            </Typography>
          )}
          {settings.countryBlocked && !settings.form.formState.errors.countryCode && (
            <Typography
              as="p"
              role="status"
              className="-mt-2 text-sm text-destructive"
              data-testid="shop-settings-country-blocked"
            >
              {productText('sellingIsnTAvailableFromThisCountryYet')}
            </Typography>
          )}

          <ControlledTextareaField
            name="shippingPolicy"
            control={settings.form.control}
            label={ui('shippingPolicy')}
            placeholder={ui('eGShipsWithinThreeBusinessDays')}
          />
          <div className="grid gap-2" data-testid="shop-settings-ships-to">
            <ControlledInputField
              name="shipsToCountries"
              control={settings.form.control}
              label={ui('shipsToCountryCodes')}
              placeholder={ui('anywhere')}
              disabled={settings.isSaving}
            />
            <ShipsToHint control={settings.form.control} />
          </div>
          <ControlledTextareaField
            name="returnPolicy"
            control={settings.form.control}
            label={ui('returnPolicy')}
            placeholder={ui('eGReturnsAcceptedWithin30DaysUnless')}
          />

          <Controller
            name="sellerStatus"
            control={settings.form.control}
            render={({ field, fieldState }) => (
              <div className="grid gap-3" data-testid="shop-settings-seller-status">
                <div>
                  <Typography as="p" className="text-sm font-medium">
                    {ui('howDoYouSell')}
                  </Typography>
                  <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                    {ui('buyersSeeThisNextToYourListingsIt')}
                  </Typography>
                </div>
                <RadioGroup
                  ref={field.ref}
                  value={soloShop && field.value === '' ? UNDECLARED_SELLER_STATUS : field.value}
                  onValueChange={(value) => field.onChange(value === UNDECLARED_SELLER_STATUS ? '' : value)}
                  disabled={settings.isSaving}
                  aria-label={ui('howDoYouSell')}
                >
                  {soloShop && (
                    <RadioGroupItem
                      value={UNDECLARED_SELLER_STATUS}
                      variant="box"
                      label={ui('notSpecified')}
                      description={ui('leaveThisUnsetToOmitASellerDeclaration')}
                    />
                  )}
                  {(['private', 'trader'] as const).map((status) => (
                    <RadioGroupItem
                      key={status}
                      value={status}
                      variant="box"
                      label={SELLER_STATUS_COPY[status].choice}
                      description={SELLER_STATUS_COPY[status].detail}
                    />
                  ))}
                </RadioGroup>
                {fieldState.error && (
                  <Typography as="p" className="text-sm text-destructive" role="alert">
                    {fieldState.error.message}
                  </Typography>
                )}
              </div>
            )}
          />
          {annualLimit.status === 'ready' && <SellerAnnualLimitNotice limit={annualLimit.limit} />}
          {reconfirmationRequired && (
            <Controller
              name="confirmPrivateStatus"
              control={settings.form.control}
              render={({ field }) => (
                <Checkbox
                  checked={field.value}
                  onCheckedChange={(checked) => field.onChange(checked === true)}
                  label={ui('iConfirmIStillSellAsAPrivate')}
                  description={ui('savingWithThisTickedLetsBuyersInThe')}
                />
              )}
            />
          )}

          <div className="grid gap-4">
            <div>
              <Typography as="p" className="text-sm font-medium">
                {ui('afterPurchase')}
              </Typography>
              <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                {ui('youDecideHowLongAnOrderWaitsBefore')} {COMMERCE_SHOP_TERM_DAYS_MIN} {ui('to')}{' '}
                {COMMERCE_SHOP_TERM_DAYS_MAX} {ui('daysOrLeaveAFieldEmptyForThe')}
              </Typography>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <ControlledInputField
                name="deliveryAssumeDays"
                control={settings.form.control}
                label={ui('deliveryAssumedAfterDays')}
                placeholder={ui('defaultCommerceDefaultDeliveryAssumeDays', {
                  COMMERCE_DEFAULT_DELIVERY_ASSUME_DAYS: String(COMMERCE_DEFAULT_DELIVERY_ASSUME_DAYS),
                })}
                maxLength={2}
                disabled={settings.isSaving}
              />
              <ControlledInputField
                name="autoCompleteDays"
                control={settings.form.control}
                label={ui('orderCompletesAfterDeliveryDays')}
                placeholder={ui('defaultCommerceDefaultAutoCompleteDays', {
                  COMMERCE_DEFAULT_AUTO_COMPLETE_DAYS: String(COMMERCE_DEFAULT_AUTO_COMPLETE_DAYS),
                })}
                maxLength={2}
                disabled={settings.isSaving}
              />
            </div>
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('deliveryIsAssumedThisManyDaysAfterYou')}
            </Typography>
          </div>

          <Controller
            name="vacationMode"
            control={settings.form.control}
            render={({ field }) => (
              <div>
                <Label className="justify-between">
                  {ui('vacationMode')}
                  <Switch checked={field.value} onCheckedChange={field.onChange} aria-label={ui('vacationMode')} />
                </Label>
                <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                  {ui('showsAVacationNoticeOnYourShopAnd')}
                </Typography>
              </div>
            )}
          />
          <SellerPaymentConfirmationSettings control={settings.form.control} isSaving={settings.isSaving} />
          <Button size="lg" className="w-full rounded-full" disabled={settings.isSaving} onClick={() => void submit()}>
            {settings.isSaving ? ui('saving') : ui('saveStorefront')}
          </Button>
        </SettingsSectionContent>
      </CardContent>
    </Card>
  );
}

function ShipsToHint({ control }: { control: Control<MarketplaceShopSettingsData> }) {
  const ui = useTranslations('MarketplaceShopSettingsForm');
  const value = useWatch({ control, name: 'shipsToCountries' });
  const codes = parseShipsToField(value ?? '');
  const valid = codes.length > 0 && shipsToFieldError(value) === null;

  return (
    <Typography as="p" className="text-sm text-muted-foreground" data-testid="shop-settings-ships-to-hint">
      {valid
        ? ui('buyersSeeShipsToValue1AndCheckoutOnly', { value1: String(formatShipsToCountries(codes)) })
        : ui('twoLetterCodesSeparatedByCommasForExample')}
    </Typography>
  );
}

function ShopImageField({
  slot,
  label,
  description,
  shape,
  disabled,
}: {
  slot: ShopImageSlot;
  label: string;
  description: string;
  shape: 'avatar' | 'banner';
  disabled: boolean;
}) {
  const ui = useTranslations('MarketplaceShopSettingsForm');
  const { previewUrl, hasImage, error, inputRef, choose, onInputChange, remove } = slot;
  const errorMessage =
    error === 'invalid-type'
      ? ui('chooseAnImageFileJpegPngOrWebp')
      : error === 'too-large'
        ? ui('thisImageIsTooLarge')
        : null;

  return (
    <div>
      <Typography as="p" className="text-sm font-medium">
        {label}
      </Typography>
      <Typography as="p" className="mt-1 text-sm text-muted-foreground">
        {description}
      </Typography>
      <div
        className={
          shape === 'banner'
            ? 'mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center'
            : 'mt-3 flex items-center gap-4'
        }
      >
        <div
          className={
            shape === 'avatar'
              ? 'flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-muted text-muted-foreground'
              : 'flex h-20 w-full max-w-60 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted text-muted-foreground'
          }
        >
          {previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- homeserver media and object URLs bypass Next image optimization
            <img
              src={previewUrl}
              alt={ui('labelPreview', { label: String(label) })}
              className="size-full object-cover object-center"
            />
          ) : (
            <Store className="size-8" aria-hidden />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-full"
            disabled={disabled}
            onClick={choose}
          >
            <ImagePlus className="size-4" />
            {hasImage ? ui('replaceShape', { shape: String(shape) }) : ui('addShape', { shape: String(shape) })}
          </Button>
          {hasImage && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rounded-full"
              disabled={disabled}
              onClick={remove}
            >
              <Trash2 className="size-4" />
              {ui('remove')}
            </Button>
          )}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        aria-label={ui('chooseValue1Image', { value1: String(label.toLowerCase()) })}
        onChange={onInputChange}
      />
      {errorMessage && (
        <Typography as="p" role="alert" className="mt-2 text-sm text-destructive">
          {errorMessage}
        </Typography>
      )}
    </div>
  );
}

/**
 * Who confirms the seller's payments. On a seller-confirmed deployment every
 * payment waits for the seller, so the per-seller Bitcoin option is moot and
 * is replaced by what happens instead, and by the switch that lets this
 * browser confirm matching payments for them while they are signed in (on by
 * default). An `automatic` deployment keeps the per-seller Bitcoin option and
 * offers no automatic confirmation: a seller who opts in confirms each Bitcoin
 * payment by hand, as before.
 */
function SellerPaymentConfirmationSettings({
  control,
  isSaving,
}: {
  control: Control<MarketplaceShopSettingsData>;
  isSaving: boolean;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceShopSettingsForm');
  const mode = usePaymentConfirmationMode();
  const autoConfirm = useSellerPaymentAutoConfirm();
  return (
    <>
      {mode === 'seller' ? (
        <div data-testid="shop-settings-seller-confirms">
          <Typography as="p" className="text-sm font-medium">
            {ui('youConfirmYourPayments')}
          </Typography>
          <Typography as="p" className="mt-1 text-sm text-muted-foreground">
            {productText('anOrderIsMarkedPaidOnlyWhenYouConfirm')}
          </Typography>
        </div>
      ) : (
        <Controller
          name="confirmBitcoinPayments"
          control={control}
          render={({ field }) => (
            <div data-testid="shop-settings-confirm-bitcoin">
              <Label className="justify-between">
                <span className="flex items-center gap-1.5">
                  {ui('iConfirmMyOwnBitcoinPayments')}
                  <InfoHint label={ui('aboutConfirmingBitcoinPayments')}>
                    {ui('youConfirmEachPaykitBitcoinPaymentFromThe')}
                  </InfoHint>
                </span>
                <Switch
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={isSaving || mode === 'checking'}
                  aria-label={ui('iConfirmMyOwnBitcoinPayments')}
                />
              </Label>
              <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                {ui('aBitcoinPaymentIsnTMarkedPaidUntil')}
              </Typography>
            </div>
          )}
        />
      )}
      {mode === 'seller' && (
        <div data-testid="shop-settings-auto-confirm">
          <Label className="justify-between">
            <span className="flex items-center gap-1.5">
              {ui('confirmMatchingPaymentsAutomatically')}
              <InfoHint label={ui('aboutConfirmingPaymentsAutomatically')}>
                {productText('thisBrowserChecksYourOrdersEvery30SecondsWhile')}
              </InfoHint>
            </span>
            <Switch
              checked={autoConfirm.enabled}
              onCheckedChange={autoConfirm.setEnabled}
              aria-label={ui('confirmMatchingPaymentsAutomatically')}
            />
          </Label>
          <Typography as="p" className="mt-1 text-sm text-muted-foreground">
            {productText('whileYouReSignedInOnThisBrowserIt')}
          </Typography>
        </div>
      )}
    </>
  );
}
