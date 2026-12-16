'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ArrowRight, Package, Pencil, Plus, Trash2 } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { readMarketplaceListingComposerReturnTo } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Label } from '@/atoms/Label/Label';
import { Link } from '@/atoms/Link/Link';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { isListingCurrencyCode, LISTING_CURRENCY_CODES, listingCurrencyPickerLabel } from '@/config/currencies';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { useDisplayCurrency } from '@/hooks/useDisplayCurrency/useDisplayCurrency';
import { useMarketplaceShippingIntegration } from '@/hooks/useMarketplaceShippingIntegration/useMarketplaceShippingIntegration';
import {
  bareShippingPresetId,
  useMarketplaceShippingPresets,
} from '@/hooks/useMarketplaceShippingPresets/useMarketplaceShippingPresets';
import { shippingPresetMoney } from '@/hooks/useMarketplaceShippingPresets/useMarketplaceShippingPresets.types';
import { useMyDeliveryKey } from '@/hooks/useMyDeliveryKey/useMyDeliveryKey';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { formatCommerceMoney } from '@/libs/commerce/format';
import {
  consumeListingComposerReturnTo,
  peekListingComposerReturnTo,
  rememberListingComposerReturnTo,
} from '@/libs/commerce/listing-publish-guards';
import {
  AMOUNT_EXAMPLES,
  amountInputExample,
  amountInputFromMoney,
  amountInputSchemaForAsset,
  amountInputUnitLabel,
  assetForListingCurrency,
} from '@/libs/commerce/pricing';
import { isPlausibleShippoApiKey, type ShipFromAddress } from '@/libs/commerce/shipping';
import type { CommerceShippingPresetModelSchema } from '@/models/commerce/commerce.schema';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { BackToMyShop } from '@/molecules/Marketplace/BackToMyShop';
import { DeliveryPrivacyCard } from '@/molecules/Marketplace/DeliveryPrivacyCard';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';
import { MarketplaceShippingProfilesCard } from '@/organisms/Marketplace/MarketplaceShippingProfilesCard';

const shippoFormSchema = z.object({
  shippoApiKey: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || isPlausibleShippoApiKey(value),
      'Shippo API tokens start with shippo_ (from your Shippo account settings).',
    ),
  fromName: z.string().trim().min(1, 'Required.').max(100),
  fromLine1: z.string().trim().min(1, 'Required.').max(200),
  fromLine2: z.string().trim().max(200),
  fromCity: z.string().trim().min(1, 'Required.').max(100),
  fromRegion: z.string().trim().max(100),
  fromPostalCode: z.string().trim().min(1, 'Required.').max(20),
  fromCountryCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, 'Two-letter country code (e.g. US, HR).'),
  fromPhone: z.string().trim().max(30),
  fromEmail: z.string().trim().max(100),
});

type ShippoFormData = z.infer<typeof shippoFormSchema>;

const shippoFormDefaults: ShippoFormData = {
  shippoApiKey: '',
  fromName: '',
  fromLine1: '',
  fromLine2: '',
  fromCity: '',
  fromRegion: '',
  fromPostalCode: '',
  fromCountryCode: '',
  fromPhone: '',
  fromEmail: '',
};

function shipFromToForm(shipFrom: ShipFromAddress): Omit<ShippoFormData, 'shippoApiKey'> {
  return {
    fromName: shipFrom.name,
    fromLine1: shipFrom.line1,
    fromLine2: shipFrom.line2,
    fromCity: shipFrom.city,
    fromRegion: shipFrom.region,
    fromPostalCode: shipFrom.postalCode,
    fromCountryCode: shipFrom.countryCode,
    fromPhone: shipFrom.phone,
    fromEmail: shipFrom.email,
  };
}

/** The Shippo integration card: seller-owned token + ship-from address. */
function ShippoIntegrationCard() {
  const ui = useTranslations('MarketplaceShippingSettings');
  const shipping = useMarketplaceShippingIntegration();
  const form = useForm<ShippoFormData>({
    resolver: useLocalizedFormResolver(shippoFormSchema),
    defaultValues: shippoFormDefaults,
    mode: 'onChange',
  });

  useEffect(() => {
    if (shipping.config?.shipFrom) {
      form.reset({ shippoApiKey: '', ...shipFromToForm(shipping.config.shipFrom) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shipping.config]);

  if (!shipping.enabled) return null;

  const submit = form.handleSubmit(async (data) => {
    const saved = await shipping.save({
      // Empty means "keep the stored token" (it is write-only: never read back into the form).
      ...(data.shippoApiKey ? { shippoApiKey: data.shippoApiKey } : {}),
      shipFrom: {
        name: data.fromName,
        line1: data.fromLine1,
        line2: data.fromLine2,
        city: data.fromCity,
        region: data.fromRegion,
        postalCode: data.fromPostalCode,
        countryCode: data.fromCountryCode.toUpperCase(),
        phone: data.fromPhone,
        email: data.fromEmail,
      },
    });
    if (saved) form.setValue('shippoApiKey', '');
  });

  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <div>
          <div className="flex items-center gap-2">
            <Typography as="h2" className="text-xl font-semibold">
              {ui('shippoIntegration')}
            </Typography>
            {shipping.config?.shippoApiKeySet && <Badge variant="secondary">{ui('tokenSaved')}</Badge>}
          </div>
          <Typography as="p" className="mt-1 text-sm text-muted-foreground">
            {ui('buyRealShippingLabelsForPaidOrdersWith')}
          </Typography>
        </div>
        <SettingsSectionContent>
          {shipping.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <>
              <ControlledInputField
                name="shippoApiKey"
                control={form.control}
                label={shipping.config?.shippoApiKeySet ? ui('replaceShippoApiTokenOptional') : ui('shippoApiToken')}
                placeholder={ui('shippoLive')}
              />
              <Typography as="h3" className="mt-1 font-semibold">
                {ui('shipFromAddress')}
              </Typography>
              <div className="grid gap-4 sm:grid-cols-2">
                <ControlledInputField
                  name="fromName"
                  control={form.control}
                  label={ui('name')}
                  placeholder={ui('oliveGroveFarm')}
                />
                <ControlledInputField
                  name="fromLine1"
                  control={form.control}
                  label={ui('street')}
                  placeholder={ui('maslinska1')}
                />
                <ControlledInputField name="fromLine2" control={form.control} label={ui('streetLine2Optional')} />
                <ControlledInputField
                  name="fromCity"
                  control={form.control}
                  label={ui('city')}
                  placeholder={ui('split')}
                />
                <ControlledInputField name="fromRegion" control={form.control} label={ui('regionStateOptional')} />
                <ControlledInputField
                  name="fromPostalCode"
                  control={form.control}
                  label={ui('postalCode')}
                  placeholder="21000"
                />
                <ControlledInputField
                  name="fromCountryCode"
                  control={form.control}
                  label={ui('countryCode')}
                  placeholder="HR"
                />
                <ControlledInputField name="fromPhone" control={form.control} label={ui('phoneOptional')} />
                <ControlledInputField name="fromEmail" control={form.control} label={ui('emailOptional')} />
              </div>
              <Button className="w-fit rounded-full" disabled={shipping.isSaving} onClick={() => void submit()}>
                {ui('saveShippoSettings')}
              </Button>
            </>
          )}
        </SettingsSectionContent>
      </CardContent>
    </Card>
  );
}

function DeliveryPrivacySection({ returnPath }: { returnPath: string | null }) {
  const ui = useTranslations('MarketplaceShippingSettings');
  const deliveryKey = useMyDeliveryKey();
  const keyPublished = deliveryKey.status?.publication === 'matches';
  return (
    <>
      {returnPath && (
        <div
          data-testid="listing-composer-return"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-brand/40 bg-brand/5 p-4"
        >
          <Typography as="p" className="text-sm">
            {keyPublished
              ? ui('yourDeliveryKeyIsPublishedYourListingDraft')
              : ui('createYourDeliveryKeyHereThenGoBack')}
          </Typography>
          <Button asChild variant={keyPublished ? 'default' : 'secondary'} className="w-fit rounded-full">
            <Link href={returnPath} overrideDefaults onClick={() => consumeListingComposerReturnTo()}>
              {keyPublished ? (
                <>
                  {ui('continueListing')}
                  <ArrowRight className="size-4" />
                </>
              ) : (
                <>
                  <ArrowLeft className="size-4" />
                  {ui('backToListing')}
                </>
              )}
            </Link>
          </Button>
        </div>
      )}
      {deliveryKey.enabled && !deliveryKey.isLoading && (
        <DeliveryPrivacyCard
          status={deliveryKey.status}
          isWorking={deliveryKey.isWorking}
          loadFailed={deliveryKey.loadFailed}
          onCreate={deliveryKey.create}
          onPublish={deliveryKey.publish}
        />
      )}
    </>
  );
}

const presetFormSchema = z
  .object({
    shippingLabel: z
      .string()
      .trim()
      .min(1, 'Give the shipping option a label.')
      .max(100, 'Keep the label under 100 characters.'),
    currency: z.enum(LISTING_CURRENCY_CODES),
    shippingPrice: z.string().trim(),
    shippingMinDays: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Enter whole days.')
      .refine((value) => Number(value) <= 365, 'Estimates are capped at 365 days.'),
    shippingMaxDays: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Enter whole days.')
      .refine((value) => Number(value) <= 365, 'Estimates are capped at 365 days.'),
  })
  .superRefine((data, context) => {
    const price = amountInputSchemaForAsset(assetForListingCurrency(data.currency)).safeParse(data.shippingPrice);
    if (!price.success) {
      context.addIssue({
        code: 'custom',
        path: ['shippingPrice'],
        message: price.error.issues[0]?.message ?? 'Enter a valid amount.',
      });
    }
    if (/^\d+$/.test(data.shippingMinDays) && /^\d+$/.test(data.shippingMaxDays)) {
      if (Number(data.shippingMaxDays) < Number(data.shippingMinDays)) {
        context.addIssue({
          code: 'custom',
          path: ['shippingMaxDays'],
          message: 'The maximum estimate cannot precede the minimum.',
        });
      }
    }
  });

type PresetFormData = z.infer<typeof presetFormSchema>;

const presetFormDefaults: PresetFormData = {
  shippingLabel: '',
  currency: 'USD',
  shippingPrice: '',
  shippingMinDays: '3',
  shippingMaxDays: '7',
};

export function MarketplaceShippingSettings() {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceShippingSettings');
  const searchParams = useSearchParams();
  const returnPath =
    readMarketplaceListingComposerReturnTo(searchParams.get('returnTo')) ??
    readMarketplaceListingComposerReturnTo(peekListingComposerReturnTo());
  useEffect(() => {
    if (returnPath) rememberListingComposerReturnTo(returnPath);
  }, [returnPath]);
  const { presets, isLoading, saveFromFields, remove } = useMarketplaceShippingPresets();
  // A new preset starts in the currency of the seller's latest one, else the one their browser suggests.
  const browserCurrency = useDisplayCurrency();
  const latestCurrency = presets[0]?.currency;
  const newPresetDefaults: PresetFormData = {
    ...presetFormDefaults,
    currency: isListingCurrencyCode(latestCurrency) ? latestCurrency : browserCurrency,
  };
  // null: list only; 'new': creating; otherwise the composite id being edited.
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<PresetFormData>({
    resolver: useLocalizedFormResolver(presetFormSchema),
    defaultValues: presetFormDefaults,
    mode: 'onChange',
  });

  const beginCreate = () => {
    form.reset(newPresetDefaults);
    setEditingId('new');
  };

  const beginEdit = (preset: CommerceShippingPresetModelSchema) => {
    form.reset({
      shippingLabel: preset.label,
      currency: isListingCurrencyCode(preset.currency) ? preset.currency : presetFormDefaults.currency,
      shippingPrice: amountInputFromMoney(shippingPresetMoney(preset)),
      shippingMinDays: String(preset.estimated_min_days),
      shippingMaxDays: String(preset.estimated_max_days),
    });
    setEditingId(preset.id);
  };

  const presetCurrency = useWatch({ control: form.control, name: 'currency' });

  const presetCardRef = useRef<HTMLDivElement>(null);
  const addPresetButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const previousEditingId = useRef<string | null>(null);

  // Opening the form moves focus into it; closing it hands focus back to whichever button opened it.
  useEffect(() => {
    const closedId = previousEditingId.current;
    previousEditingId.current = editingId;
    if (editingId !== null) {
      presetCardRef.current?.scrollIntoView?.({ block: 'nearest' });
      presetCardRef.current?.querySelector<HTMLInputElement>('input[name="shippingLabel"]')?.focus();
    } else if (closedId !== null) {
      (editButtonRefs.current.get(closedId) ?? addPresetButtonRef.current)?.focus();
    }
  }, [editingId]);

  const submit = form.handleSubmit(async (data) => {
    const editing = presets.find(({ id }) => id === editingId);
    if (await saveFromFields(editing ? bareShippingPresetId(editing) : null, data, data.currency)) {
      // The preset just saved is now the latest, so the next new one starts in its currency.
      form.reset({ ...presetFormDefaults, currency: data.currency });
      setEditingId(null);
    }
  });

  const presetFormCard = editingId !== null && (
    <Card
      ref={presetCardRef}
      role="region"
      aria-labelledby="preset-form-heading"
      className="scroll-mt-24 rounded-md p-0 shadow-lg"
    >
      <CardContent className="grid gap-6 p-6">
        <Typography as="h2" id="preset-form-heading" className="text-xl font-semibold">
          {editingId === 'new' ? ui('newPreset') : ui('editPreset')}
        </Typography>
        <SettingsSectionContent>
          <ControlledInputField
            name="shippingLabel"
            control={form.control}
            label={ui('shippingLabel')}
            placeholder={ui('standardShipping')}
          />
          <div className="grid gap-4 sm:grid-cols-4">
            <Container className="gap-2">
              <Label htmlFor="preset-currency" className={FORM_LABEL_CLASSES}>
                {ui('currency')}
              </Label>
              <Controller
                name="currency"
                control={form.control}
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger theme="secondary" id="preset-currency" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LISTING_CURRENCY_CODES.map((code) => (
                        <SelectItem key={code} value={code}>
                          {listingCurrencyPickerLabel(code, displayLocale)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Container>
            <ControlledInputField
              decimal
              name="shippingPrice"
              control={form.control}
              label={ui('flatPriceValue1', {
                value1: String(amountInputUnitLabel(assetForListingCurrency(presetCurrency))),
              })}
              placeholder={amountInputExample(assetForListingCurrency(presetCurrency), AMOUNT_EXAMPLES.shipping)}
            />
            <ControlledInputField name="shippingMinDays" control={form.control} label={ui('minDays')} placeholder="3" />
            <ControlledInputField name="shippingMaxDays" control={form.control} label={ui('maxDays')} placeholder="7" />
          </div>
          <div className="flex gap-2">
            <Button className="rounded-full" onClick={() => void submit()}>
              {ui('savePreset')}
            </Button>
            <Button variant="secondary" className="rounded-full" onClick={() => setEditingId(null)}>
              {ui('cancel')}
            </Button>
          </div>
        </SettingsSectionContent>
      </CardContent>
    </Card>
  );

  return (
    <MarketplaceContentLayout className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <BackToMyShop />
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
              {ui('shipping')}
            </Heading>
            <Typography as="p" className="mt-2 max-w-xl text-muted-foreground">
              {ui('manageShippingLabelsAndPresetsForYourListings')}
            </Typography>
          </div>
          {editingId === null && (
            <Button ref={addPresetButtonRef} className="rounded-full" onClick={beginCreate}>
              <Plus className="size-4" />
              {ui('addPreset')}
            </Button>
          )}
        </div>

        {editingId === 'new' && presetFormCard}

        <DeliveryPrivacySection returnPath={returnPath} />

        <ShippoIntegrationCard />

        <MarketplaceShippingProfilesCard />

        {editingId !== 'new' && presetFormCard}

        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : presets.length ? (
          <div className="grid gap-3">
            {presets.map((preset) => (
              <Card key={preset.id} className="rounded-md p-0">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 p-6">
                  <div className="min-w-0">
                    <Typography as="h2" className="font-semibold">
                      {preset.label}
                    </Typography>
                    <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                      {formatCommerceMoney(shippingPresetMoney(preset), displayLocale)}{' '}
                      <MarketplaceIndicativePrice money={shippingPresetMoney(preset)} className="font-normal" />{' '}
                      {ui('flat')} {preset.estimated_min_days}–{preset.estimated_max_days} {ui('days')}
                    </Typography>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="rounded-full"
                      aria-label={ui('editLabel', { label: String(preset.label) })}
                      ref={(button) => {
                        if (button) editButtonRefs.current.set(preset.id, button);
                        else editButtonRefs.current.delete(preset.id);
                      }}
                      onClick={() => beginEdit(preset)}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="rounded-full"
                      aria-label={ui('deleteLabel', { label: String(preset.label) })}
                      onClick={() => void remove(preset)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : editingId === null ? (
          <div className="flex min-h-48 flex-col items-center justify-center rounded-md text-center">
            <Package className="mb-3 size-10 text-muted-foreground" />
            <Heading level={2} size="md">
              {ui('noShippingPresets')}
            </Heading>
            <Typography as="p" className="mt-2 max-w-md text-sm text-muted-foreground">
              {ui('createOneHereOrUseSaveAsPreset')}
            </Typography>
          </div>
        ) : null}
      </Container>
    </MarketplaceContentLayout>
  );
}
