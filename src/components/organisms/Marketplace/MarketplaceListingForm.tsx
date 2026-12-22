'use client';

import { type DragEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Film,
  ImagePlus,
  Images,
  Package,
  Plus,
  Tag,
  Trash2,
  Truck,
} from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Controller, useFieldArray, type UseFormReturn, useWatch } from 'react-hook-form';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Container } from '@/atoms/Container/Container';
import { FilterItem, FilterItemIcon, FilterItemLabel } from '@/atoms/Filter/Filter';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { getAuctionDurationsMinutes } from '@/config/commerce';
import { LISTING_CURRENCY_CODES, type ListingCurrencyCode, listingCurrencyPickerLabel } from '@/config/currencies';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { isStoreMode } from '@/config/store-mode';
import { commerceAttributeFieldsFor, resolveCommerceCategory } from '@/config/taxonomy/taxonomy';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  CREATE_MARKETPLACE_LISTING_FIELDS,
  CREATE_MARKETPLACE_LISTING_SCHEMA_KEYS,
  type CreateMarketplaceListingData,
  createMarketplaceListingPublishChecklist,
  createMarketplaceListingValuesFromWatch,
  fulfillmentFlags,
  fulfillmentFromFlags,
  isCreateMarketplaceListingPublishReady,
  listingAttributeFormField,
  type ListingFulfillment,
  type ListingFulfillmentFlags,
  PUBLISH_PACKAGE_FIELDS,
  PUBLISH_REQUIRED_FIELDS,
} from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import {
  useDigitalDeliveryCapability,
  useSellerAcceptsPaypal,
} from '@/hooks/useDigitalDeliveryCapability/useDigitalDeliveryCapability';
import { useDisplayCurrency } from '@/hooks/useDisplayCurrency/useDisplayCurrency';
import { useIndicativeBtcRate } from '@/hooks/useIndicativeBtcRate/useIndicativeBtcRate';
import type {
  ListingMediaItem,
  UseListingMediaManagerResult,
} from '@/hooks/useListingMediaManager/useListingMediaManager';
import {
  isListingMediaPublishReady,
  LISTING_PHOTO_MIME_TYPES,
} from '@/hooks/useListingMediaManager/useListingMediaManager';
import type { ListingStoreSync } from '@/hooks/useListingStoreSync/useListingStoreSync';
import { useMarketplaceShippingPresets } from '@/hooks/useMarketplaceShippingPresets/useMarketplaceShippingPresets';
import {
  presetToShippingFields,
  shippingPresetMoney,
} from '@/hooks/useMarketplaceShippingPresets/useMarketplaceShippingPresets.types';
import { auctionDurationLabel, auctionDurationOptionLabel } from '@/libs/commerce/auction-duration';
import type { ConnectorSyncGroup } from '@/libs/commerce/connectors';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { isListingDraftSectionId, type ListingDraftSectionId } from '@/libs/commerce/listing-drafts';
import { LISTING_PUBLISH_BLOCK_COPY, type ListingPublishBlockReason } from '@/libs/commerce/listing-publish-guards';
import {
  AMOUNT_EXAMPLES,
  amountInputExample,
  amountInputSchemaForAsset,
  amountInputUnitLabel,
  assetForListingCurrency,
  tryAmountInputToMoney,
} from '@/libs/commerce/pricing';
import { shippingZonesFromForm } from '@/libs/commerce/shipping-zones-form';
import {
  dimensionInputFromMillimeters,
  dimensionUnitLabel,
  gramsFromWeightInput,
  millimetersFromDimensionInput,
  weightInputFromGrams,
  weightUnitLabel,
} from '@/libs/commerce/units';
import { UNLIMITED_STOCK_LABEL } from '@/libs/commerce/unlimited-stock';
import { cn } from '@/libs/utils/utils';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { ListingPublishGuardNotice } from '@/molecules/Marketplace/ListingPublishGuardNotice';
import { MarketplaceListingStoreFollow } from '@/molecules/Marketplace/MarketplaceListingStoreFollow';
import { RequiredToPublishSummary } from '@/molecules/Marketplace/RequiredToPublishSummary';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceCategoryPicker } from '@/organisms/Marketplace/MarketplaceCategoryPicker';
import { MarketplaceDigitalDeliveryEditor } from '@/organisms/Marketplace/MarketplaceDigitalDeliveryEditor';
import { MarketplaceListingAttributeFields } from '@/organisms/Marketplace/MarketplaceListingAttributeFields';
import { MarketplaceListingShippingMode } from '@/organisms/Marketplace/MarketplaceListingShippingMode';
import {
  MarketplacePickupDetailsEditor,
  type MarketplacePickupDetailsEditorHandle,
} from '@/organisms/Marketplace/MarketplacePickupDetailsEditor';
import { indicativeHintLabel } from '@/pipes/money/money.convert';
import { fxRateSnapshotFromBtcRate } from '@/pipes/money/money.rates';
import type { Money } from '@/pipes/money/money.types';
import { useMarketplaceDisplayStore } from '@/stores/marketplace-display/marketplace-display.store';

const LISTING_FORM_SECTIONS = [
  { id: 'listing-section-photos', label: 'photos', icon: Images },
  { id: 'listing-section-item', label: 'item', icon: Package },
  { id: 'listing-section-price', label: 'priceFormat', icon: Tag },
  { id: 'listing-section-shipping', label: 'deliveryReturns', icon: Truck },
  { id: 'listing-section-review', label: 'reviewPublish', icon: ClipboardCheck },
] as const;

type ListingFormSectionId = (typeof LISTING_FORM_SECTIONS)[number]['id'];

export interface MarketplaceListingFormProps {
  form: UseFormReturn<CreateMarketplaceListingData>;
  media: UseListingMediaManagerResult;
  onSubmit: (options?: { silent?: boolean }) => Promise<boolean | void>;
  /**
   * Called after the listing (and any dirty pickup details) persist. Edit
   * mode uses this for navigation so a pickup save can keep the seller on
   * the form when the meeting point fails.
   */
  onPublished?: () => void;
  isPublishing: boolean;
  /**
   * The listing id the pickup-details editor addresses — edit mode only (the
   * service accepts `pickup_details.set` for a registered listing, so create
   * mode shows the publish-first note instead). When omitted, the
   * pickup-details editor is not rendered.
   */
  listingId?: string;
  /** Edit mode locks the sale format (and auction terms) and relabels submit. */
  mode?: 'create' | 'edit';
  /** True for auctions being edited: price and format were fixed at publish. */
  saleTermsLocked?: boolean;
  /**
   * Edit mode, for a listing linked to a connected store: which parts follow the store. A part that follows is
   * read-only here, and a switch turns it into this listing's own.
   */
  storeSync?: MarketplaceListingStoreSync | null;
  /** Restored wizard section from a listing draft (create mode). */
  initialActiveSectionId?: ListingDraftSectionId;
  onActiveSectionChange?: (sectionId: ListingDraftSectionId) => void;
  /**
   * Durable-mode publish handler guard (payment method, session, etc.). When
   * set, Review is not complete and Publish stays disabled with the reason
   * rendered next to the button.
   */
  publishBlocked?: ListingPublishBlockReason | null;
  /** False while the durable publish guards are still being evaluated. */
  publishGuardReady?: boolean;
  onSessionConnected?: () => void | Promise<void>;
  /** Composer path to resume after configuring a payment method or delivery key. */
  returnTo?: string;
  /** Keeps the draft for the seller's return when a publish guard sends them to settings. */
  onLeaveForSettings?: () => void;
  sidebarFooter?: ReactNode;
}

export type MarketplaceListingStoreSync = {
  /** The connected stores the listing is linked to. */
  syncs: readonly ListingStoreSync[];
  /** `<connection id>:<group>` of the setting being saved. */
  saving: string | null;
  onToggle: (connectionId: string, group: ConnectorSyncGroup) => void;
};

export function MarketplaceListingForm({
  form,
  media,
  onSubmit,
  onPublished,
  isPublishing,
  listingId,
  mode = 'create',
  saleTermsLocked = false,
  storeSync = null,
  initialActiveSectionId,
  onActiveSectionChange,
  publishBlocked = null,
  publishGuardReady = true,
  returnTo,
  onLeaveForSettings,
  onSessionConnected,
  sidebarFooter,
}: MarketplaceListingFormProps) {
  const productText = useTranslations('ProductCopy');
  const locale = useLocale();
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('MarketplaceListingForm');
  const {
    items: mediaItems,
    maxPhotos,
    error: pickerError,
    inputRef,
    onInputChange,
    addFiles,
    choose,
    removeItem,
    moveItem,
    setAltText,
  } = media;
  const followsContent = storeSync?.syncs.some((sync) => sync.groups.content.follows) === true;
  const followsPrice = storeSync?.syncs.some((sync) => sync.groups.price.follows) === true;
  const followsVariants = storeSync?.syncs.some((sync) => sync.groups.variants.follows) === true;
  const photoDrop = usePhotoFileDrop(addFiles, !isPublishing && !followsContent);
  const fulfillment = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT });
  const saleFormat = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.SALE_FORMAT });
  const auctionDurations = getAuctionDurationsMinutes();
  const currency = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.CURRENCY });
  const { presets, saveFromFields } = useMarketplaceShippingPresets();
  const [saveDeliveryPreset, setSaveDeliveryPreset] = useState(false);
  const shippingMode = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MODE });
  const freeShipping = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.FREE_SHIPPING });
  const watchedListingFields = useWatch({
    control: form.control,
    name: CREATE_MARKETPLACE_LISTING_SCHEMA_KEYS,
  });
  const measurementSystem = useWatch({
    control: form.control,
    name: CREATE_MARKETPLACE_LISTING_FIELDS.MEASUREMENT_SYSTEM,
  });
  const variants = useFieldArray({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.VARIANTS });
  // The inline unit toggle writes the device-wide preference AND the form:
  // the hook only adopts the preference while the package fields are empty
  // (so labels always match typed numbers), so an explicit toggle must also
  // convert any values already entered — via the exact mm/g round-trip the
  // publish path uses, so nothing drifts.
  const setMeasurementSystem = useMarketplaceDisplayStore((state) => state.setMeasurementSystem);
  // Free shipping toggle: check/uncheck keeps the typed price in the form
  // state (toggling back restores it) but clears its validation error while
  // it is unused — the record emits a `pricing: 'free'` option either way.
  const setFreeShipping = (next: boolean) => {
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FREE_SHIPPING, next);
    if (next) {
      form.clearErrors(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_PRICE);
    } else {
      void form.trigger(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_PRICE);
    }
  };
  const switchMeasurementSystem = (next: 'metric' | 'imperial') => {
    const current = form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.MEASUREMENT_SYSTEM) as 'metric' | 'imperial';
    if (next === current) return;
    setMeasurementSystem(next);
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.MEASUREMENT_SYSTEM, next);
    const dimensionFields = [
      CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_LENGTH,
      CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WIDTH,
      CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_HEIGHT,
    ] as const;
    for (const name of dimensionFields) {
      const raw = String(form.getValues(name) ?? '').trim();
      const parsed = Number(raw);
      if (raw === '' || !Number.isFinite(parsed)) continue;
      form.setValue(name, dimensionInputFromMillimeters(millimetersFromDimensionInput(parsed, current), next));
    }
    const rawWeight = String(form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WEIGHT) ?? '').trim();
    const parsedWeight = Number(rawWeight);
    if (rawWeight !== '' && Number.isFinite(parsedWeight)) {
      form.setValue(
        CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WEIGHT,
        weightInputFromGrams(gramsFromWeightInput(parsedWeight, current), next),
      );
    }
  };
  const isEdit = mode === 'edit';
  const storeFollow = (group: ConnectorSyncGroup) =>
    storeSync?.syncs.map((sync) => (
      <MarketplaceListingStoreFollow
        key={sync.connectionId}
        group={group}
        domain={sync.domain}
        state={sync.groups[group]}
        editInStoreUrl={sync.editInStoreUrl}
        saving={storeSync.saving !== null || isPublishing}
        onToggle={() => storeSync.onToggle(sync.connectionId, group)}
      />
    ));
  const auctionDuration = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.AUCTION_DURATION });
  // The select shows the length that will publish: an empty or no-longer-offered
  // value (a fresh form, an older draft) moves to the deploy's first offered length.
  useEffect(() => {
    if (isEdit || saleFormat !== 'auction') return;
    if (auctionDurations.includes(Number(auctionDuration))) return;
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.AUCTION_DURATION, String(auctionDurations[0]));
  }, [auctionDuration, auctionDurations, form, isEdit, saleFormat]);
  // The deployment's `pickup_available` capability (§A7), the same source the
  // pickup-details editor and the checkout read: off without the sealing key
  // and on every sandbox deployment. When off (or unreadable), the form
  // offers shipping only.
  const [pickupAvailable, setPickupAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    CommerceController.fetchPickupAvailable()
      .then((available) => {
        if (active) setPickupAvailable(available);
      })
      .catch(() => {
        if (active) setPickupAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);
  // Auctions are shipping-only (local pickup design §A2 — an auction order
  // has no checkout step to express a pickup choice), so switching the format
  // to auction coerces fulfillment back to shipping; the schema backstops it.
  useEffect(() => {
    if (saleFormat === 'auction' && form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT) !== 'shipping') {
      form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, 'shipping', { shouldValidate: true });
    }
    // The shipping selector shows flat and locks for an auction, so the stored mode must follow it.
    if (saleFormat === 'auction' && form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MODE) !== 'flat') {
      form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MODE, 'flat', { shouldValidate: true });
    }
  }, [saleFormat, form]);
  // A deployment without pickup cannot publish it either — drop a pickup
  // choice the same way the auction path does, so a stale form value never
  // slips past the disabled option. The other choices are kept.
  useEffect(() => {
    if (pickupAvailable !== false) return;
    const current = fulfillmentFlags(form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT));
    if (!current.pickup) return;
    const next = fulfillmentFromFlags({ ...current, pickup: false }) ?? 'shipping';
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, next, { shouldValidate: true });
  }, [pickupAvailable, form]);
  // The deployment's digital delivery capability (digital delivery design §6
  // B5). A new listing drops a digital choice the deployment cannot deliver.
  // An edit keeps what the published record says: coercing there would
  // silently rewrite a live listing, so the option is disabled with a note.
  const digitalCapability = useDigitalDeliveryCapability();
  const digitalAvailable = digitalCapability?.available ?? null;
  const acceptsPaypal = useSellerAcceptsPaypal();
  useEffect(() => {
    if (digitalAvailable !== false || mode === 'edit') return;
    const current = fulfillmentFlags(form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT));
    if (!current.digital) return;
    const next = fulfillmentFromFlags({ ...current, digital: false }) ?? 'shipping';
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, next, { shouldValidate: true });
  }, [digitalAvailable, mode, form]);
  // Unlimited is only offered on a digital-only listing. Leaving that choice
  // clears the flag and the quantity, so a physical or mixed listing cannot
  // publish the cap (or any number typed before Unlimited was checked) as
  // physical stock: the seller enters a count before it can publish.
  useEffect(() => {
    if (fulfillment === 'digital') return;
    const current = form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.VARIANTS);
    current.forEach((variant, index) => {
      if (!variant.unlimited) return;
      form.setValue(`variants.${index}.unlimited`, false, { shouldValidate: true });
      form.setValue(`variants.${index}.quantity`, '', { shouldValidate: true });
    });
  }, [fulfillment, form]);
  const delivery = fulfillmentFlags(fulfillment);
  const priceUnit = amountInputUnitLabel(assetForListingCurrency(currency));
  const pricePlaceholder = amountInputExample(assetForListingCurrency(currency), AMOUNT_EXAMPLES.price);
  const isImperial = measurementSystem === 'imperial';
  const formValues = createMarketplaceListingValuesFromWatch(watchedListingFields, () => {
    void form.formState.isValidating;
    return form.getValues();
  });
  const mediaError =
    pickerError === 'invalid-type'
      ? labels('chooseJPEGPNGOrWebPImages')
      : pickerError === 'too-large'
        ? labels('anImageIsTooLarge')
        : pickerError === 'decode-failed'
          ? labels('aPhotoCouldNotBeProcessed')
          : pickerError === 'limit-reached'
            ? labels('photoLimit', { max: maxPhotos })
            : null;
  const soloShop = isStoreMode();
  const photosReady = isListingMediaPublishReady(mediaItems);
  const publishMinimumMet = isCreateMarketplaceListingPublishReady(formValues, mediaItems.length) && photosReady;
  const publishGuardsClear = publishGuardReady && publishBlocked == null;
  const canPublish = publishMinimumMet && publishGuardsClear;
  const sectionStatuses = getListingSectionStatuses(
    formValues,
    mediaItems.length,
    photosReady,
    publishGuardsClear,
    soloShop,
  );
  const remainingRequired = [
    ...createMarketplaceListingPublishChecklist(formValues, mediaItems.length),
    ...(publishBlocked ? [LISTING_PUBLISH_BLOCK_COPY[publishBlocked].checklist] : []),
  ];
  const optionalLaterItems = getOptionalLaterItems(formValues, soloShop);
  const [activeSectionId, setActiveSectionId] = useState<ListingFormSectionId>(
    initialActiveSectionId && isListingDraftSectionId(initialActiveSectionId)
      ? initialActiveSectionId
      : LISTING_FORM_SECTIONS[0].id,
  );
  useEffect(() => {
    if (initialActiveSectionId && isListingDraftSectionId(initialActiveSectionId)) {
      setActiveSectionId(initialActiveSectionId);
    }
  }, [initialActiveSectionId]);
  const activeSectionIndex = LISTING_FORM_SECTIONS.findIndex((section) => section.id === activeSectionId);
  const navigateToSection = (sectionId: ListingFormSectionId) => {
    setActiveSectionId(sectionId);
    onActiveSectionChange?.(sectionId);
    const section = document.getElementById(sectionId);
    if (section && typeof section.scrollIntoView === 'function') {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    section?.focus({ preventScroll: true });
  };
  const pickupEditorRef = useRef<MarketplacePickupDetailsEditorHandle>(null);
  const publishedFulfillmentRef = useRef(form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT));
  // The saved record's delivery options, so the digital delivery panel knows
  // whether the service already sells this listing digitally.
  const [publishedFulfillment, setPublishedFulfillment] = useState(publishedFulfillmentRef.current);
  const persistListing = async (options?: { silent?: boolean }): Promise<boolean> => {
    const result = await onSubmit(options);
    return result !== false;
  };
  const revertListing = async (): Promise<boolean> => {
    const intended = form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT);
    const previous = publishedFulfillmentRef.current;
    if (intended === previous) return true;
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, previous, { shouldValidate: true });
    try {
      const result = await onSubmit({ silent: true });
      return result !== false;
    } finally {
      form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, intended, { shouldValidate: true });
    }
  };
  const revertUnpublishedPickup = async (): Promise<void> => {
    let reverted = false;
    try {
      reverted = await revertListing();
    } catch {
      reverted = false;
    }
    toast({
      variant: 'error',
      description: reverted
        ? productText('theMeetingPointCouldNotBeSavedSoThe')
        : productText('theMeetingPointCouldNotBeSavedRefreshThe'),
    });
  };
  const submitListing = async () => {
    const editor = pickupEditorRef.current;
    const offersPickup = delivery.pickup;
    if (isEdit && listingId && offersPickup && pickupAvailable === true && editor) {
      if (editor.capability === 'loading' || editor.readState === 'loading') {
        toast({
          variant: 'error',
          description: ui('waitForPickupDetailsToFinishLoadingBefore'),
        });
        return;
      }
      if (editor.capability === 'available' && editor.readState === 'failed') {
        toast({
          variant: 'error',
          description: ui('theSavedPickupDetailsCouldNotBeRead'),
        });
        return;
      }
      if (editor.capability === 'available' && editor.readState === 'ready') {
        if (!editor.hasSavedDetails && !editor.isDirty) {
          toast({
            variant: 'error',
            description: ui('addAMeetingPointBeforeSavingAPickup'),
          });
          return;
        }
        if (editor.isDirty) {
          const valid = await editor.validate();
          if (!valid) {
            toast({ variant: 'error', description: ui('fixThePickupDetailsBeforeSavingTheListing') });
            return;
          }
        }
      }
    }
    const willSavePickup =
      isEdit &&
      listingId &&
      offersPickup &&
      editor?.capability === 'available' &&
      editor.readState === 'ready' &&
      editor.isDirty;
    const values = form.getValues();
    const presetFields =
      saveDeliveryPreset && delivery.ship && values.shippingMode === 'flat' && !values.freeShipping
        ? {
            shippingLabel: values.shippingLabel,
            shippingPrice: values.shippingPrice,
            shippingMinDays: values.shippingMinDays,
            shippingMaxDays: values.shippingMaxDays,
          }
        : null;
    const saved = await persistListing({ silent: Boolean(willSavePickup) });
    if (!saved) return;
    if (willSavePickup) {
      const pickupSaved = await editor.save();
      if (!pickupSaved) {
        await revertUnpublishedPickup();
        return;
      }
    }
    if (presetFields && (await saveFromFields(null, presetFields, values.currency))) setSaveDeliveryPreset(false);
    publishedFulfillmentRef.current = form.getValues(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT);
    setPublishedFulfillment(publishedFulfillmentRef.current);
    onPublished?.();
  };

  return (
    <form
      className="grid gap-6 lg:grid-cols-[var(--filter-bar-width)_minmax(0,1fr)]"
      onSubmit={(event) => {
        event.preventDefault();
        void submitListing();
      }}
    >
      <SectionProgressRail
        activeSectionId={activeSectionId}
        sectionStatuses={sectionStatuses}
        onNavigate={navigateToSection}
        footer={sidebarFooter}
      />
      <div className="flex flex-col gap-6">
        <MobileSectionStepper
          activeSectionIndex={activeSectionIndex}
          sectionStatuses={sectionStatuses}
          onNavigate={navigateToSection}
        />

        <ListingFormSection
          id="listing-section-photos"
          title={ui('photos')}
          description={ui('upToMaxphotosPhotosTheFirstPhotoIs', { maxPhotos: String(media.maxPhotos) })}
          complete={sectionStatuses['listing-section-photos']}
          dropZone={photoDrop}
        >
          {storeFollow('content')}
          {mediaItems.length > 0 && (
            <ul className="flex flex-col gap-3" aria-label={ui('listingPhotosInDisplayOrder')}>
              {mediaItems.map((item, index) => (
                <ListingPhotoRow
                  key={item.key}
                  item={item}
                  index={index}
                  count={mediaItems.length}
                  isPublishing={isPublishing || followsContent}
                  onMove={moveItem}
                  onRemove={removeItem}
                  onAltTextChange={setAltText}
                />
              ))}
            </ul>
          )}

          <Button
            type="button"
            variant="secondary"
            className="w-fit rounded-full"
            disabled={isPublishing || followsContent || mediaItems.length >= maxPhotos}
            onClick={choose}
          >
            <ImagePlus className="size-4" />
            {ui('addPhotos')}
            {mediaItems.length}/{maxPhotos})
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={LISTING_PHOTO_MIME_TYPES.join(',')}
            multiple
            hidden
            onChange={onInputChange}
          />
          {mediaError && (
            <Typography as="p" role="alert" className="text-sm text-destructive">
              {mediaError}
            </Typography>
          )}
        </ListingFormSection>

        <ListingFormSection
          id="listing-section-item"
          title={ui('item')}
          description={ui('describeWhatTheBuyerReceivesAndClassifyIt')}
          complete={sectionStatuses['listing-section-item']}
        >
          <ControlledInputField
            name={CREATE_MARKETPLACE_LISTING_FIELDS.TITLE}
            markRequired={PUBLISH_REQUIRED_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.TITLE)}
            control={form.control}
            label={ui('title')}
            placeholder={ui('whatAreYouSelling')}
            disabled={isPublishing || followsContent}
          />
          <ControlledTextareaField
            name={CREATE_MARKETPLACE_LISTING_FIELDS.DESCRIPTION}
            markRequired={PUBLISH_REQUIRED_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.DESCRIPTION)}
            control={form.control}
            label={ui('description')}
            placeholder={ui('conditionProvenanceMeasurementsAndAnythingABuyerShould')}
            rows={6}
            // Grows with the text instead of scrolling a 100px box, capped so a long description cannot push
            // the rest of the form off screen; taller from the sm breakpoint, where there is room.
            textareaClassName="h-auto min-h-36 max-h-64 sm:max-h-96"
            autoGrow
            disabled={isPublishing || followsContent}
          />
          <Controller
            name={CREATE_MARKETPLACE_LISTING_FIELDS.CATEGORY}
            control={form.control}
            render={({ field, fieldState }) => (
              <MarketplaceCategoryPicker
                value={field.value}
                onChange={field.onChange}
                disabled={isPublishing}
                error={fieldState.error?.message}
                markRequired={!soloShop && PUBLISH_REQUIRED_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.CATEGORY)}
              />
            )}
          />
          <MarketplaceListingAttributeFields form={form} isPublishing={isPublishing} />
          <div className="grid gap-5 sm:grid-cols-2">
            <FormSelect
              form={form}
              name={CREATE_MARKETPLACE_LISTING_FIELDS.CONDITION}
              label={ui('condition')}
              disabled={isPublishing}
              options={[
                { value: 'new', label: ui('new') },
                { value: 'like_new', label: ui('likeNew') },
                { value: 'excellent', label: ui('excellent') },
                { value: 'good', label: ui('good') },
                { value: 'fair', label: ui('fair') },
                { value: 'for_parts', label: ui('forParts') },
              ]}
            />
            <ControlledInputField
              name={CREATE_MARKETPLACE_LISTING_FIELDS.COUNTRY_CODE}
              markRequired={PUBLISH_REQUIRED_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.COUNTRY_CODE)}
              control={form.control}
              label={ui('country')}
              placeholder={ui('twoLetterCode')}
              disabled={isPublishing}
            />
            <ControlledInputField
              name={CREATE_MARKETPLACE_LISTING_FIELDS.REGION}
              control={form.control}
              label={ui('regionOptional')}
              placeholder="NY"
              disabled={isPublishing}
            />
          </div>
        </ListingFormSection>

        <ListingFormSection
          id="listing-section-price"
          title={ui('priceFormat')}
          description={ui('chooseTheSaleFormatPriceAndInventoryOptions')}
          complete={sectionStatuses['listing-section-price']}
        >
          {storeFollow('price')}
          {storeFollow('variants')}
          <div className="grid gap-5 sm:grid-cols-3">
            <FormSelect
              form={form}
              name={CREATE_MARKETPLACE_LISTING_FIELDS.SALE_FORMAT}
              label={ui('saleFormat')}
              disabled={isPublishing || isEdit}
              options={[
                { value: 'fixed_price', label: ui('buyNow') },
                {
                  value: 'auction',
                  label:
                    auctionDurations.length === 1
                      ? ui('value1Auction', { value1: String(auctionDurationLabel(auctionDurations[0])) })
                      : ui('auction'),
                },
              ]}
            />
            {saleFormat === 'auction' && !isEdit && auctionDurations.length > 1 && (
              <FormSelect
                form={form}
                name={CREATE_MARKETPLACE_LISTING_FIELDS.AUCTION_DURATION}
                label={ui('auctionLength')}
                disabled={isPublishing}
                options={auctionDurations.map((minutes) => ({
                  value: String(minutes),
                  label: auctionDurationOptionLabel(minutes),
                }))}
              />
            )}
            <FormSelect
              form={form}
              name={CREATE_MARKETPLACE_LISTING_FIELDS.CURRENCY}
              label={ui('pricingCurrency')}
              disabled={isPublishing || saleTermsLocked || followsPrice}
              options={LISTING_CURRENCY_CODES.map((code) => ({
                value: code,
                label: listingCurrencyPickerLabel(code, locale),
              }))}
            />
            <ControlledInputField
              decimal
              name={CREATE_MARKETPLACE_LISTING_FIELDS.PRICE}
              markRequired={PUBLISH_REQUIRED_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.PRICE)}
              control={form.control}
              label={
                saleFormat === 'auction'
                  ? ui('startingPricePriceunit', { priceUnit: String(priceUnit) })
                  : ui('pricePriceunit', { priceUnit: String(priceUnit) })
              }
              placeholder={pricePlaceholder}
              disabled={isPublishing || saleTermsLocked || followsPrice}
            />
            {saleFormat === 'auction' && (
              <ControlledInputField
                decimal
                name={CREATE_MARKETPLACE_LISTING_FIELDS.RESERVE_PRICE}
                control={form.control}
                label={ui('reservePricePriceunit', { priceUnit: String(priceUnit) })}
                placeholder={ui('optional')}
                disabled={isPublishing || saleTermsLocked}
              />
            )}
          </div>
          {currency === 'BTC' && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('bitcoinPricesAreEnteredInWholeBaseUnits')}
            </Typography>
          )}
          {isEdit && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {saleTermsLocked
                ? ui('auctionTermsFormatStartingPriceAndScheduleAre')
                : ui('theSaleFormatCannotChangeAfterPublishing')}
            </Typography>
          )}

          <div className="flex items-center justify-between gap-4">
            <div>
              <Typography as="h3" className="font-semibold">
                {ui('variantsAndInventory')}
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('upToThreeOptionDimensionsWithIndependentSku')}
              </Typography>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="shrink-0 rounded-full"
              disabled={
                isPublishing ||
                followsVariants ||
                followsPrice ||
                saleFormat === 'auction' ||
                variants.fields.length >= 100
              }
              onClick={() =>
                variants.append({
                  sku: '',
                  size: '',
                  color: '',
                  style: '',
                  quantity: '1',
                  unlimited: false,
                  priceOverride: '',
                })
              }
            >
              <Plus className="size-4" />
              {ui('addVariant')}
            </Button>
          </div>

          <div className="flex flex-col gap-4">
            {variants.fields.map((variant, index) => (
              <div key={variant.id} className="relative grid gap-4 rounded-md bg-card/60 p-6 sm:grid-cols-3">
                <ControlledInputField
                  name={`variants.${index}.sku`}
                  control={form.control}
                  label={ui('sellerSku')}
                  placeholder={ui('boots42')}
                  disabled={isPublishing || followsVariants}
                />
                <ControlledInputField
                  name={`variants.${index}.size`}
                  control={form.control}
                  label={ui('size')}
                  placeholder="42"
                  disabled={isPublishing || followsVariants}
                />
                <ControlledInputField
                  name={`variants.${index}.color`}
                  control={form.control}
                  label={ui('color')}
                  placeholder={ui('brown')}
                  disabled={isPublishing || followsVariants}
                />
                <ControlledInputField
                  name={`variants.${index}.style`}
                  control={form.control}
                  label={ui('style')}
                  placeholder={ui('classic')}
                  disabled={isPublishing || followsVariants}
                />
                {fulfillment === 'digital' ? (
                  <div className="flex flex-col gap-3">
                    <Checkbox
                      id={`listing-variant-${index}-unlimited`}
                      label={ui('unlimited')}
                      checked={formValues.variants[index]?.unlimited === true}
                      disabled={isPublishing}
                      onCheckedChange={(checked) => {
                        form.setValue(`variants.${index}.unlimited`, checked === true, {
                          shouldValidate: true,
                          shouldDirty: true,
                        });
                      }}
                    />
                    {formValues.variants[index]?.unlimited ? (
                      <Container className="gap-2">
                        <Label htmlFor={`variants.${index}.quantity`} className={FORM_LABEL_CLASSES}>
                          {ui('quantity')}
                        </Label>
                        <Input
                          theme="dashed"
                          id={`variants.${index}.quantity`}
                          value={UNLIMITED_STOCK_LABEL}
                          disabled
                          readOnly
                        />
                      </Container>
                    ) : (
                      <ControlledInputField
                        name={`variants.${index}.quantity`}
                        control={form.control}
                        label={ui('quantity')}
                        placeholder="1"
                        disabled={isPublishing}
                      />
                    )}
                  </div>
                ) : (
                  <ControlledInputField
                    name={`variants.${index}.quantity`}
                    control={form.control}
                    label={ui('quantity')}
                    placeholder="1"
                    disabled={isPublishing}
                  />
                )}
                <ControlledInputField
                  decimal
                  name={`variants.${index}.priceOverride`}
                  control={form.control}
                  label={ui('priceOverridePriceunit', { priceUnit: String(priceUnit) })}
                  placeholder={ui('optional')}
                  disabled={isPublishing || followsPrice}
                />
                {variants.fields.length > 1 && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="absolute top-2 right-2 rounded-full"
                    aria-label={ui('removeVariantValue1', { value1: String(index + 1) })}
                    disabled={isPublishing || followsVariants || followsPrice}
                    onClick={() => variants.remove(index)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </ListingFormSection>

        <ListingFormSection
          id="listing-section-shipping"
          title={ui('deliveryReturns')}
          description={ui('shipTheItemOfferLocalPickupDeliverIt')}
          complete={sectionStatuses['listing-section-shipping']}
        >
          <div className="grid gap-5 sm:grid-cols-2">
            <ListingDeliveryOptions
              value={fulfillment}
              onChange={(next) =>
                form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT, next, { shouldValidate: true })
              }
              disabled={isPublishing}
              auction={saleFormat === 'auction'}
              pickupAvailable={pickupAvailable === true}
              digitalAvailable={digitalAvailable === true}
            />
            <FormSelect
              form={form}
              name={CREATE_MARKETPLACE_LISTING_FIELDS.RETURN_DAYS}
              label={ui('returns')}
              disabled={isPublishing}
              options={[
                { value: '30', label: ui('30Days') },
                { value: '14', label: ui('14Days') },
                { value: 'none', label: ui('finalSale') },
              ]}
            />
          </div>
          {pickupAvailable === null && (
            <Skeleton
              className="h-11 w-full"
              data-testid="pickup-capability-skeleton"
              aria-label={ui('checkingPickupAvailability')}
            />
          )}
          {saleFormat === 'auction' && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {productText('auctionsShipOnlyPickupAndDigitalDeliveryAreAvailable')}
            </Typography>
          )}
          {pickupAvailable === false && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('localPickupIsNotAvailableOnThisDeployment')}
            </Typography>
          )}
          {digitalAvailable === false && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {productText('digitalDeliveryIsnTAvailableOnThisDeployment')}
            </Typography>
          )}
          {/* The note above already says when the deployment cannot deliver. */}
          {delivery.digital && listingId && isEdit && digitalAvailable !== false && (
            <MarketplaceDigitalDeliveryEditor
              listingId={listingId}
              available={digitalAvailable}
              maxBytes={digitalCapability?.maxBytes ?? null}
              published={fulfillmentFlags(publishedFulfillment).digital}
              disabled={isPublishing}
            />
          )}
          {delivery.digital && !isEdit && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('publishFirstThenSetHowBuyersReceiveIt')}
            </Typography>
          )}
          {delivery.digital && acceptsPaypal && (
            <Typography
              as="p"
              role="note"
              data-testid="listing-digital-paypal-warning"
              className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-notice-foreground"
            >
              {productText('paypalCanReversePaymentsAfterDeliveryAndDoesNot')}
            </Typography>
          )}

          {/* The pickup-details editor only exists post-publish: the service
              accepts `pickup_details.set` for a REGISTERED listing that
              publishes pickup, so a create-mode mount could only ever fail
              its owner read. Create mode points at the edit page instead. */}
          {delivery.pickup && listingId && isEdit && (
            <MarketplacePickupDetailsEditor
              ref={pickupEditorRef}
              listingId={listingId}
              disabled={isPublishing}
              persistListing={persistListing}
              revertListing={revertListing}
            />
          )}
          {delivery.pickup && !isEdit && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('publishFirstThenAddYourMeetingPointFrom')}
            </Typography>
          )}

          {delivery.ship && (
            <>
              <MarketplaceListingShippingMode
                form={form}
                isPublishing={isPublishing}
                zonesAllowed={saleFormat !== 'auction'}
              />
              {shippingMode === 'flat' && (
                <>
                  <ListingShippingPresetRow
                    form={form}
                    isPublishing={isPublishing}
                    presets={presets}
                    listingCurrency={currency}
                  />
                  <div className="grid gap-5 sm:grid-cols-2">
                    <ControlledInputField
                      name={CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_LABEL}
                      control={form.control}
                      label={ui('shippingLabel')}
                      placeholder={ui('standardShipping')}
                      disabled={isPublishing}
                    />
                    <div className="grid gap-2">
                      <ControlledInputField
                        decimal
                        name={CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_PRICE}
                        // A flat rate is required unless shipping is free.
                        markRequired={!freeShipping}
                        control={form.control}
                        label={ui('flatShippingPriceunit', { priceUnit: String(priceUnit) })}
                        placeholder={amountInputExample(assetForListingCurrency(currency), AMOUNT_EXAMPLES.shipping)}
                        disabled={isPublishing || freeShipping}
                      />
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="listing-free-shipping"
                          checked={freeShipping}
                          disabled={isPublishing}
                          onCheckedChange={(checked) => setFreeShipping(checked === true)}
                        />
                        <Label htmlFor="listing-free-shipping" className="cursor-pointer text-sm">
                          {ui('freeShipping')}
                        </Label>
                      </div>
                    </div>
                    <ControlledInputField
                      name={CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MIN_DAYS}
                      control={form.control}
                      label={ui('deliveryEstimateMinDays')}
                      placeholder="3"
                      disabled={isPublishing}
                    />
                    <ControlledInputField
                      name={CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MAX_DAYS}
                      control={form.control}
                      label={ui('deliveryEstimateMaxDays')}
                      placeholder="7"
                      disabled={isPublishing}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="listing-save-delivery-preset"
                        checked={saveDeliveryPreset && !freeShipping}
                        disabled={isPublishing || freeShipping}
                        onCheckedChange={(checked) => setSaveDeliveryPreset(checked === true)}
                        aria-describedby="listing-save-delivery-preset-hint"
                      />
                      <Label htmlFor="listing-save-delivery-preset" className="cursor-pointer text-sm">
                        {ui('saveDeliveryDetailsAsPreset')}
                      </Label>
                    </div>
                    <Typography as="p" id="listing-save-delivery-preset-hint" className="text-sm text-muted-foreground">
                      {freeShipping
                        ? ui('presetsHoldAPaidFlatRateFreeShipping')
                        : ui('savesTheShippingLabelFlatRateAndDelivery')}
                    </Typography>
                  </div>
                </>
              )}
              <div className="grid gap-5 sm:grid-cols-2">
                <ControlledInputField
                  decimal
                  name={CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WEIGHT}
                  markRequired={PUBLISH_PACKAGE_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WEIGHT)}
                  control={form.control}
                  label={ui('weightValue1', { value1: String(weightUnitLabel(measurementSystem)) })}
                  placeholder={isImperial ? '42.3' : '1200'}
                  disabled={isPublishing}
                />
              </div>
              <div className="flex items-center gap-2" data-cy="marketplace-package-units-toggle">
                <Typography as="span" className="text-sm text-muted-foreground">
                  {ui('units')}
                </Typography>
                <Button
                  type="button"
                  size="sm"
                  variant={isImperial ? 'default' : 'secondary'}
                  className="rounded-full"
                  aria-pressed={isImperial}
                  disabled={isPublishing}
                  onClick={() => switchMeasurementSystem('imperial')}
                >
                  {ui('inOz')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={isImperial ? 'secondary' : 'default'}
                  className="rounded-full"
                  aria-pressed={!isImperial}
                  disabled={isPublishing}
                  onClick={() => switchMeasurementSystem('metric')}
                >
                  {ui('cmG')}
                </Button>
              </div>
              <div className="grid gap-5 sm:grid-cols-3">
                <ControlledInputField
                  decimal
                  name={CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_LENGTH}
                  markRequired={PUBLISH_PACKAGE_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_LENGTH)}
                  control={form.control}
                  label={ui('lengthValue1', { value1: String(dimensionUnitLabel(measurementSystem)) })}
                  placeholder={isImperial ? '13.8' : '35.0'}
                  disabled={isPublishing}
                />
                <ControlledInputField
                  decimal
                  name={CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WIDTH}
                  markRequired={PUBLISH_PACKAGE_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_WIDTH)}
                  control={form.control}
                  label={ui('widthValue1', { value1: String(dimensionUnitLabel(measurementSystem)) })}
                  placeholder={isImperial ? '9.8' : '25.0'}
                  disabled={isPublishing}
                />
                <ControlledInputField
                  decimal
                  name={CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_HEIGHT}
                  markRequired={PUBLISH_PACKAGE_FIELDS.has(CREATE_MARKETPLACE_LISTING_FIELDS.PACKAGE_HEIGHT)}
                  control={form.control}
                  label={ui('heightValue1', { value1: String(dimensionUnitLabel(measurementSystem)) })}
                  placeholder={isImperial ? '5.9' : '15.0'}
                  disabled={isPublishing}
                />
              </div>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('packageDetailsAreEnteredInValue1YourMeasurement', {
                  value1: isImperial ? ui('imperialUnits') : ui('metricUnits'),
                })}
              </Typography>
            </>
          )}
        </ListingFormSection>

        <ListingFormSection
          id="listing-section-review"
          title={ui('reviewPublish')}
          description={ui('publishIsAvailableAfterTitlePriceCategoryAnd')}
          complete={sectionStatuses['listing-section-review']}
        >
          <ReviewPublishChecklist
            remainingRequired={remainingRequired}
            optionalLaterItems={optionalLaterItems}
            publishMinimumMet={canPublish}
            onSelectRequired={(item) => {
              navigateToSection(listingChecklistSection(item));
              // A section can be long (Item is), so a field the item names is brought into view itself.
              const fieldName = listingChecklistField(item);
              const field = fieldName ? document.getElementById(fieldName) : null;
              if (field) {
                field.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                field.focus({ preventScroll: true });
              }
              const guard = document.getElementById('listing-publish-guard');
              if (guard && typeof guard.focus === 'function' && isPublishGuardChecklistItem(item)) {
                guard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                guard.focus({ preventScroll: true });
              }
            }}
          />
          {!publishGuardReady ? (
            <Typography id="listing-publish-guard" as="p" className="text-sm text-muted-foreground">
              {productText('checkingPaymentSettings')}
            </Typography>
          ) : publishBlocked ? (
            <ListingPublishGuardNotice
              reason={publishBlocked}
              surface="listing-publish-guard"
              id="listing-publish-guard"
              density="action"
              returnTo={returnTo}
              onSessionConnected={onSessionConnected}
              onLeaveForSettings={onLeaveForSettings}
            />
          ) : null}
          <Button
            type="submit"
            size="lg"
            className="w-full rounded-full"
            disabled={isPublishing || !canPublish}
            aria-describedby={!publishGuardReady || publishBlocked ? 'listing-publish-guard' : undefined}
          >
            {isEdit
              ? isPublishing
                ? ui('saving')
                : ui('saveChanges')
              : isPublishing
                ? ui('publishing')
                : ui('publishListing')}
          </Button>
        </ListingFormSection>
        {sidebarFooter && <div className="border-t border-border pt-6 lg:hidden">{sidebarFooter}</div>}
      </div>
    </form>
  );
}

function SectionProgressRail({
  activeSectionId,
  sectionStatuses,
  onNavigate,
  footer,
}: {
  footer?: ReactNode;
  activeSectionId: ListingFormSectionId;
  sectionStatuses: Record<ListingFormSectionId, boolean>;
  onNavigate: (sectionId: ListingFormSectionId) => void;
}) {
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('MarketplaceListingForm');
  return (
    <aside className="sticky top-(--header-offset-main) z-10 hidden h-fit flex-col gap-6 self-start rounded-xl bg-background/95 py-1 backdrop-blur lg:flex">
      <nav aria-label={ui('listingSections')} className="flex flex-col gap-2" data-testid="listing-section-rail">
        {LISTING_FORM_SECTIONS.map((section) => {
          const complete = sectionStatuses[section.id];
          const active = activeSectionId === section.id;
          return (
            <FilterItem
              key={section.id}
              isSelected={active}
              aria-current={active ? 'step' : undefined}
              onClick={() => onNavigate(section.id)}
            >
              <FilterItemIcon icon={section.icon} className="shrink-0" aria-hidden="true" />
              <FilterItemLabel>{labels(section.label)}</FilterItemLabel>
              <span className="sr-only">{complete ? ' ' + ui('complete') : ' ' + ui('incomplete')}</span>
            </FilterItem>
          );
        })}
      </nav>
      {footer && <div className="border-t border-border pt-6">{footer}</div>}
    </aside>
  );
}

function MobileSectionStepper({
  activeSectionIndex,
  sectionStatuses,
  onNavigate,
}: {
  activeSectionIndex: number;
  sectionStatuses: Record<ListingFormSectionId, boolean>;
  onNavigate: (sectionId: ListingFormSectionId) => void;
}) {
  const ui = useTranslations('MarketplaceListingForm');
  const safeIndex = Math.max(0, activeSectionIndex);
  const labels = useTranslations('MarketplaceUiLabels');
  const activeSection = LISTING_FORM_SECTIONS[safeIndex];
  const previousSection = LISTING_FORM_SECTIONS[safeIndex - 1];
  const nextSection = LISTING_FORM_SECTIONS[safeIndex + 1];

  return (
    <div
      className="sticky top-(--header-offset-mobile) z-10 flex flex-col gap-3 rounded-md border bg-background/95 p-3 shadow-sm backdrop-blur lg:hidden [.light_&]:shadow-none"
      data-testid="listing-mobile-stepper"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <Typography
            as="p"
            className="text-[11px] leading-4 font-medium tracking-[1.2px] text-muted-foreground uppercase"
          >
            {ui('step')} {safeIndex + 1} {ui('of')} {LISTING_FORM_SECTIONS.length}
          </Typography>
          <Typography as="p" className="font-semibold">
            {labels(activeSection.label)}
          </Typography>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="rounded-full"
            disabled={!previousSection}
            onClick={() => previousSection && onNavigate(previousSection.id)}
          >
            <ChevronLeft className="size-4" />
            {ui('back')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="rounded-full"
            disabled={!nextSection}
            onClick={() => nextSection && onNavigate(nextSection.id)}
          >
            {ui('next')}
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2" aria-label={ui('listingSectionAnchors')}>
        {LISTING_FORM_SECTIONS.map((section, index) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className={[
              'rounded-full border px-2.5 py-1 text-xs',
              activeSection.id === section.id
                ? 'border-brand bg-brand/10 text-brand'
                : 'border-border text-muted-foreground',
            ].join(' ')}
            aria-current={activeSection.id === section.id ? 'step' : undefined}
            onClick={(event) => {
              event.preventDefault();
              onNavigate(section.id);
            }}
          >
            {index + 1}
            <span className="sr-only">
              {' '}
              {labels(section.label)}
              {sectionStatuses[section.id] ? ' ' + ui('complete') : ' ' + ui('incomplete')}
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}

function isFileDrag(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false;
}

/**
 * Nested children fire their own dragenter/dragleave, so a depth count keeps
 * the card highlighted until the pointer leaves it. File drags are
 * preventDefault-ed even when drops are disabled so the browser never opens
 * the dropped file.
 */
function usePhotoFileDrop(addFiles: (files: readonly File[]) => void, enabled: boolean) {
  const [isDragOver, setIsDragOver] = useState(false);
  const depth = useRef(0);

  const handlers = {
    onDragEnter: (event: DragEvent<HTMLDivElement>) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current += 1;
      setIsDragOver(true);
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!isFileDrag(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setIsDragOver(false);
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current = 0;
      setIsDragOver(false);
      if (enabled) addFiles(Array.from(event.dataTransfer.files));
    },
  };

  return { isDragOver: enabled && isDragOver, handlers };
}

function ListingFormSection({
  id,
  title,
  description,
  complete,
  children,
  dropZone,
}: {
  id: ListingFormSectionId;
  title: string;
  description: string;
  complete: boolean;
  children: ReactNode;
  dropZone?: ReturnType<typeof usePhotoFileDrop>;
}) {
  const ui = useTranslations('MarketplaceListingForm');
  // Below lg, a jump also clears the sticky mobile step bar (about 104px).
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      data-section-complete={complete}
      data-surface={id}
      className="scroll-mt-[calc(var(--header-offset-mobile)+8.5rem)] lg:scroll-mt-(--header-offset-main)"
    >
      <Card
        className={cn(
          'rounded-md p-0 shadow-lg',
          dropZone?.isDragOver && 'relative outline-2 outline-brand outline-dashed',
        )}
        data-drag-over={dropZone?.isDragOver || undefined}
        {...dropZone?.handlers}
      >
        {dropZone?.isDragOver && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md bg-card/90"
          >
            <Typography as="p" size="sm" className="font-semibold text-brand">
              {ui('dropPhotosHere')}
            </Typography>
          </div>
        )}
        <CardContent className="grid gap-6 p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Typography id={`${id}-title`} as="h2" className="text-xl font-semibold">
                {title}
              </Typography>
              <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                {description}
              </Typography>
            </div>
            <Badge className={complete ? '' : 'bg-muted text-muted-foreground'}>
              {complete ? ui('complete2') : ui('incomplete2')}
            </Badge>
          </div>
          <SettingsSectionContent>{children}</SettingsSectionContent>
        </CardContent>
      </Card>
    </section>
  );
}

const CHECKLIST_MESSAGE_KEYS: Record<string, string> = {
  'At least one photo': 'atLeastOnePhoto',
  Category: 'category',
  'Choose shipping or pickup': 'chooseShippingOrPickup',
  Country: 'country',
  'Delivery key': 'deliveryKey',
  Description: 'description',
  Inventory: 'inventory',
  'Optional category specifics like brand, color, style, model, or material': 'optionalCategoryAttributes',
  Paykit: 'paykit',
  'Payment method': 'paymentMethod',
  'Payment settings': 'paymentSettings',
  Price: 'price',
  Region: 'region',
  'Required item specifics': 'requiredItemSpecifics',
  'Returns policy': 'returnsPolicy',
  'Selling approval': 'sellingApproval',
  'Shipping details': 'shippingDetails',
  'Sign in': 'signIn',
  Title: 'title',
  'Variant SKUs, options, and price overrides': 'variantSKUsOptionsAndPriceOverrides',
};

function checklistLabel(item: string, translate: (key: string) => string) {
  const key = CHECKLIST_MESSAGE_KEYS[item];
  return key ? translate(key) : item;
}

function ReviewPublishChecklist({
  remainingRequired,
  optionalLaterItems,
  publishMinimumMet,
  onSelectRequired,
}: {
  remainingRequired: string[];
  optionalLaterItems: string[];
  publishMinimumMet: boolean;
  onSelectRequired: (item: string) => void;
}) {
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('MarketplaceListingForm');
  return (
    <div className="grid gap-4 rounded-md bg-card/60">
      <RequiredToPublishSummary
        items={remainingRequired.map((item) => ({
          id: `required-${item.toLowerCase().replaceAll(' ', '-')}`,
          label: checklistLabel(item, labels),
          onSelect: () => onSelectRequired(item),
        }))}
        emptyMessage={labels('allRequiredFieldsComplete')}
        isComplete={publishMinimumMet}
      />
      <div>
        <Typography as="p" className="font-semibold">
          {ui('youCanAddTheseLater')}
        </Typography>
        {optionalLaterItems.length > 0 ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {optionalLaterItems.map((item) => (
              <li key={item}>{checklistLabel(item, labels)}</li>
            ))}
          </ul>
        ) : (
          <Typography as="p" className="mt-2 text-sm text-muted-foreground">
            {ui('allOptionalListingDetailsAreFilled')}
          </Typography>
        )}
      </div>
    </div>
  );
}

function listingChecklistSection(item: string): ListingFormSectionId {
  if (item === 'At least one photo') return 'listing-section-photos';
  if (item === 'Title' || item === 'Description' || item === 'Category' || item === 'Required item specifics') {
    return 'listing-section-item';
  }
  if (item === 'Price') return 'listing-section-price';
  // The item's country sits in the Item section with its region.
  if (item === 'Country') return 'listing-section-item';
  if (item === 'Shipping details' || item === 'Choose shipping or pickup') {
    return 'listing-section-shipping';
  }
  return 'listing-section-review';
}

/** The input a Required to publish item names, when it is one field; it is scrolled to and focused. */
function listingChecklistField(item: string): string | null {
  if (item === 'Country') return CREATE_MARKETPLACE_LISTING_FIELDS.COUNTRY_CODE;
  return null;
}

function isPublishGuardChecklistItem(item: string): boolean {
  return Object.values(LISTING_PUBLISH_BLOCK_COPY).some((copy) => copy.checklist === item);
}

function getListingSectionStatuses(
  values: CreateMarketplaceListingData,
  photoCount: number,
  photosReady: boolean,
  publishGuardsClear: boolean,
  soloShop: boolean,
): Record<ListingFormSectionId, boolean> {
  const categoryResolved =
    (soloShop && values.categoryId === '') || Boolean(resolveCommerceCategory(values.categoryId));
  const priceValid = amountInputSchemaForAsset(assetForListingCurrency(values.currency)).safeParse(
    values.price,
  ).success;
  const variantsValid =
    values.variants.length > 0 &&
    values.variants.every(
      (variant) => (values.fulfillment === 'digital' && variant.unlimited) || /^[1-9]\d*$/.test(variant.quantity),
    );
  const itemComplete =
    values.title.trim().length >= 3 &&
    values.description.trim().length > 0 &&
    categoryResolved &&
    /^[A-Za-z]{2}$/.test(values.countryCode.trim()) &&
    categoryRequiredAttributesComplete(values, soloShop);
  const shippingComplete =
    !fulfillmentFlags(values.fulfillment).ship ||
    ((values.shippingMode === 'profile'
      ? values.shippingProfileId !== ''
      : values.shippingMode === 'custom'
        ? shippingZonesFromForm(values.shippingZoneValues, assetForListingCurrency(values.currency)).ok
        : values.shippingLabel.trim().length > 0 &&
          (values.freeShipping ||
            amountInputSchemaForAsset(assetForListingCurrency(values.currency)).safeParse(values.shippingPrice)
              .success) &&
          /^\d+$/.test(values.shippingMinDays) &&
          /^\d+$/.test(values.shippingMaxDays)) &&
      values.packageWeight.trim().length > 0 &&
      values.packageLength.trim().length > 0 &&
      values.packageWidth.trim().length > 0 &&
      values.packageHeight.trim().length > 0);

  return {
    'listing-section-photos': photosReady,
    'listing-section-item': itemComplete,
    'listing-section-price': priceValid && variantsValid,
    'listing-section-shipping': shippingComplete,
    'listing-section-review':
      isCreateMarketplaceListingPublishReady(values, photoCount) && photosReady && publishGuardsClear,
  };
}

function categoryRequiredAttributesComplete(values: CreateMarketplaceListingData, soloShop: boolean): boolean {
  if (soloShop) return true;
  return commerceAttributeFieldsFor(values.categoryId).every((field) => {
    if (!field.required) return true;
    const formField = listingAttributeFormField(field.key);
    if (!formField) return true;
    const value = values[formField];
    return Array.isArray(value) ? value.length > 0 : value.trim().length > 0;
  });
}

function getOptionalLaterItems(values: CreateMarketplaceListingData, soloShop: boolean): string[] {
  const optionalItems: string[] = [];
  const hasAttributes = commerceAttributeFieldsFor(values.categoryId).some((field) => {
    const formField = listingAttributeFormField(field.key);
    if (!formField || (!soloShop && field.required)) return false;
    const value = values[formField];
    return Array.isArray(value) ? value.length > 0 : value.trim().length > 0;
  });

  if (!hasAttributes) optionalItems.push('Optional category specifics like brand, color, style, model, or material');
  if (!values.region.trim()) optionalItems.push('Region');
  if (
    values.variants.every(
      (variant) => !variant.sku && !variant.size && !variant.color && !variant.style && !variant.priceOverride,
    )
  ) {
    optionalItems.push('Variant SKUs, options, and price overrides');
  }
  if (!fulfillmentFlags(values.fulfillment).ship) optionalItems.push('Shipping details');
  if (values.returnDays === 'none') optionalItems.push('Returns policy');

  return optionalItems;
}

const DELIVERY_OPTIONS: ReadonlyArray<{ key: keyof ListingFulfillmentFlags; id: string; label: string }> = [
  { key: 'ship', id: 'listing-delivery-ship', label: 'ship' },
  { key: 'pickup', id: 'listing-delivery-pickup', label: 'localPickup' },
  { key: 'digital', id: 'listing-delivery-digital', label: 'digitalDelivery' },
];

/**
 * The three delivery checkboxes (digital delivery design §2): at least one
 * stays checked (the only checked box cannot be cleared), auctions ship
 * only, and pickup and digital can be added only while the deployment
 * offers them. A choice the deployment has since turned off stays checked on
 * an edit until the seller clears it, so the published record is never
 * rewritten by accident.
 */
function ListingDeliveryOptions({
  value,
  onChange,
  disabled,
  auction,
  pickupAvailable,
  digitalAvailable,
}: {
  value: ListingFulfillment;
  onChange: (next: ListingFulfillment) => void;
  disabled: boolean;
  auction: boolean;
  pickupAvailable: boolean;
  digitalAvailable: boolean;
}) {
  const productText = useTranslations('ProductCopy');
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('MarketplaceListingForm');
  const flags = fulfillmentFlags(value);
  const checkedCount = Number(flags.ship) + Number(flags.pickup) + Number(flags.digital);
  const available: ListingFulfillmentFlags = {
    ship: true,
    pickup: pickupAvailable && !auction,
    digital: digitalAvailable && !auction,
  };
  return (
    <fieldset className="grid gap-2" data-testid="listing-delivery-options">
      <legend className={FORM_LABEL_CLASSES}>{ui('deliveryOptions')}</legend>
      {DELIVERY_OPTIONS.map((option) => {
        const checked = flags[option.key];
        const isOnlyChecked = checked && checkedCount === 1;
        return (
          <div key={option.key} className="flex items-center gap-2">
            <Checkbox
              id={option.id}
              aria-label={labels(option.label)}
              checked={checked}
              disabled={disabled || isOnlyChecked || (!checked && !available[option.key])}
              onCheckedChange={(next) => {
                const updated = fulfillmentFromFlags({ ...flags, [option.key]: next === true });
                if (updated) onChange(updated);
              }}
            />
            <Label htmlFor={option.id} className="cursor-pointer text-sm">
              {labels(option.label)}
            </Label>
          </div>
        );
      })}
      <Typography as="p" className="text-xs text-muted-foreground">
        {productText('chooseAtLeastOneDeliveryOption')}
      </Typography>
    </fieldset>
  );
}

/**
 * Save/apply shipping presets: device-local templates over the four shipping
 * fields. Applying only fills the form — the published record shape is
 * unchanged either way. A preset in another currency is converted into the
 * listing currency here, with a fresh rate snapshot, and the form says so: the
 * record needs the flat price in the listing's own currency.
 */
function ListingShippingPresetRow({
  form,
  isPublishing,
  presets,
  listingCurrency,
}: {
  form: UseFormReturn<CreateMarketplaceListingData>;
  isPublishing: boolean;
  presets: ReturnType<typeof useMarketplaceShippingPresets>['presets'];
  listingCurrency: ListingCurrencyCode;
}) {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceListingForm');
  const rate = useIndicativeBtcRate(presets.length > 0);
  const snapshot = rate ? fxRateSnapshotFromBtcRate(rate) : null;
  const showFxEstimate = useMarketplaceDisplayStore((state) => state.showFxEstimate);
  const displayCurrency = useDisplayCurrency();
  const [converted, setConverted] = useState<{ currency: ListingCurrencyCode; from: Money; to: Money } | null>(null);

  const applyPreset = (presetId: string) => {
    const preset = presets.find(({ id }) => id === presetId);
    if (!preset) return;
    const applied = presetToShippingFields(preset, listingCurrency, snapshot);
    if (!applied) {
      toast({
        variant: 'error',
        description: ui('labelIsPricedInCurrencyAndCouldNot', {
          label: String(preset.label),
          currency: String(preset.currency),
          listingCurrency: String(listingCurrency),
        }),
      });
      return;
    }
    const { fields, convertedFrom } = applied;
    // Presets carry a concrete flat price, so applying one is a priced
    // choice: untoggle free shipping if it was on.
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.FREE_SHIPPING, false);
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_LABEL, fields.shippingLabel, { shouldValidate: true });
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_PRICE, fields.shippingPrice, { shouldValidate: true });
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MIN_DAYS, fields.shippingMinDays, {
      shouldValidate: true,
    });
    form.setValue(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_MAX_DAYS, fields.shippingMaxDays, {
      shouldValidate: true,
    });
    const asset = assetForListingCurrency(listingCurrency);
    setConverted(
      convertedFrom
        ? {
            currency: listingCurrency,
            from: convertedFrom,
            to: tryAmountInputToMoney(fields.shippingPrice, asset) ?? { amountMinor: 0, ...asset },
          }
        : null,
    );
  };

  if (presets.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <Container className="min-w-48 flex-1 gap-2">
        <Label htmlFor="listing-shipping-preset" className={FORM_LABEL_CLASSES}>
          {ui('shippingPreset')}
        </Label>
        <Select onValueChange={applyPreset} disabled={isPublishing}>
          <SelectTrigger theme="secondary" id="listing-shipping-preset" className="w-full">
            <SelectValue placeholder={ui('applyASavedPreset')} />
          </SelectTrigger>
          <SelectContent>
            {presets.map((preset) => {
              const price = shippingPresetMoney(preset);
              const hint =
                showFxEstimate && snapshot
                  ? indicativeHintLabel(price, displayCurrency, snapshot, displayLocale)
                  : null;
              return (
                <SelectItem key={preset.id} value={preset.id}>
                  {preset.label} · {formatCommerceMoney(price, displayLocale)}
                  {hint ? ` ${hint}` : ''} · {preset.estimated_min_days}–{preset.estimated_max_days}d
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </Container>
      {converted && converted.currency === listingCurrency && (
        <Typography as="p" role="status" className="text-sm text-muted-foreground">
          {ui('convertedFrom')} {formatCommerceMoney(converted.from, displayLocale)} {ui('to')}{' '}
          {formatCommerceMoney(converted.to, displayLocale)} {ui('atTheCurrentRateBecauseTheListingIs')}{' '}
          {listingCurrency}
          {ui('checkTheAmountBeforeYouPublish')}
        </Typography>
      )}
    </div>
  );
}

function ListingPhotoRow({
  item,
  index,
  count,
  isPublishing,
  onMove,
  onRemove,
  onAltTextChange,
}: {
  item: ListingMediaItem;
  index: number;
  count: number;
  isPublishing: boolean;
  onMove: (key: string, direction: -1 | 1) => void;
  onRemove: (key: string) => void;
  onAltTextChange: (key: string, altText: string) => void;
}) {
  const ui = useTranslations('MarketplaceListingForm');
  const position = `Photo ${index + 1} of ${count}`;
  return (
    <li className="flex flex-col gap-3 rounded-md bg-card/60 p-6 sm:flex-row sm:items-center">
      <div className="relative size-24 shrink-0 overflow-hidden rounded-lg border bg-card">
        {item.previewUrl ? (
          // Plain <img>: previews are local object URLs or direct homeserver
          // reads, neither of which should go through Next image optimization.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.previewUrl} alt={item.altText || position} className="size-full object-cover object-center" />
        ) : (
          <span className="flex size-full items-center justify-center">
            <Film aria-hidden="true" className="size-8 text-muted-foreground" />
          </span>
        )}
        {index === 0 && <Badge className="absolute bottom-1 left-1 px-1.5 py-0 text-[10px]">{ui('cover')}</Badge>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Label htmlFor={`listing-photo-alt-${item.key}`} className={FORM_LABEL_CLASSES}>
          {ui('photoDescription')}
        </Label>
        <Input
          theme="dashed"
          id={`listing-photo-alt-${item.key}`}
          value={item.altText}
          placeholder={ui('describeThisPhotoForPeopleUsingScreenReaders')}
          disabled={isPublishing}
          onChange={(event) => onAltTextChange(item.key, event.target.value)}
        />
      </div>
      <div className="flex shrink-0 items-center gap-1 self-end sm:self-center">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="rounded-full"
          aria-label={ui('movePhotoValue1Earlier', { value1: String(index + 1) })}
          disabled={isPublishing || index === 0}
          onClick={() => onMove(item.key, -1)}
        >
          <ArrowUp className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="rounded-full"
          aria-label={ui('movePhotoValue1Later', { value1: String(index + 1) })}
          disabled={isPublishing || index === count - 1}
          onClick={() => onMove(item.key, 1)}
        >
          <ArrowDown className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="rounded-full"
          aria-label={ui('removePhotoValue1', { value1: String(index + 1) })}
          disabled={isPublishing}
          onClick={() => onRemove(item.key)}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </li>
  );
}

function FormSelect({
  form,
  name,
  label,
  options,
  disabled,
}: {
  form: UseFormReturn<CreateMarketplaceListingData>;
  name:
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.CONDITION
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.SALE_FORMAT
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.AUCTION_DURATION
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.CURRENCY
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.FULFILLMENT
    | typeof CREATE_MARKETPLACE_LISTING_FIELDS.RETURN_DAYS;
  label: string;
  options: Array<{ value: string; label: string }>;
  disabled: boolean;
}) {
  return (
    <Container className="gap-2">
      <Label htmlFor={name} className={FORM_LABEL_CLASSES}>
        {label}
      </Label>
      <Controller
        name={name}
        control={form.control}
        render={({ field, fieldState }) => (
          <>
            <Select value={field.value} onValueChange={field.onChange} disabled={disabled}>
              <SelectTrigger theme="secondary" id={name} className="w-full" aria-invalid={!!fieldState.error}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldState.error && (
              <Typography as="p" role="alert" className="text-sm text-destructive">
                {fieldState.error.message}
              </Typography>
            )}
          </>
        )}
      />
    </Container>
  );
}
