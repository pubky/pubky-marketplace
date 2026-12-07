'use client';

import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslations } from 'next-intl';
import { type FieldErrors, useForm, type UseFormReturn, useWatch } from 'react-hook-form';
import type { ZodError } from 'zod';
import { COMMERCE_CONTRACT_VERSION, getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { isAuctionSaleEnded } from '@/libs/commerce/auction-phase';
import { type CommerceDropRecord, commerceDropRecordSchema } from '@/libs/commerce/marketplace-records';
import { AuthErrorCode } from '@/libs/error/error.codes';
import { ErrorService } from '@/libs/error/error.types';
import { toAppError } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import type { CommerceListingModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import { rememberOwnDrop } from './drop-index';
import {
  DROP_MAX_TEASER_MEDIA,
  type DropPublishStatus,
  type DropStudioData,
  dropStudioDefaults,
  type DropStudioListingRegistration,
  dropStudioSchema,
} from './useDropStudio.types';

export interface UseDropStudioResult {
  form: UseFormReturn<DropStudioData>;
  /** The seller's own ACTIVE listings — the only ones a drop may bundle. */
  listings: CommerceListingModelSchema[];
  /** Whether the canonical seller catalog is loading, loaded, or unreadable. */
  catalog: 'loading' | 'loaded' | 'unavailable';
  /** Re-runs the owner-scoped local-first catalog read. */
  retryCatalog: () => void;
  /** Whether drops can operate at all (durable transaction service only). */
  isDurable: boolean;
  /** Registration state per SELECTED listing id (transaction-service truth). */
  registration: Record<string, DropStudioListingRegistration>;
  /** Self-heal one listing: `ensureListingRegistered`, then `listing.sync`, then re-read. */
  registerListing: (listingId: string) => Promise<void>;
  publishStatus: DropPublishStatus;
  /** Localized form, record or homeserver failures for the publish flow. */
  publishErrors: string[];
  /** The published drop's id once the record PUT succeeded (two-truth: sync may still be pending/failed). */
  publishedDropId: string | null;
  publish: () => Promise<void>;
  /** Re-runs ONLY the service registration after a record-ok / sync-failed publish. */
  retrySync: () => Promise<void>;
}

export function useDropStudio(): UseDropStudioResult {
  const ui = useTranslations('useDropStudio');
  const home = useTranslations('DropStudioHome');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isDurable = isDurableCommerceMode(getCommerceAdapterMode());
  const [catalog, setCatalog] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const localListings = useLiveQuery(
    () => (currentUserPubky ? CommerceController.getListingsBySeller(currentUserPubky) : []),
    [currentUserPubky],
  );
  const listings = (localListings ?? []).filter(
    ({ state, record }) => state === 'active' && !isAuctionSaleEnded(record.sale),
  );

  useEffect(() => {
    let active = true;
    if (!currentUserPubky) {
      setCatalog('loaded');
      return;
    }
    setCatalog('loading');
    void CommerceController.refreshListingsBySeller(currentUserPubky).then(
      () => {
        if (!active) return;
        setCatalog('loaded');
      },
      () => {
        if (active) setCatalog('unavailable');
      },
    );
    return () => {
      active = false;
    };
  }, [catalogRefresh, currentUserPubky]);

  const form = useForm<DropStudioData>({
    resolver: useLocalizedFormResolver(dropStudioSchema),
    defaultValues: dropStudioDefaults,
    mode: 'onBlur',
    reValidateMode: 'onBlur',
  });
  const selectedListingIds = useWatch({ control: form.control, name: 'listingIds' });

  const [registration, setRegistration] = useState<Record<string, DropStudioListingRegistration>>({});
  const checkedIdsRef = useRef(new Set<string>());

  // One bounded projection read per newly selected listing (≤20 selectable):
  // registration is transaction-service truth, so it is only knowable — and
  // only required — in durable mode.
  useEffect(() => {
    if (!isDurable || !currentUserPubky) return;
    for (const listingId of selectedListingIds) {
      if (checkedIdsRef.current.has(listingId)) continue;
      checkedIdsRef.current.add(listingId);
      setRegistration((previous) => ({ ...previous, [listingId]: 'checking' }));
      void CommerceController.getMarketplaceListingProjection(currentUserPubky, listingId).then(
        (projection) => {
          setRegistration((previous) => ({ ...previous, [listingId]: projection ? 'registered' : 'unregistered' }));
        },
        () => {
          setRegistration((previous) => ({ ...previous, [listingId]: 'unknown' }));
        },
      );
    }
  }, [selectedListingIds, isDurable, currentUserPubky]);

  const registerListing = async (listingId: string): Promise<void> => {
    if (!currentUserPubky) return;
    const listing = listings.find((row) => row.listing_id === listingId);
    if (!listing) return;
    setRegistration((previous) => ({ ...previous, [listingId]: 'checking' }));
    try {
      // Seller-side heal first (idempotent), then the any-actor `listing.sync`
      // in case the service must fetch the canonical record itself.
      await CommerceController.ensureListingRegistered(listing.record).catch(() => {});
      let projection = await CommerceController.getMarketplaceListingProjection(currentUserPubky, listingId);
      if (!projection) {
        const response = await CommerceController.syncListingRegistration(currentUserPubky, listingId);
        if (response.ok) {
          projection = await CommerceController.getMarketplaceListingProjection(currentUserPubky, listingId);
        }
      }
      setRegistration((previous) => ({ ...previous, [listingId]: projection ? 'registered' : 'unregistered' }));
    } catch {
      setRegistration((previous) => ({ ...previous, [listingId]: 'unknown' }));
      toast({ variant: 'error', description: ui('couldNotRegisterThisListingWithTheTransaction') });
    }
  };

  const [publishStatus, setPublishStatus] = useState<DropPublishStatus>({ record: 'idle', sync: 'idle' });
  const [publishErrors, setPublishErrors] = useState<string[]>([]);
  const [publishedDropId, setPublishedDropId] = useState<string | null>(null);

  const runSync = async (owner: string, dropId: string): Promise<void> => {
    setPublishStatus((previous) => ({ ...previous, sync: 'syncing' }));
    try {
      const response = await CommerceController.syncDropRegistration(owner, dropId);
      setPublishStatus((previous) => ({ ...previous, sync: response.ok ? 'ok' : 'failed' }));
      if (!response.ok) {
        toast({ variant: 'error', description: ui('theRecordIsOnYourHomeserverButService') });
      }
    } catch {
      setPublishStatus((previous) => ({ ...previous, sync: 'failed' }));
      toast({ variant: 'error', description: ui('theRecordIsOnYourHomeserverButService') });
    }
  };

  const publish = async (): Promise<void> => {
    if (!currentUserPubky || !isDurable) return;
    setPublishStatus({ record: 'idle', sync: 'idle' });
    setPublishErrors([]);
    await form.handleSubmit(
      async (data) => {
        const built = buildDropRecord(currentUserPubky, data, listings);
        if (!built.ok) {
          Logger.warn('[useDropStudio] Drop record failed contract validation', {
            issues: built.issues.map(({ code, path, message }) => ({ code, path, message })),
          });
          const listingIssue = built.issues.some(({ path }) => path[0] === 'listingIds' || path[0] === 'media');
          setPublishErrors([ui(listingIssue ? 'checkDropListings' : 'prepareFailed')]);
          return;
        }
        setPublishStatus({ record: 'publishing', sync: 'idle' });
        try {
          await CommerceController.publishDrop(built.record);
        } catch (publishError) {
          setPublishStatus({ record: 'failed', sync: 'idle' });
          const error = toAppError(publishError, ErrorService.Homeserver, 'publishDrop');
          if (
            error.code === AuthErrorCode.UNAUTHORIZED ||
            error.code === AuthErrorCode.SESSION_EXPIRED ||
            error.context?.statusCode === 401
          ) {
            setPublishErrors([home('signInToComposeAndRunDrops')]);
          } else if (error.code === AuthErrorCode.FORBIDDEN && error.operation === 'assertCanSellHere') {
            setPublishErrors([ui('onlyStoreSeller')]);
          } else {
            setPublishErrors([ui('publishFailed')]);
          }
          return;
        }
        // The record is now a fact on the homeserver — remember it for the
        // device-local drops index regardless of how registration goes.
        rememberOwnDrop(currentUserPubky, built.record.dropId);
        setPublishedDropId(built.record.dropId);
        setPublishStatus({ record: 'ok', sync: 'idle' });
        toast({ title: ui('dropRecordPublished'), description: ui('theSellerSignedAnnouncementIsOnYourHomeserver') });
        await runSync(currentUserPubky, built.record.dropId);
      },
      (errors) => {
        const messages = collectDropFormErrors(errors);
        setPublishErrors(messages);
        focusDropStudioField(Object.keys(errors)[0]);
      },
    )();
  };

  const retrySync = async (): Promise<void> => {
    if (!currentUserPubky || !publishedDropId) return;
    await runSync(currentUserPubky, publishedDropId);
  };

  return {
    form,
    listings,
    catalog,
    retryCatalog: () => setCatalogRefresh((previous) => previous + 1),
    isDurable,
    registration,
    registerListing,
    publishStatus,
    publishErrors,
    publishedDropId,
    publish,
    retrySync,
  };
}

function collectDropFormErrors(errors: FieldErrors<DropStudioData>): string[] {
  return Object.values(errors)
    .map((error) => (typeof error?.message === 'string' ? error.message : null))
    .filter((message): message is string => message !== null);
}

function focusDropStudioField(fieldName: string | undefined): void {
  if (!fieldName) return;
  const control = document.getElementById(fieldName) ?? document.getElementById(`drop-${fieldName}`);
  if (!control) return;
  control.scrollIntoView({ block: 'center' });
  if (control instanceof HTMLElement) control.focus();
}

type BuildDropRecordResult = { ok: true; record: CommerceDropRecord } | { ok: false; issues: ZodError['issues'] };

/**
 * Builds the canonical drop record from validated form data and parses it
 * through the SAME contract schema reads use — any violation comes back as
 * structured issues before the PUT. Teaser media is the
 * first image of each bundled listing (selection order, capped at the
 * record's 10-asset bound): drops announce existing listings, so their own
 * photography is the honest teaser without a second upload pipeline.
 */
export function buildDropRecord(
  ownerPubky: string,
  data: DropStudioData,
  listings: CommerceListingModelSchema[],
): BuildDropRecordResult {
  const now = new Date().toISOString();
  const media = data.listingIds
    .map((listingId) => listings.find((row) => row.listing_id === listingId))
    .flatMap((listing) => {
      const firstImage = listing?.record.media.find((asset) => asset.type === 'image');
      return firstImage ? [firstImage.url] : [];
    })
    .filter((url, index, urls) => urls.indexOf(url) === index)
    .slice(0, DROP_MAX_TEASER_MEDIA);

  const parsed = commerceDropRecordSchema.safeParse({
    schemaVersion: COMMERCE_CONTRACT_VERSION,
    recordType: 'drop',
    ownerPubky,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    dropId: crypto.randomUUID().replaceAll('-', ''),
    title: data.title,
    description: data.description,
    media,
    format: 'fcfs',
    startsAt: new Date(data.startsAtLocal).toISOString(),
    ...(data.endsAtLocal !== '' ? { endsAt: new Date(data.endsAtLocal).toISOString() } : {}),
    listingIds: data.listingIds,
    totalQuantity: Number(data.totalQuantity),
    perBuyerLimit: Number(data.perBuyerLimit),
    stockDisplay: data.stockDisplay,
  });
  if (parsed.success) return { ok: true, record: parsed.data };
  return { ok: false, issues: parsed.error.issues };
}
