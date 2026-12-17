'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, type UseFormReturn, useWatch } from 'react-hook-form';
import { COMMERCE_CONTRACT_VERSION, COMMERCE_LISTING_MAX_QUANTITY, COMMERCE_TAXONOMY_VERSION } from '@/config/commerce';
import { getAuctionDurationsMinutes, getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { commerceAttributeFieldsFor } from '@/config/taxonomy/taxonomy';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  type ListingMediaItem,
  type ListingMediaRecord,
  type PrepareListingMediaResult,
  useListingMediaManager,
  type UseListingMediaManagerResult,
} from '@/hooks/useListingMediaManager/useListingMediaManager';
import { useMeasurementSystem } from '@/hooks/useMeasurementSystem/useMeasurementSystem';
import { usePaykitRecovery } from '@/hooks/usePaykitRecovery/usePaykitRecovery';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { resolveAuctionDurationMinutes } from '@/libs/commerce/auction-duration';
import {
  contentfulListingDrafts,
  hydrateListingDraftMedia,
  isListingDraftSectionId,
  LISTING_DRAFT_AUTOSAVE_MS,
  listingDraftFormRecord,
  listingDraftHasUserContent,
  type ListingDraftMediaInput,
  type ListingDraftSectionId,
  markListingDraftResumeId,
  parseListingDraftMediaRefs,
  serializeListingDraftMedia,
  takeListingDraftResumeId,
} from '@/libs/commerce/listing-drafts';
import {
  evaluateDurableListingPublishGuards,
  type ListingPublishBlockReason,
  listingPublishBlockToast,
  type SellerDeliveryKeyRequirement,
} from '@/libs/commerce/listing-publish-guards';
import {
  buildListingShipping,
  listingShippingFormFromRecord,
  type ListingShippingRecordFields,
} from '@/libs/commerce/listing-shipping';
import { type CommerceListingRecord, commerceListingRecordSchema } from '@/libs/commerce/marketplace-records';
import {
  amountInputFromMoney,
  amountInputToMoney,
  assetForListingCurrency,
  type CommerceAsset,
  listingCurrencyChoiceForAsset,
} from '@/libs/commerce/pricing';
import type { ShippingZone } from '@/libs/commerce/shipping-zones';
import { formatShippingZoneFormIssue, hasThresholdShippingRate } from '@/libs/commerce/shipping-zones-form';
import { publishedCountryCode } from '@/libs/commerce/ships-to';
import {
  dimensionInputFromMillimeters,
  gramsFromWeightInput,
  type MeasurementSystem,
  millimetersFromDimensionInput,
  weightInputFromGrams,
} from '@/libs/commerce/units';
import { isUnlimitedStockSentinel, stockFormFields } from '@/libs/commerce/unlimited-stock';
import { Logger } from '@/libs/logger/logger';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  CREATE_MARKETPLACE_LISTING_FIELDS,
  type CreateMarketplaceListingData,
  createMarketplaceListingDefaults,
  type CreateMarketplaceListingDraftData,
  createMarketplaceListingDraftSchema,
  createMarketplaceListingSchema,
  fulfillmentFormValueFromRecord,
  fulfillmentMethodsFromForm,
  fulfillmentRequiresShipping,
  listingAttributeFormField,
  SOLO_SHOP_DEFAULT_CATEGORY_ID,
} from './useCreateMarketplaceListing.types';

/** Publishing a listing that ships needs the seller's delivery key published; other fulfilments never read it. */
export function sellerDeliveryKeyRequirement(required: boolean): SellerDeliveryKeyRequirement {
  return {
    required,
    loadPublication: async () => (await CommerceController.getMyDeliveryKeyStatus()).publication,
  };
}

/**
 * The publish guards Create and Edit run, for putting published listings back
 * on sale without the composer (Inventory relist, dashboard bulk activate).
 * The delivery key is required when any of the listings ships.
 */
export async function evaluateListingActivationGuards(input: {
  ownerPubky: string | null;
  hasMarketplaceSession: boolean;
  records: readonly CommerceListingRecord[];
}): Promise<ListingPublishBlockReason | null> {
  if (!isDurableCommerceMode(getCommerceAdapterMode())) return null;
  const ships = input.records.some((record) =>
    fulfillmentRequiresShipping(fulfillmentFormValueFromRecord(record.fulfillmentMethods)),
  );
  return evaluateDurableListingPublishGuards({
    ownerPubky: input.ownerPubky,
    hasMarketplaceSession: input.hasMarketplaceSession,
    loadPaymentConfig: (pubky) => CommerceController.getSellerPaymentConfig(pubky),
    loadUsdtPaymentsAvailable: () => CommerceController.fetchUsdtPaymentsAvailable(),
    deliveryKey: sellerDeliveryKeyRequirement(ships),
  });
}

export interface ListingDraftRestorePrompt {
  listingId: string;
  updatedAt: number;
  title: string;
  extraCount: number;
}

export interface UseCreateMarketplaceListingResult {
  form: UseFormReturn<CreateMarketplaceListingData>;
  media: UseListingMediaManagerResult;
  /** True when the form was hydrated from a locally autosaved draft. */
  restoredDraft: boolean;
  /** Contentful draft waiting on Resume / Discard. Null after a choice or a one-shot resume. */
  pendingRestore: ListingDraftRestorePrompt | null;
  activeSectionId: ListingDraftSectionId;
  setActiveSectionId: (sectionId: ListingDraftSectionId) => void;
  /** Source listing title when this draft was seeded by Duplicate. */
  seededFromTitle: string | null;
  /** True when Duplicate copied an auction as a fixed-price draft. */
  seededAuctionAsFixedPrice: boolean;
  submit: () => Promise<string | null>;
  reset: () => void;
  resumeDraft: () => void;
  flushDraft: () => Promise<void>;
  /** Saves the draft and marks it to reopen directly when the seller comes back from settings. */
  keepDraftForReturn: () => void;
  publishBlocked: ListingPublishBlockReason | null;
  publishGuardReady: boolean;
}

export function useCreateMarketplaceListing(): UseCreateMarketplaceListingResult {
  const block = useTranslations('ListingPublishBlock');
  const ui = useTranslations('useCreateMarketplaceListing');
  const shippingModeUi = useTranslations('MarketplaceListingShippingMode');
  const zonesUi = useTranslations('MarketplaceShippingZonesEditor');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const measurementSystem = useMeasurementSystem();
  const media = useListingMediaManager();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID().replaceAll('-', ''));
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<ListingDraftRestorePrompt | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<ListingDraftSectionId>('listing-section-photos');
  const [seededFromTitle, setSeededFromTitle] = useState<string | null>(null);
  const [seededAuctionAsFixedPrice, setSeededAuctionAsFixedPrice] = useState(false);
  const durablePublish = isDurableCommerceMode(getCommerceAdapterMode());
  const [publishBlocked, setPublishBlocked] = useState<ListingPublishBlockReason | null>(null);
  const paykitRecheck = usePaykitRecovery(publishBlocked === 'paykit-unreachable');
  const guardInputsRef = useRef<string | null>(null);
  const [publishGuardReady, setPublishGuardReady] = useState(!durablePublish);
  const draftReadyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingListingIdRef = useRef<string | null>(null);
  const pendingRestoreRef = useRef<ListingDraftRestorePrompt | null>(null);
  const draftIdRef = useRef(draftId);
  const seededFromTitleRef = useRef(seededFromTitle);
  const seededAuctionAsFixedPriceRef = useRef(seededAuctionAsFixedPrice);
  const activeSectionIdRef = useRef(activeSectionId);
  const mediaItemsRef = useRef(media.items);
  const persistDraftRef = useRef<() => Promise<void>>(async () => undefined);
  const restoreMediaRef = useRef(media.restore);
  restoreMediaRef.current = media.restore;
  const form = useForm<CreateMarketplaceListingData>({
    resolver: useLocalizedFormResolver(createMarketplaceListingSchema),
    defaultValues: createMarketplaceListingDefaults,
    mode: 'onChange',
  });
  const watchedValues = useWatch({ control: form.control });
  const shipsListing = fulfillmentRequiresShipping(
    watchedValues.fulfillment ?? createMarketplaceListingDefaults.fulfillment,
  );
  const mediaSignature = media.items
    .map((item) =>
      item.kind === 'new' ? `${item.key}:${item.file.size}:${item.altText}` : `${item.key}:${item.altText}`,
    )
    .join('|');

  pendingRestoreRef.current = pendingRestore;
  draftIdRef.current = draftId;
  seededFromTitleRef.current = seededFromTitle;
  seededAuctionAsFixedPriceRef.current = seededAuctionAsFixedPrice;
  activeSectionIdRef.current = activeSectionId;
  mediaItemsRef.current = media.items;

  // Adopt the preferred measurement system while the package fields are still
  // empty. Once something is typed (or a draft restored values), the form
  // keeps ITS system so labels always match the numbers on screen.
  useEffect(() => {
    const values = form.getValues();
    if (values.measurementSystem === measurementSystem) return;
    const hasPackageInput = [
      values.packageWeight,
      values.packageLength,
      values.packageWidth,
      values.packageHeight,
    ].some((value) => value.trim() !== '');
    if (!hasPackageInput) {
      form.setValue('measurementSystem', measurementSystem);
    }
    // Watched package fields re-run this after a draft restore resets the form.
  }, [
    measurementSystem,
    form,
    watchedValues.measurementSystem,
    watchedValues.packageWeight,
    watchedValues.packageLength,
    watchedValues.packageWidth,
    watchedValues.packageHeight,
  ]);

  const applyDraft = useCallback(
    (row: { listing_id: string; data: { form?: unknown }; media_blobs?: Record<string, Blob> }) => {
      const parsed = createMarketplaceListingDraftSchema.safeParse(row.data.form);
      if (!parsed.success) return false;
      setDraftId(row.listing_id);
      form.reset({ ...createMarketplaceListingDefaults, ...normalizeDraftForm(parsed.data) });
      restoreMediaRef.current(
        hydrateListingDraftMedia(parseListingDraftMediaRefs(parsed.data.mediaRefs), row.media_blobs),
      );
      if (isListingDraftSectionId(parsed.data.activeSectionId)) {
        setActiveSectionId(parsed.data.activeSectionId);
      }
      setRestoredDraft(true);
      setSeededFromTitle(parsed.data.seededFromTitle?.trim() ? parsed.data.seededFromTitle : null);
      setSeededAuctionAsFixedPrice(parsed.data.seededAuctionAsFixedPrice === true);
      setPendingRestore(null);
      return true;
    },
    [form],
  );

  useEffect(() => {
    if (!currentUserPubky) return;
    let active = true;
    CommerceController.getListingDrafts()
      .then((drafts) => {
        if (!active) return;
        const contentful = contentfulListingDrafts(drafts);
        const resumeId = takeListingDraftResumeId();
        const targeted = resumeId ? contentful.find((draft) => draft.listing_id === resumeId) : undefined;
        if (targeted) {
          applyDraft(targeted);
        } else if (contentful[0]) {
          const formRecord = listingDraftFormRecord(contentful[0]);
          setPendingRestore({
            listingId: contentful[0].listing_id,
            updatedAt: contentful[0].updated_at,
            title: typeof formRecord?.title === 'string' ? formRecord.title.trim() : '',
            extraCount: contentful.length - 1,
          });
        }
        draftReadyRef.current = true;
      })
      .catch(() => {
        draftReadyRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [applyDraft, currentUserPubky]);

  persistDraftRef.current = async () => {
    if (!currentUserPubky) return;
    if (!draftReadyRef.current) return;
    if (pendingRestoreRef.current) return;
    const serialized = JSON.parse(JSON.stringify(form.getValues())) as Record<string, unknown>;
    const packed = serializeListingDraftMedia(listingDraftMediaInputs(mediaItemsRef.current));
    serialized.mediaRefs = packed.mediaRefs;
    serialized.activeSectionId = activeSectionIdRef.current;
    if (seededFromTitleRef.current) {
      serialized.seededFromTitle = seededFromTitleRef.current;
      serialized.seededAuctionAsFixedPrice = seededAuctionAsFixedPriceRef.current;
    }
    if (!listingDraftHasUserContent(serialized)) return;
    await CommerceController.commitUpdateListingDraft(draftIdRef.current, serialized, packed.mediaBlobs);
  };

  useEffect(() => {
    if (!currentUserPubky) return;
    if (!draftReadyRef.current) return;
    if (pendingRestore) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void persistDraftRef.current();
    }, LISTING_DRAFT_AUTOSAVE_MS);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [
    activeSectionId,
    currentUserPubky,
    draftId,
    mediaSignature,
    pendingRestore,
    seededAuctionAsFixedPrice,
    seededFromTitle,
    watchedValues,
  ]);

  useEffect(() => {
    const flush = () => {
      void persistDraftRef.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!durablePublish) {
      setPublishBlocked(null);
      setPublishGuardReady(true);
      return;
    }
    let active = true;
    // A recheck during an outage keeps the guard showing; changed inputs blank it again.
    const guardInputs = `${currentUserPubky}|${Boolean(marketplaceSession)}|${shipsListing}`;
    if (guardInputsRef.current !== guardInputs) setPublishGuardReady(false);
    guardInputsRef.current = guardInputs;
    void evaluateDurableListingPublishGuards({
      ownerPubky: currentUserPubky,
      hasMarketplaceSession: Boolean(marketplaceSession),
      loadPaymentConfig: (pubky) => CommerceController.getSellerPaymentConfig(pubky),
      loadUsdtPaymentsAvailable: () => CommerceController.fetchUsdtPaymentsAvailable(),
      deliveryKey: sellerDeliveryKeyRequirement(shipsListing),
    }).then((reason) => {
      if (!active) return;
      setPublishBlocked(reason);
      setPublishGuardReady(true);
    });
    return () => {
      active = false;
    };
  }, [currentUserPubky, durablePublish, marketplaceSession, shipsListing, paykitRecheck]);

  const submit = async (): Promise<string | null> => {
    if (!currentUserPubky) return null;
    setPublishBlocked(null);
    await persistDraftRef.current();

    if (durablePublish) {
      const reason = await evaluateDurableListingPublishGuards({
        ownerPubky: currentUserPubky,
        hasMarketplaceSession: Boolean(marketplaceSession),
        loadPaymentConfig: (pubky) => CommerceController.getSellerPaymentConfig(pubky),
        loadUsdtPaymentsAvailable: () => CommerceController.fetchUsdtPaymentsAvailable(),
        deliveryKey: sellerDeliveryKeyRequirement(fulfillmentRequiresShipping(form.getValues('fulfillment'))),
      });
      if (reason) {
        setPublishBlocked(reason);
        toast(listingPublishBlockToast(reason, block));
        return null;
      }
    }

    let createdListingId: string | null = null;

    await form.handleSubmit(async (data) => {
      const preparedMedia = await media.prepare(currentUserPubky);
      if (!preparedMedia.ok) {
        toast({ variant: 'error', description: describeMediaFailure(preparedMedia.reason) });
        return;
      }

      // One listing id per draft, held across retries: a submit that fails
      // AFTER the homeserver PUT must overwrite the same record when
      // retried, never publish a duplicate. The id is the draft id itself.
      pendingListingIdRef.current ??= draftId;

      const shipping = await resolveListingShipping(currentUserPubky, data);
      if (!shipping.ok) {
        const message =
          shipping.reason === 'profile-thresholds-unsupported'
            ? shippingModeUi('profileThresholdsNotSupportedError')
            : shipping.issues?.[0]
              ? formatShippingZoneFormIssue(shipping.issues[0], {
                  positiveFreeOverThreshold: ({ zone, rate, currency }) =>
                    zonesUi('positiveFreeOverThresholdError', {
                      zone: String(zone),
                      rate: String(rate),
                      currency,
                    }),
                  thresholdNotSupported: ({ zone, rate }) =>
                    zonesUi('thresholdNotSupportedError', {
                      zone: String(zone),
                      rate: String(rate),
                    }),
                })
              : shipping.errors[0];
        if (shipping.reason === 'zones-invalid') {
          form.setError(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_ZONES, { type: 'manual', message });
        } else if (shipping.reason === 'profile-thresholds-unsupported') {
          form.setError(CREATE_MARKETPLACE_LISTING_FIELDS.SHIPPING_PROFILE, { type: 'manual', message });
        }
        toast({ variant: 'error', description: message });
        return;
      }

      try {
        await uploadListingMedia(preparedMedia.uploads);
        const listing = buildListingRecord(
          currentUserPubky,
          data,
          preparedMedia.media,
          pendingListingIdRef.current,
          shipping.fields,
        );
        const reservePrice =
          data.saleFormat === 'auction' && data.reservePrice !== ''
            ? amountInputToMoney(data.reservePrice, assetForListingCurrency(data.currency))
            : null;
        const { registered, verified } = await CommerceController.commitUpsertListing(listing, reservePrice);
        await CommerceController.commitDeleteListingDraft(draftId);
        createdListingId = `${currentUserPubky}:${listing.listingId}`;
        pendingListingIdRef.current = null;
        if (!verified) {
          // The homeserver accepted the write but has not served the record
          // back yet. Say so instead of "failed": a seller who believes the
          // publish failed re-posts it into a duplicate listing.
          toast({
            title: ui('listingPublishedConfirmationPending'),
            description: ui('yourHomeserverAcceptedTheListingButHasNot'),
          });
        } else if (registered) {
          toast({ title: ui('listingPublished'), description: ui('yourOwnerSignedListingIsNowAvailable') });
        } else {
          toast({
            description: ui('publishedButNotYetRegisteredForCheckoutRetry'),
          });
        }
      } catch (error) {
        Logger.error('Failed to publish a marketplace listing', { draftId, error });
        toast({ variant: 'error', description: ui('couldNotPublishThisListing') });
      }
    })();

    return createdListingId;
  };

  const reset = () => {
    const toDelete = pendingRestoreRef.current?.listingId ?? draftId;
    form.reset({ ...createMarketplaceListingDefaults, measurementSystem });
    media.reset();
    setRestoredDraft(false);
    setPendingRestore(null);
    setActiveSectionId('listing-section-photos');
    setSeededFromTitle(null);
    setSeededAuctionAsFixedPrice(false);
    setPublishBlocked(null);
    pendingListingIdRef.current = null;
    draftReadyRef.current = false;
    void CommerceController.commitDeleteListingDraft(toDelete);
    setDraftId(crypto.randomUUID().replaceAll('-', ''));
    draftReadyRef.current = true;
  };

  const resumeDraft = () => {
    const pending = pendingRestoreRef.current;
    if (!pending) return;
    void CommerceController.getListingDrafts().then((drafts) => {
      const match = drafts.find((draft) => draft.listing_id === pending.listingId);
      if (match) applyDraft(match);
    });
  };

  const flushDraft = () => persistDraftRef.current();

  const keepDraftForReturn = () => {
    // The form is blank behind a Resume / Discard prompt, so there is no draft of this visit to reopen.
    if (pendingRestoreRef.current) return;
    markListingDraftResumeId(draftIdRef.current);
    void persistDraftRef.current();
  };

  return {
    form,
    media,
    restoredDraft,
    pendingRestore,
    activeSectionId,
    setActiveSectionId,
    seededFromTitle,
    seededAuctionAsFixedPrice,
    submit,
    reset,
    resumeDraft,
    flushDraft,
    keepDraftForReturn,
    publishBlocked,
    publishGuardReady,
  };
}

function listingDraftMediaInputs(items: ListingMediaItem[]): ListingDraftMediaInput[] {
  return items.map((item) =>
    item.kind === 'existing'
      ? { key: item.key, kind: 'existing', record: item.record, altText: item.altText }
      : {
          key: item.key,
          kind: 'new',
          file: item.file,
          altText: item.altText,
          name: item.file.name,
          type: item.file.type,
          lastModified: item.file.lastModified,
        },
  );
}

/**
 * Maps a stored draft onto the current form shape. Legacy drafts carried the
 * package fields as raw record units (whole millimeters/grams under the old
 * field names); those values convert to the metric input unit (centimeters,
 * grams) and pin the draft to the metric system so labels match the numbers.
 * Legacy drafts also stored the bitcoin pricing choice as 'SATS'; it migrates
 * to the canonical 'BTC' here.
 */
export function normalizeDraftForm(draft: CreateMarketplaceListingDraftData): Partial<CreateMarketplaceListingData> {
  const {
    altText: _legacyAltText,
    weightGrams: legacyWeightGrams,
    lengthMillimeters: legacyLengthMm,
    widthMillimeters: legacyWidthMm,
    heightMillimeters: legacyHeightMm,
    currency: draftCurrency,
    fulfillment: draftFulfillment,
    seededFromTitle: _seededFromTitle,
    seededAuctionAsFixedPrice: _seededAuctionAsFixedPrice,
    mediaRefs: _mediaRefs,
    activeSectionId: _activeSectionId,
    ...draftForm
  } = draft;
  const { variants: draftVariants, ...draftWithoutVariants } = draftForm;
  const normalized: Partial<CreateMarketplaceListingData> = { ...draftWithoutVariants };
  if (draftCurrency !== undefined) {
    normalized.currency = draftCurrency === 'SATS' ? 'BTC' : draftCurrency;
  }
  // Legacy drafts stored the shipping choice as 'physical' (the old conflated
  // item-type/fulfillment axis); the fulfillment control now says 'shipping'.
  if (draftFulfillment !== undefined) {
    normalized.fulfillment = draftFulfillment === 'physical' ? 'shipping' : draftFulfillment;
  }

  const legacyDimension = (value: string | undefined): string | null =>
    value !== undefined && /^[1-9]\d*$/.test(value.trim())
      ? dimensionInputFromMillimeters(Number(value.trim()), 'metric')
      : null;

  const legacyLength = legacyDimension(legacyLengthMm);
  const legacyWidth = legacyDimension(legacyWidthMm);
  const legacyHeight = legacyDimension(legacyHeightMm);
  const legacyWeight = legacyWeightGrams !== undefined && /^[1-9]\d*$/.test(legacyWeightGrams.trim());

  if (legacyWeight && normalized.packageWeight === undefined) normalized.packageWeight = legacyWeightGrams.trim();
  if (legacyLength && normalized.packageLength === undefined) normalized.packageLength = legacyLength;
  if (legacyWidth && normalized.packageWidth === undefined) normalized.packageWidth = legacyWidth;
  if (legacyHeight && normalized.packageHeight === undefined) normalized.packageHeight = legacyHeight;
  if ((legacyWeight || legacyLength || legacyWidth || legacyHeight) && normalized.measurementSystem === undefined) {
    normalized.measurementSystem = 'metric';
  }
  if (draftVariants) {
    // A draft saved on a listing that ships or offers pickup may hold the
    // unlimited cap as a plain quantity (a duplicate drafted before leaving
    // digital-only cleared it). It restores empty, so the seller enters a count.
    const digitalOnly = normalized.fulfillment === 'digital';
    normalized.variants = draftVariants.map((variant) => {
      const unlimited = variant.unlimited === true;
      return {
        sku: variant.sku,
        size: variant.size,
        color: variant.color,
        style: variant.style,
        quantity: !digitalOnly && !unlimited && isUnlimitedStockSentinel(variant.quantity) ? '' : variant.quantity,
        priceOverride: variant.priceOverride,
        unlimited,
      };
    });
  }

  return normalized;
}

export type SeededListingDraftForm = CreateMarketplaceListingData & {
  seededFromTitle: string;
  seededAuctionAsFixedPrice: boolean;
};

/**
 * Builds a create-studio draft from an owned listing. A new listing id is
 * assigned by the draft row, not copied from the source. Photos, revision,
 * drop membership, and reservation state are omitted — media is not part of
 * drafts, and sharing homeserver media ids across listings would couple
 * delete/edit of one listing to the other.
 */
export function seedDraftFormFromListing(
  record: CommerceListingRecord,
  measurementSystem: MeasurementSystem,
): SeededListingDraftForm {
  const price = record.sale.format === 'fixed_price' ? record.sale.unitPrice : record.sale.startingPrice;
  const currency = listingCurrencyChoiceForAsset(price);
  if (currency === null) {
    throw new Error('unsupported-currency');
  }
  // A Locks listing (`digitalLock`) is not authored by this studio.
  if (record.digitalLock !== undefined) {
    throw new Error('unsupported-fulfillment');
  }
  const fulfillment = fulfillmentFormValueFromRecord(record.fulfillmentMethods);
  const auctionAsFixed = record.sale.format === 'auction';
  const flatShipping = record.shippingOptions.find((option) => option.pricing === 'flat');
  const returnDays =
    record.returnPolicy.acceptsReturns && record.returnPolicy.returnWindowDays !== undefined
      ? record.returnPolicy.returnWindowDays <= 14
        ? ('14' as const)
        : ('30' as const)
      : ('none' as const);

  return {
    ...createMarketplaceListingDefaults,
    ...listingAttributeFormValues(record),
    title: record.title,
    description: record.description,
    categoryId: record.categoryId,
    condition: record.condition,
    countryCode: record.location.countryCode,
    region: record.location.region ?? '',
    saleFormat: 'fixed_price',
    currency,
    price: amountInputFromMoney(price),
    variants: record.variants.map((variant) => ({
      sku: variant.sku ? `${variant.sku}-copy` : '',
      size: variant.options.size ?? '',
      color: variant.options.color ?? '',
      style: variant.options.style ?? '',
      ...stockFormFields(record, variant.quantity),
      priceOverride: variant.priceOverride ? amountInputFromMoney(variant.priceOverride) : '',
    })),
    fulfillment,
    ...listingShippingFormFromRecord(record, assetForListingCurrency(currency)),
    shippingLabel: flatShipping ? flatShipping.label : createMarketplaceListingDefaults.shippingLabel,
    shippingPrice: flatShipping ? amountInputFromMoney(flatShipping.price) : '',
    shippingMinDays: flatShipping
      ? String(flatShipping.estimatedMinDays)
      : createMarketplaceListingDefaults.shippingMinDays,
    shippingMaxDays: flatShipping
      ? String(flatShipping.estimatedMaxDays)
      : createMarketplaceListingDefaults.shippingMaxDays,
    measurementSystem,
    packageWeight: record.package ? weightInputFromGrams(record.package.weightGrams, measurementSystem) : '',
    packageLength: record.package
      ? dimensionInputFromMillimeters(record.package.lengthMillimeters, measurementSystem)
      : '',
    packageWidth: record.package
      ? dimensionInputFromMillimeters(record.package.widthMillimeters, measurementSystem)
      : '',
    packageHeight: record.package
      ? dimensionInputFromMillimeters(record.package.heightMillimeters, measurementSystem)
      : '',
    returnDays,
    seededFromTitle: record.title,
    seededAuctionAsFixedPrice: auctionAsFixed,
  };
}

function listingAttributeFormValues(record: CommerceListingRecord): Partial<CreateMarketplaceListingData> {
  const formValues: Partial<CreateMarketplaceListingData> = {};
  const fieldsByKey = new Map(commerceAttributeFieldsFor(record.categoryId).map((field) => [field.key, field]));

  for (const [key, value] of Object.entries(record.attributes ?? {})) {
    const field = fieldsByKey.get(key);
    const formField = field ? listingAttributeFormField(field.key) : null;
    if (!field || !formField) continue;
    if (field.input === 'multi-select') {
      const allowed = new Set((field.options ?? []).map((option) => option.value));
      if (
        Array.isArray(value) &&
        (field.maxValues === undefined || value.length <= field.maxValues) &&
        value.every((entry) => allowed.has(entry))
      ) {
        (formValues as Record<string, string | string[]>)[formField] = value;
      }
      continue;
    }
    if (typeof value !== 'string') continue;
    if (field.input === 'select') {
      const allowed = new Set((field.options ?? []).map((option) => option.value));
      if (allowed.has(value)) {
        (formValues as Record<string, string | string[]>)[formField] = value;
      }
      continue;
    }
    (formValues as Record<string, string | string[]>)[formField] = value;
  }

  return formValues;
}

export function describeMediaFailure(reason: Extract<PrepareListingMediaResult, { ok: false }>['reason']): string {
  switch (reason) {
    case 'no-photos':
      return 'Add at least one photo.';
    case 'decode-failed':
      return 'A photo could not be processed. Remove it and try another file.';
  }
}

export async function uploadListingMedia(
  uploads: Array<{ record: ListingMediaRecord; bytes: Uint8Array }>,
): Promise<void> {
  for (const upload of uploads) {
    await CommerceController.commitCreateMedia(upload.record.id, upload.bytes);
  }
}

async function readShippingThresholdsAvailableForSubmit(): Promise<boolean> {
  try {
    return (await CommerceController.fetchShippingThresholdsAvailable()) === true;
  } catch {
    return false;
  }
}

/**
 * The listing's shipping members for the studio's choice. A profile listing
 * reads the profile now, so the legacy option it carries matches the profile
 * a buyer is quoted against; a profile that cannot be read refuses the save.
 */
export async function resolveListingShipping(
  ownerPubky: string,
  data: CreateMarketplaceListingData,
  storedZones: readonly ShippingZone[] = [],
  storedProfileId?: string,
): Promise<ReturnType<typeof buildListingShipping>> {
  if (!fulfillmentRequiresShipping(data.fulfillment)) {
    return { ok: true, fields: { shippingOptions: [], shippingProfileId: undefined, shippingZones: undefined } };
  }
  let profile: Awaited<ReturnType<typeof CommerceController.fetchShippingProfile>> = null;
  if (data.shippingMode === 'profile') {
    try {
      profile = await CommerceController.fetchShippingProfile(ownerPubky, data.shippingProfileId);
    } catch {
      profile = null;
    }
  }
  const needsThresholdCheck =
    (data.shippingMode === 'custom' && hasThresholdShippingRate(data.shippingZoneValues)) ||
    (data.shippingMode === 'profile' &&
      profile !== null &&
      profile.record.profileId === data.shippingProfileId &&
      hasThresholdShippingRate(profile.record.zones) &&
      storedProfileId !== profile.record.profileId);
  const shippingThresholdsAvailable = needsThresholdCheck ? await readShippingThresholdsAvailableForSubmit() : true;
  return buildListingShipping(data, profile, storedZones, { shippingThresholdsAvailable, storedProfileId });
}

function buildListingRecord(
  ownerPubky: string,
  data: CreateMarketplaceListingData,
  media: ListingMediaRecord[],
  listingId: string,
  shipping: ListingShippingRecordFields,
): CommerceListingRecord {
  const now = new Date();
  const asset = assetForListingCurrency(data.currency);
  const unitPrice = amountInputToMoney(data.price, asset);
  const sale: CommerceListingRecord['sale'] =
    data.saleFormat === 'auction'
      ? {
          format: 'auction',
          startingPrice: unitPrice,
          minimumIncrement: { ...unitPrice, amountMinor: Math.max(100, Math.round(unitPrice.amountMinor * 0.05)) },
          startsAt: now.toISOString(),
          endsAt: new Date(
            now.getTime() +
              resolveAuctionDurationMinutes(data.auctionDurationMinutes, getAuctionDurationsMinutes()) * 60_000,
          ).toISOString(),
          antiSnipingWindowSeconds: 120,
          antiSnipingExtensionSeconds: 120,
        }
      : {
          format: 'fixed_price',
          unitPrice,
          acceptsOffers: true,
        };
  const requiresShipping = fulfillmentRequiresShipping(data.fulfillment);
  const returnWindowDays = data.returnDays === 'none' ? undefined : Number(data.returnDays);

  return commerceListingRecordSchema.parse({
    schemaVersion: COMMERCE_CONTRACT_VERSION,
    recordType: 'listing',
    ownerPubky,
    revision: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    listingId,
    state: 'active',
    title: data.title,
    description: data.description,
    taxonomyVersion: COMMERCE_TAXONOMY_VERSION,
    categoryId: data.categoryId || SOLO_SHOP_DEFAULT_CATEGORY_ID,
    attributes: listingAttributesFromFormData(data),
    condition: data.condition,
    tags: deriveTags(data.title),
    location: {
      countryCode: publishedCountryCode(data.countryCode),
      region: data.region || undefined,
    },
    media,
    variants: buildListingVariants(data, media),
    sale,
    fulfillmentMethods: fulfillmentMethodsFromForm(data.fulfillment),
    package: requiresShipping ? buildPackageRecord(data) : undefined,
    shippingOptions: requiresShipping ? shipping.shippingOptions : [],
    shippingProfileId: requiresShipping ? shipping.shippingProfileId : undefined,
    shippingZones: requiresShipping ? shipping.shippingZones : undefined,
    returnPolicy: {
      acceptsReturns: returnWindowDays !== undefined,
      returnWindowDays,
      buyerPaysReturnShipping: true,
    },
    adultOnly: false,
  });
}

/**
 * The structured item specifics for the chosen category: only the keys the
 * category's attribute set defines, only non-empty values. Returns
 * `undefined` when nothing was filled in, so the record omits the field
 * instead of publishing an empty object.
 */
export function listingAttributesFromFormData(
  data: CreateMarketplaceListingData,
): Record<string, string | string[]> | undefined {
  const attributes: Record<string, string | string[]> = {};
  for (const field of commerceAttributeFieldsFor(data.categoryId)) {
    const formField = listingAttributeFormField(field.key);
    if (!formField) continue;
    const value = data[formField];
    if (Array.isArray(value)) {
      if (value.length > 0) attributes[field.key] = value;
    } else if (value !== '') {
      attributes[field.key] = value;
    }
  }
  return Object.keys(attributes).length > 0 ? attributes : undefined;
}

/** The canonical package record: entered units converted to exact integer millimeters/grams. */
export function buildPackageRecord(
  data: Pick<
    CreateMarketplaceListingData,
    'measurementSystem' | 'packageWeight' | 'packageLength' | 'packageWidth' | 'packageHeight'
  >,
): { weightGrams: number; lengthMillimeters: number; widthMillimeters: number; heightMillimeters: number } {
  const system = data.measurementSystem;
  return {
    weightGrams: gramsFromWeightInput(Number(data.packageWeight), system),
    lengthMillimeters: millimetersFromDimensionInput(Number(data.packageLength), system),
    widthMillimeters: millimetersFromDimensionInput(Number(data.packageWidth), system),
    heightMillimeters: millimetersFromDimensionInput(Number(data.packageHeight), system),
  };
}

export function buildListingVariants(
  data: Pick<CreateMarketplaceListingData, 'variants' | 'currency'>,
  media: ListingMediaRecord[],
): Array<Record<string, unknown>> {
  const asset: CommerceAsset = assetForListingCurrency(data.currency);
  return data.variants.map((variant, index) => ({
    id: `variant_${index + 1}`,
    sku: variant.sku || undefined,
    options: Object.fromEntries(
      [
        ['size', variant.size],
        ['color', variant.color],
        ['style', variant.style],
      ].filter((entry) => entry[1]),
    ),
    priceOverride: variant.priceOverride ? amountInputToMoney(variant.priceOverride, asset) : undefined,
    quantity: variant.unlimited ? COMMERCE_LISTING_MAX_QUANTITY : Number(variant.quantity),
    mediaIds: media.map(({ id }) => id),
    enabled: true,
  }));
}

export function deriveTags(title: string): string[] {
  return [
    ...new Set(
      title
        .toLocaleLowerCase('en-US')
        .split(/[^a-z0-9]+/)
        .filter((part) => part.length >= 3),
    ),
  ].slice(0, 5);
}
