'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLocale, useTranslations } from 'next-intl';
import { getCommerceAdapterMode, isDurableCommerceMode, sellsLocksItems } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { type PendingDeliveryKeyChange, useDeliveryKeyGate } from '@/hooks/useDeliveryKeyGate/useDeliveryKeyGate';
import { checkDestinationCountry } from '@/hooks/useMarketplaceSellerShipsTo/useMarketplaceSellerShipsTo';
import { extractCheckoutOrderIds } from '@/libs/commerce/checkout-phase';
import {
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceDropRefusalMessage,
  marketplaceRegionRefusalMessage,
} from '@/libs/commerce/failure-messages';
import {
  buildMarketplaceCheckoutAggregateId,
  buildMarketplaceListingAggregateId,
  isListingDeletedResponse,
  isMarketplaceRevisionConflict,
} from '@/libs/commerce/transaction-commands';
import { VARIANT_REFUSAL_COPY, variantRefusalMessage } from '@/libs/commerce/variant-refusals';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { getRegionPolicy } from '@/libs/runtime-config/runtime-config';
import type { CommerceDeliveryAddressModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

export interface UseMarketplaceDropClaimResult {
  /** Saved addresses in picker order (default first); the claim uses the first. */
  addresses: CommerceDeliveryAddressModelSchema[];
  claimAddress: CommerceDeliveryAddressModelSchema | null;
  /** The listing currently submitting; claims are serialized, never parallel. */
  submittingListingId: string | null;
  /** Listings this session claimed successfully (composite `seller:listingId`). */
  claimedListingIds: ReadonlySet<string>;
  /** Payment deadlines keyed by the claimed seller/listing composite id. */
  claimDeadlines?: ReadonlyMap<string, string>;
  /** Checkout row ids keyed by the claimed seller/listing composite id. */
  claimedOrderIds?: ReadonlyMap<string, string>;
  /**
   * The last claim refusal, mapped to client-owned static copy.
   */
  failure: string | null;
  needsSession: boolean;
  sessionError: string | null;
  /** A seller key change the buyer must confirm before the claim continues. */
  pendingKeyChange: PendingDeliveryKeyChange | null;
  decideKeyChange: (accepted: boolean) => void;
  claim: (
    listingOwnerPubky: string,
    listingId: string,
    remainingAllowance: number | null,
    /** The size to claim on a per-size listing; none is ever chosen for the buyer. */
    variantId?: string,
  ) => Promise<boolean>;
}

/**
 * The FCFS claim (drops design, "At T-0"): one unit of one listing per
 * checkout (the v1 rule), through the EXACT existing checkout path —
 * projection read (with the one-sync listing heal), `checkout.create` with
 * quantity 1, the buyer's saved delivery address, optimistic `submitting`
 * state, then the authoritative result. No queue UI of any kind exists:
 * the service answers reserved or refused, and a refusal renders static
 * client-owned copy.
 */
export function useMarketplaceDropClaim(onClaimed?: () => void | Promise<void>): UseMarketplaceDropClaimResult {
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useMarketplaceDropClaim');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  // Connecting a session replaces this store object; the session-required
  // affordance clears without a failed claim attempt.
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [submittingListingId, setSubmittingListingId] = useState<string | null>(null);
  const [claimedListingIds, setClaimedListingIds] = useState<ReadonlySet<string>>(new Set());
  const [claimDeadlines, setClaimDeadlines] = useState<ReadonlyMap<string, string>>(new Map());
  const [claimedOrderIds, setClaimedOrderIds] = useState<ReadonlyMap<string, string>>(new Map());
  const [failure, setFailure] = useState<string | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const { resolveKeys, pendingChange: pendingKeyChange, decide: decideKeyChange } = useDeliveryKeyGate();

  const addresses = useLiveQuery(
    async () => {
      if (!currentUserPubky) return [];
      return await CommerceController.getDeliveryAddresses();
    },
    [currentUserPubky],
    [] as CommerceDeliveryAddressModelSchema[],
  );
  const claimAddress = addresses[0] ?? null;

  useEffect(() => {
    if (!marketplaceSession) return;
    setNeedsSession(false);
    setSessionError(null);
  }, [marketplaceSession]);

  const claim = async (
    listingOwnerPubky: string,
    listingId: string,
    remainingAllowance: number | null,
    variantId?: string,
  ): Promise<boolean> => {
    if (submittingListingId !== null) return false;
    if (currentUserPubky === listingOwnerPubky) {
      setFailure('You cannot claim from your own drop');
      return false;
    }
    if (remainingAllowance === 0) {
      setFailure(MARKETPLACE_FAILURE_MESSAGES.claimRefusal);
      return false;
    }
    if (!claimAddress) {
      setFailure(MARKETPLACE_FAILURE_MESSAGES.claimAddress);
      return false;
    }
    const compositeId = `${listingOwnerPubky}:${listingId}`;
    setSubmittingListingId(compositeId);
    setFailure(null);
    try {
      if (!sellsLocksItems(getCommerceAdapterMode())) {
        const listing = await CommerceController.getOrFetchListingIfFound(listingOwnerPubky, listingId);
        if (listing?.digitalLock !== undefined) {
          setFailure(productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn'));
          return false;
        }
      }
      let projection = await CommerceController.getMarketplaceListingProjection(listingOwnerPubky, listingId);
      let removed = false;
      if (!projection && isDurableCommerceMode(getCommerceAdapterMode())) {
        ({ projection, removed } = await syncThenReread(listingOwnerPubky, listingId));
      }
      if (!projection) {
        setFailure(
          removed ? MARKETPLACE_FAILURE_MESSAGES.listingRemoved : MARKETPLACE_FAILURE_MESSAGES.claimListingUnavailable,
        );
        return false;
      }
      const offeredSizes = projection.variants ?? [];
      if (offeredSizes.length > 1 && !variantId) {
        setFailure(VARIANT_REFUSAL_COPY.variant_required);
        return false;
      }
      if (variantId && offeredSizes.some((size) => size.variantId === variantId && size.soldOut)) {
        setFailure(VARIANT_REFUSAL_COPY.variant_sold_out);
        return false;
      }
      const commandId = crypto.randomUUID();
      const address = {
        name: claimAddress.name,
        line1: claimAddress.line1,
        line2: claimAddress.line2,
        city: claimAddress.city,
        region: claimAddress.region,
        postalCode: claimAddress.postal_code,
        countryCode: claimAddress.country_code.toUpperCase(),
      };
      const regionRulesOn = !getRegionPolicy().allOpen;
      const destinationError = await checkDestinationCountry(address.countryCode, [listingOwnerPubky]);
      if (destinationError) {
        setFailure(destinationError);
        return false;
      }
      const gate = await resolveKeys([listingOwnerPubky]);
      if (!gate.ok) {
        if (gate.blocked) setFailure(gate.blocked.message);
        return false;
      }
      const key = gate.keys.get(listingOwnerPubky);
      const addressFields = key
        ? {
            deliveryAddressEnvelopes: await CommerceController.sealDeliveryAddressForCheckout({
              checkoutCommandId: commandId,
              address,
              keys: new Map([[listingOwnerPubky, key]]),
            }),
          }
        : { deliveryAddress: address };
      const response = await CommerceController.executeMarketplaceCommand({
        version: 1,
        commandId,
        aggregateId: buildMarketplaceCheckoutAggregateId(commandId),
        expectedRevision: 0,
        issuedAt: new Date().toISOString(),
        kind: 'checkout.create',
        payload: {
          lines: [
            {
              listingAggregateId: projection.aggregateId,
              expectedRevision: projection.serverRevision,
              quantity: 1,
              ...(variantId ? { variantId } : {}),
            },
          ],
          ...addressFields,
          ...(regionRulesOn && /^[A-Z]{2}$/.test(address.countryCode) ? { buyerCountry: address.countryCode } : {}),
        },
      });
      if (!response.ok) {
        await Promise.resolve(onClaimed?.()).catch(() => {});
        // The service's refusal is classified by stable code and message;
        // arbitrary wire text never reaches rendered state.
        setFailure(
          isMarketplaceRevisionConflict(response)
            ? 'The listing changed while you were claiming. Refresh and try again.'
            : (variantRefusalMessage(response.error) ??
                marketplaceRegionRefusalMessage(response.error) ??
                marketplaceDropRefusalMessage(response.error.code, response.error.message) ??
                MARKETPLACE_FAILURE_MESSAGES.claimRefusal),
        );
        return false;
      }
      setClaimedListingIds((current) => new Set(current).add(compositeId));
      const createdIds = extractCheckoutOrderIds(response.result);
      if (createdIds[0]) {
        setClaimedOrderIds((current) => new Map(current).set(compositeId, createdIds[0]));
      }
      const responseDeadline = readHoldExpiresAt(response.result);
      const projectionDeadline =
        responseDeadline ?? (await readClaimedOrderDeadline(projection.aggregateId)).holdExpiresAt;
      if (projectionDeadline) {
        setClaimDeadlines((current) => new Map(current).set(compositeId, projectionDeadline));
      }
      toast({
        title: ui('claimed'),
        description: responseDeadline
          ? ui('reservedWhileYouPayContinueCheckoutByValue1', {
              value1: new Date(responseDeadline).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
            })
          : ui('reservedContinueCheckoutToPay'),
      });
      await Promise.resolve(onClaimed?.()).catch(() => {});
      return true;
    } catch (claimError) {
      await Promise.resolve(onClaimed?.()).catch(() => {});
      if (isMarketplaceSessionRequiredError(claimError)) {
        setNeedsSession(true);
        setSessionError(MARKETPLACE_FAILURE_MESSAGES.session);
        return false;
      }
      setFailure(MARKETPLACE_FAILURE_MESSAGES.claim);
      return false;
    } finally {
      setSubmittingListingId(null);
    }
  };

  return {
    addresses,
    claimAddress,
    submittingListingId,
    claimedListingIds,
    claimDeadlines,
    claimedOrderIds,
    failure,
    needsSession,
    sessionError,
    pendingKeyChange,
    decideKeyChange,
    claim,
  };
}

function readHoldExpiresAt(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const record = result as Record<string, unknown>;
  for (const key of ['hold_expires_at', 'holdExpiresAt']) {
    if (typeof record[key] === 'string') return record[key];
  }
  for (const value of Object.values(record)) {
    const nested = readHoldExpiresAt(value);
    if (nested) return nested;
  }
  return null;
}

async function readClaimedOrderDeadline(listingAggregateId: string): Promise<{ holdExpiresAt: string | null }> {
  const getOrders = CommerceController.getMarketplaceOrders;
  if (typeof getOrders !== 'function') return { holdExpiresAt: null };
  try {
    const orders = await getOrders();
    const order = orders.find(
      (candidate) =>
        candidate.state === 'pending_payment' &&
        candidate.lines.some((line) => line.listingAggregateId === listingAggregateId),
    );
    return { holdExpiresAt: order?.holdExpiresAt ?? null };
  } catch {
    return { holdExpiresAt: null };
  }
}

/**
 * One `listing.sync` attempt followed by one projection re-read — the same
 * buyer-side heal the cart checkout uses for a listing published before
 * durable-mode registration existed. A sync that reports the seller deleted
 * the listing sets `removed` so the caller can say so.
 */
async function syncThenReread(sellerPubky: string, listingId: string) {
  try {
    const response = await CommerceController.syncListingRegistration(sellerPubky, listingId);
    if (!response.ok) return { projection: null, removed: false };
    if (isListingDeletedResponse(response, buildMarketplaceListingAggregateId(sellerPubky, listingId))) {
      return { projection: null, removed: true };
    }
    return {
      projection: await CommerceController.getMarketplaceListingProjection(sellerPubky, listingId),
      removed: false,
    };
  } catch {
    return { projection: null, removed: false };
  }
}
