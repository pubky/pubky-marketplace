'use client';

import { type ChangeEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { COMMERCE_CONTRACT_VERSION } from '@/config/commerce';
import { IMAGE_MAX_RAW_SIZE } from '@/config/images';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useClientRegion } from '@/hooks/useClientRegion/useClientRegion';
import { useMarketplaceMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { evaluateShopCountryChange } from '@/libs/commerce/commerce-availability';
import { marketplaceErrorCode, marketplaceFailureMessage } from '@/libs/commerce/failure-messages';
import type { CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { SELLING_BLOCKED_COUNTRY_MESSAGE } from '@/libs/commerce/region-modes';
import { isAssignedCountryCode, publishedCountryCode } from '@/libs/commerce/ships-to';
import { hasHttpStatus, isHomeserverWriteScopeError } from '@/libs/error/error.utils';
import { stripImageMetadata } from '@/libs/image/stripImageMetadata';
import { getRegionPolicy } from '@/libs/runtime-config/runtime-config';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import {
  type MarketplaceShopSettingsData,
  marketplaceShopSettingsDefaults,
  marketplaceShopSettingsSchema,
  shipsToCountriesFromField,
  termDaysFromField,
} from './useMarketplaceShopSettings.types';

/**
 * When a private seller last confirmed their status: now when they declare it for the first time
 * or tick the confirmation, the earlier stamp when nothing changed, and nothing for a business.
 */
export function sellerStatusConfirmedAtToPublish(input: {
  status: string;
  confirmed: boolean;
  previousStatus: string | undefined;
  previousConfirmedAt: string | undefined;
  now: string;
}): string | undefined {
  if (input.status !== 'private') return undefined;
  if (input.confirmed || input.previousStatus !== 'private') return input.now;
  return input.previousConfirmedAt;
}

function normalizeCountryCode(code: string | null | undefined): string {
  return publishedCountryCode(code ?? '');
}

export type ShopImageSlotError = 'invalid-type' | 'too-large';

/**
 * One shop image (avatar or banner) in the settings form. Mirrors the sell
 * studio's media manager, reduced to a single image: an already-published
 * homeserver file, a freshly picked file awaiting upload, or nothing.
 */
type ShopImageSlotState =
  | { kind: 'empty' }
  | { kind: 'existing'; url: string }
  | { kind: 'pending'; file: File; previewUrl: string };

export interface ShopImageSlot {
  /** Browser-loadable preview: object URL for a picked file, resolved homeserver URL for a published one. */
  previewUrl: string | null;
  hasImage: boolean;
  error: ShopImageSlotError | null;
  inputRef: RefObject<HTMLInputElement | null>;
  choose: () => void;
  onInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Clears the slot; saving afterwards publishes the shop record without this field. */
  remove: () => void;
}

interface ShopImageSlotInternal {
  slot: ShopImageSlot;
  /** Hydrates the slot from the published record (undefined clears it). */
  setExisting: (url: string | undefined) => void;
  /** Loads the slot from the saved record and remembers that image as the saved one. */
  hydrate: (url: string | undefined) => void;
  /** The shop record with this image (or none) was saved: it is now what unsaved edits are measured against. */
  markSaved: (url: string | undefined) => void;
  /** A picked file, or a removal, is waiting to be saved. */
  isDirty: boolean;
  /**
   * Returns the marketplace media URI to publish in the shop record: uploads
   * a picked file (sanitized, content-addressed on the owner's homeserver),
   * passes an already-published URL through, and yields undefined for an
   * empty slot. Throws when sanitizing or uploading fails.
   */
  resolveForPublish: () => Promise<string | undefined>;
}

function useShopImageSlot(maxSize: number): ShopImageSlotInternal {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [state, setState] = useState<ShopImageSlotState>({ kind: 'empty' });
  const [error, setError] = useState<ShopImageSlotError | null>(null);
  const [savedUrl, setSavedUrl] = useState<string | undefined>(undefined);
  const existingPreviewUrl = useMarketplaceMediaUrl(state.kind === 'existing' ? state.url : null);
  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(
    () => () => {
      if (stateRef.current.kind === 'pending') URL.revokeObjectURL(stateRef.current.previewUrl);
    },
    [],
  );

  const replaceState = useCallback((next: ShopImageSlotState) => {
    setState((current) => {
      if (current.kind === 'pending') URL.revokeObjectURL(current.previewUrl);
      return next;
    });
  }, []);

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (event.target) event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('invalid-type');
      return;
    }
    if (file.size > maxSize) {
      setError('too-large');
      return;
    }
    setError(null);
    replaceState({ kind: 'pending', file, previewUrl: URL.createObjectURL(file) });
  };

  const remove = () => {
    setError(null);
    replaceState({ kind: 'empty' });
  };

  const setExisting = useCallback(
    (url: string | undefined) => {
      setError(null);
      replaceState(url ? { kind: 'existing', url } : { kind: 'empty' });
    },
    [replaceState],
  );

  const hydrate = useCallback(
    (url: string | undefined) => {
      setExisting(url);
      setSavedUrl(url);
    },
    [setExisting],
  );

  const isDirty =
    state.kind === 'pending' || (state.kind === 'existing' ? state.url !== savedUrl : savedUrl !== undefined);

  const resolveForPublish = async (): Promise<string | undefined> => {
    const current = stateRef.current;
    if (current.kind === 'empty') return undefined;
    if (current.kind === 'existing') return current.url;

    const sanitized = await stripImageMetadata(current.file);
    const bytes = new Uint8Array(await sanitized.arrayBuffer());
    const mediaId = crypto.randomUUID().replaceAll('-', '');
    const url = await CommerceController.commitCreateMedia(mediaId, bytes);
    // The bytes are on the homeserver now; keep the record URL so a retry of
    // a later failing step (or the next edit session) never re-uploads them.
    setExisting(url);
    return url;
  };

  return {
    slot: {
      previewUrl: state.kind === 'pending' ? state.previewUrl : state.kind === 'existing' ? existingPreviewUrl : null,
      hasImage: state.kind !== 'empty',
      error,
      inputRef,
      choose: () => inputRef.current?.click(),
      onInputChange,
      remove,
    },
    setExisting,
    hydrate,
    markSaved: setSavedUrl,
    isDirty,
    resolveForPublish,
  };
}

export function useMarketplaceShopSettings() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useMarketplaceShopSettings');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const [revision, setRevision] = useState(0);
  const [createdAt, setCreatedAt] = useState<string | null>(null);
  // The full fetched record, spread on save so members this form does not
  // edit — transactionService, and any field a newer writer added — survive
  // the read-modify-write (open-world records, social/v1 alignment).
  const [existingRecord, setExistingRecord] = useState<CommerceShopRecord | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const avatar = useShopImageSlot(IMAGE_MAX_RAW_SIZE);
  const banner = useShopImageSlot(IMAGE_MAX_RAW_SIZE);
  const form = useForm<MarketplaceShopSettingsData>({
    resolver: useLocalizedFormResolver(marketplaceShopSettingsSchema),
    defaultValues: marketplaceShopSettingsDefaults,
    mode: 'onChange',
  });
  const hydrateAvatar = avatar.hydrate;
  const hydrateBanner = banner.hydrate;

  useEffect(() => {
    if (!currentUserPubky) return;
    let active = true;
    setIsLoading(true);
    setLoadError(false);
    // Refresh published settings and their cache, preserving unpublished local
    // edits so a failed save can be retried without losing the seller's changes.
    CommerceController.refreshShop(currentUserPubky)
      .then((record) => (active ? hydrate(record) : undefined))
      .catch(async (error: unknown) => {
        const cached = await CommerceController.getShop(currentUserPubky).catch(() => null);
        if (!active) return;
        if (cached) hydrate(cached.record);
        // A failed read is not evidence of an absent shop. Cached settings
        // may still be displayed, but saving waits for a successful refresh.
        setLoadError(!hasHttpStatus(error, 404));
        setIsLoading(false);
      });

    function hydrate(record: CommerceShopRecord) {
      setExistingRecord(record);
      setRevision(record.revision);
      setCreatedAt(record.createdAt);
      hydrateAvatar(record.avatarUrl);
      hydrateBanner(record.bannerUrl);
      form.reset({
        name: record.name,
        bio: record.bio,
        countryCode: record.location.countryCode,
        region: record.location.region ?? '',
        shippingPolicy: record.shippingPolicy,
        shipsToCountries: record.shipsToCountries?.join(', ') ?? '',
        returnPolicy: record.returnPolicy,
        vacationMode: record.vacationMode,
        deliveryAssumeDays: record.deliveryAssumeDays?.toString() ?? '',
        autoCompleteDays: record.autoCompleteDays?.toString() ?? '',
        sellerStatus: record.sellerStatus ?? '',
        confirmPrivateStatus: false,
        confirmBitcoinPayments: record.bitcoinConfirmation === 'seller',
      });
      // A list another writer left unusable (["CHE"]) blocks checkout, so the
      // seller sees why straight away instead of on the next save.
      if (record.shipsToCountries?.length) void form.trigger('shipsToCountries');
      setIsLoading(false);
    }

    return () => {
      active = false;
    };
  }, [currentUserPubky, form, hydrateAvatar, hydrateBanner, loadAttempt]);

  const countryCode = useWatch({ control: form.control, name: 'countryCode' });
  const countryBlocked = getRegionPolicy().modeOf(countryCode) === 'blocked';
  const client = useClientRegion();
  const countryChange = evaluateShopCountryChange(getRegionPolicy(), client);
  const savedCountry = normalizeCountryCode(existingRecord?.location.countryCode);
  // A shop that already has a country keeps it while the visitor can't be shown to be outside the block. A saved
  // code that names no country (the field once took any two letters) counts as none: the field would refuse it,
  // so locking it would leave the seller unable to save anything.
  const countryLockedMessage =
    isAssignedCountryCode(savedCountry) && countryChange.status !== 'open' ? countryChange.message : null;

  const submit = async () => {
    if (!currentUserPubky || isLoading || loadError || isSaving) return false;
    let succeeded = false;
    setIsSaving(true);
    await form.handleSubmit(async (data) => {
      if (getRegionPolicy().modeOf(data.countryCode) === 'blocked') {
        form.setError('countryCode', { type: 'region', message: SELLING_BLOCKED_COUNTRY_MESSAGE });
        return;
      }
      if (countryLockedMessage !== null && normalizeCountryCode(data.countryCode) !== savedCountry) {
        form.setError('countryCode', { type: 'region', message: countryLockedMessage });
        return;
      }
      const now = new Date().toISOString();
      const isFirstSave = revision === 0;

      let avatarUrl: string | undefined;
      let bannerUrl: string | undefined;
      try {
        avatarUrl = await avatar.resolveForPublish();
      } catch (uploadError) {
        toast({
          variant: 'error',
          description: isHomeserverWriteScopeError(uploadError)
            ? productText('yourSessionNoLongerHasWriteAccessAnOlder')
            : marketplaceFailureMessage(
                marketplaceErrorCode(uploadError),
                'Could not upload the shop avatar image. Nothing was saved.',
              ),
        });
        return;
      }
      try {
        bannerUrl = await banner.resolveForPublish();
      } catch (uploadError) {
        toast({
          variant: 'error',
          description: isHomeserverWriteScopeError(uploadError)
            ? productText('yourSessionNoLongerHasWriteAccessAnOlder')
            : marketplaceFailureMessage(
                marketplaceErrorCode(uploadError),
                'Could not upload the shop banner image. Nothing was saved.',
              ),
        });
        return;
      }

      try {
        const sellerStatus: CommerceShopRecord['sellerStatus'] =
          data.sellerStatus === 'trader' ? 'trader' : data.sellerStatus === 'private' ? 'private' : undefined;
        await CommerceController.commitUpsertShop({
          // Unedited members of the fetched record survive the save verbatim.
          ...(existingRecord ?? {}),
          schemaVersion: COMMERCE_CONTRACT_VERSION,
          recordType: 'shop',
          ownerPubky: currentUserPubky,
          revision: revision + 1,
          createdAt: createdAt ?? now,
          updatedAt: now,
          name: data.name,
          bio: data.bio,
          location: { countryCode: publishedCountryCode(data.countryCode), region: data.region || undefined },
          avatarUrl,
          bannerUrl,
          shippingPolicy: data.shippingPolicy,
          returnPolicy: data.returnPolicy,
          vacationMode: data.vacationMode,
          // Cleared fields are published absent, which restores the service defaults.
          deliveryAssumeDays: termDaysFromField(data.deliveryAssumeDays),
          autoCompleteDays: termDaysFromField(data.autoCompleteDays),
          // Cleared is published absent: the shop ships anywhere again.
          shipsToCountries: shipsToCountriesFromField(data.shipsToCountries),
          sellerStatus,
          sellerStatusConfirmedAt: sellerStatusConfirmedAtToPublish({
            status: data.sellerStatus,
            confirmed: data.confirmPrivateStatus,
            previousStatus: existingRecord?.sellerStatus,
            previousConfirmedAt: existingRecord?.sellerStatusConfirmedAt,
            now,
          }),
          // Off is published absent, so the default applies again.
          bitcoinConfirmation: data.confirmBitcoinPayments ? 'seller' : undefined,
        });
        setRevision((current) => current + 1);
        setCreatedAt((current) => current ?? now);
        avatar.markSaved(avatarUrl);
        banner.markSaved(bannerUrl);
        form.reset(data);
        succeeded = true;
        toast(
          isFirstSave
            ? { title: ui('shopCreated'), description: ui('yourShopPageIsNowLiveForBuyers') }
            : { title: ui('shopSettingsSaved') },
        );
      } catch {
        toast({ variant: 'error', description: productText('couldNotSaveShopSettings') });
      }
    })();
    setIsSaving(false);
    return succeeded;
  };

  return {
    form,
    revision,
    isLoading,
    loadError,
    reload: () => setLoadAttempt((attempt) => attempt + 1),
    /** True while images upload and the record publishes; the form disables its controls. */
    isSaving,
    /** The seller has edits (form fields, a picked or removed image) that are not saved yet. */
    isDirty: form.formState.isDirty || avatar.isDirty || banner.isDirty,
    /** True once an owner-signed shop record exists (locally cached or just saved). */
    hasShop: revision > 0,
    /** The country typed in the form is in a blocked region, so selling from it is refused. */
    countryBlocked,
    /** The shop country can't be changed from where the visitor is (or is still being checked). */
    countryLocked: countryLockedMessage !== null,
    /** Why the country is locked, or null. */
    countryLockedMessage,
    avatar: avatar.slot,
    banner: banner.slot,
    submit,
  };
}
