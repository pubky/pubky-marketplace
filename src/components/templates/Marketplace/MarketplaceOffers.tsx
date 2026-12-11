'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { HandCoins } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingRoute } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { withBasePath } from '@/config/base-path';
import { CommerceController } from '@/controllers/commerce/commerce';
import { isMarketplaceAwardCheckoutEligible } from '@/core/services/marketplace/marketplace-projections';
import { useCommerceAvailability } from '@/hooks/useCommerceAvailability/useCommerceAvailability';
import { useMarketplaceCart } from '@/hooks/useMarketplaceCart/useMarketplaceCart';
import { useMarketplaceFirstMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useMarketplaceOffers } from '@/hooks/useMarketplaceOffers/useMarketplaceOffers';
import {
  getMarketplaceOfferRoute,
  getMarketplaceOrderRoute,
  readLegacyOfferFragment,
  readLinkedOfferId,
} from '@/libs/commerce/activity-links';
import { getMarketplaceOfferCheckoutRoute } from '@/libs/commerce/checkout-phase';
import { formatCommerceMoney } from '@/libs/commerce/format';
import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import { AMOUNT_EXAMPLES, amountInputExample, amountInputUnitLabel } from '@/libs/commerce/pricing';
import { takeDocumentFragment } from '@/libs/navigation/document-fragment';
import { formatDateTime } from '@/libs/utils/dateTime';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { CommerceBlockedNotice } from '@/molecules/Marketplace/CommerceBlockedNotice';
import { MarketplaceEmptyState } from '@/molecules/Marketplace/MarketplaceEmptyState';
import { MarketplaceProductSummary } from '@/molecules/Marketplace/MarketplaceProductSummary';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import type { MarketplaceOffer, MarketplaceOrder } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';

export function MarketplaceOffers() {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceOffers');
  const router = useRouter();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isLoggingOut = useAuthStore((state) => Boolean(state.isLoggingOut));
  const offers = useMarketplaceOffers();
  const cart = useMarketplaceCart();
  const commerce = useCommerceAvailability();
  const [convertedOrderStates, setConvertedOrderStates] = useState<Record<string, MarketplaceOrder['state']>>({});
  const [counteringState, setCounteringState] = useState<{
    owner: string | null;
    offer: MarketplaceOffer | null;
  }>({ owner: currentUserPubky, offer: null });
  const countering =
    Boolean(currentUserPubky) &&
    !isLoggingOut &&
    counteringState.owner === currentUserPubky &&
    counteringState.offer &&
    offers.offers.some((item) => item.id === counteringState.offer?.id)
      ? counteringState.offer
      : null;
  const setCountering = (next: MarketplaceOffer | null) => setCounteringState({ owner: currentUserPubky, offer: next });
  const { listings, isHydrating } = useOfferListings(offers.offers);
  const linkedOffer = useLinkedOffer(offers.isLoading);
  const linkedOfferMissing = isLinkedOfferMissing(linkedOffer.offerId, offers.offers, offers.isLoading, offers.error);

  useEffect(() => {
    setCounteringState((previous) =>
      previous.owner === currentUserPubky && !isLoggingOut ? previous : { owner: currentUserPubky, offer: null },
    );
  }, [currentUserPubky, isLoggingOut]);

  useEffect(() => {
    let active = true;
    const orderIds = offers.offers
      .map(({ award }) => award?.convertedOrderId)
      .filter((orderId): orderId is string => Boolean(orderId));
    if (!orderIds.length) {
      setConvertedOrderStates({});
      return () => {
        active = false;
      };
    }
    void Promise.all(
      [...new Set(orderIds)].map(async (orderId) => {
        try {
          const order = await CommerceController.getMarketplaceOrder(orderId);
          return order ? ([orderId, order.state] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((states) => {
      if (!active) return;
      setConvertedOrderStates(
        Object.fromEntries(
          states.filter((state): state is readonly [string, MarketplaceOrder['state']] => state !== null),
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [offers.offers]);

  const submitCounter = async () => {
    if (!countering || !(await offers.counter(countering))) return;
    setCountering(null);
  };

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <div>
          <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
            {ui('offers')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {ui('manageOffersYouVeSentAndReceived')}
          </Typography>
        </div>

        {commerce.blocked && commerce.message && commerce.info && (
          <CommerceBlockedNotice
            message={commerce.message}
            info={commerce.info}
            source={commerce.source}
            testId="marketplace-offers-blocked"
          />
        )}

        {offers.isLoading || !linkedOffer.ready ? (
          <Skeleton className="h-40 w-full" />
        ) : offers.needsSession && offers.error ? (
          <MarketplaceEmptyState
            icon={HandCoins}
            title={ui('noOffersYet')}
            description={ui('offersYouSendAndReceiveWillAppearHere')}
          />
        ) : offers.error ? (
          <div role="alert" className="rounded-md border border-destructive/40 p-4">
            {offers.error}
          </div>
        ) : linkedOfferMissing ? (
          <Typography as="p" role="status" className="rounded-md p-4 text-muted-foreground">
            {ui('thisOfferIsNoLongerAvailable')}
          </Typography>
        ) : offers.offers.length ? (
          <div className="grid gap-4">
            {offers.offers.map((offer) => {
              const actionable = offer.state === 'pending' || offer.state === 'countered';
              const incoming = offer.offeredBy !== currentUserPubky;
              const convertedAward = offer.award?.state === 'converted' ? offer.award : null;
              const convertedOrderState = convertedAward?.convertedOrderId
                ? convertedOrderStates[convertedAward.convertedOrderId]
                : undefined;
              return (
                <Card key={offer.id} id={`offer-${offer.id}`} className="rounded-md p-0">
                  <CardContent className="grid min-w-0 gap-4 p-6">
                    <div>
                      <OfferListingSummary
                        offer={offer}
                        listing={listings.get(listingCompositeId(offer))}
                        isHydrating={isHydrating}
                      />
                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{incoming ? ui('incoming') : ui('sent')}</Badge>
                        <Badge variant="outline">{offerStateLabel(offer.state, offer.expiresAt)}</Badge>
                      </div>
                      {offerIsOpen(offer.state) && (
                        <Typography as="p" className="mt-4 text-sm text-muted-foreground">
                          {ui('offerExpires')} {formatDateTime(new Date(offer.expiresAt), { locale: displayLocale })}
                        </Typography>
                      )}
                      {offer.award && offer.state === 'accepted' && offer.buyerPubky === currentUserPubky && (
                        <Typography as="p" className="mt-2 text-sm text-brand">
                          {ui('acceptedOffer')} {formatCommerceMoney(offer.award.unitPrice, displayLocale)}{' '}
                          {ui('eachQuantity')} {offer.award.quantity} {ui('buyBy')}{' '}
                          {formatDateTime(new Date(offer.award.convertBy), { locale: displayLocale })}
                        </Typography>
                      )}
                      {offer.state === 'accepted' &&
                        offer.buyerPubky === currentUserPubky &&
                        (!offer.award ||
                          offer.award.state !== 'active' ||
                          !isMarketplaceAwardCheckoutEligible(offer.award)) && (
                          <Typography as="p" className="mt-2 text-sm text-muted-foreground">
                            {ui('checkoutForThisOfferIsUnavailable')}
                          </Typography>
                        )}
                      {offer.state === 'accepted' &&
                        offer.sellerPubky === currentUserPubky &&
                        offer.award?.state === 'active' &&
                        offer.award.convertBy && (
                          <Typography as="p" className="text-sm text-muted-foreground">
                            {ui('buyerCheckoutWindowCloses')}{' '}
                            {formatDateTime(new Date(offer.award.convertBy), { locale: displayLocale })}
                          </Typography>
                        )}
                      {convertedAward && (
                        <Typography as="p" className="mt-2 text-sm text-muted-foreground">
                          {ui('convertedToAnOrder')}
                          {convertedAward.convertedOrderId && (
                            <>
                              {' · '}
                              <Link
                                href={getMarketplaceOrderRoute(convertedAward.convertedOrderId)}
                                overrideDefaults
                                className="underline"
                              >
                                {ui('viewOrder')}
                              </Link>
                            </>
                          )}
                        </Typography>
                      )}
                      {convertedAward &&
                        convertedOrderState === 'cancelled' &&
                        convertedAward.listing.sellerPubky !== currentUserPubky && (
                          <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                            <Link
                              href={getMarketplaceListingRoute(
                                convertedAward.listing.sellerPubky,
                                convertedAward.listing.listingId,
                              )}
                              overrideDefaults
                              className="underline"
                            >
                              {ui('makeANewOfferToBuyThisItem')}
                            </Link>
                          </Typography>
                        )}
                      {offer.message && (
                        <Typography as="p" className="mt-2 text-sm">
                          “{offer.message}”
                        </Typography>
                      )}
                    </div>
                    {offer.award &&
                    offer.award.state === 'active' &&
                    isMarketplaceAwardCheckoutEligible(offer.award) &&
                    offer.state === 'accepted' &&
                    offer.buyerPubky === currentUserPubky ? (
                      <div className="flex flex-col items-start gap-2">
                        <Button
                          size="default"
                          className="rounded-full"
                          disabled={commerce.held}
                          onClick={async () => {
                            const award = offer.award;
                            if (!award || award.state !== 'active') return;
                            const added = await cart.addAward(
                              `${award.listing.sellerPubky}:${award.listing.listingId}`,
                              award.variant.id,
                              award.quantity,
                              award.id,
                              offer.revision,
                            );
                            if (added) router.push(getMarketplaceOfferCheckoutRoute(offer.id));
                          }}
                        >
                          {ui('buyFor')} {formatCommerceMoney(offer.award.subtotal, displayLocale)} {ui('shipping')}
                        </Button>
                        <Typography as="p" className="text-xs text-muted-foreground">
                          {ui('pricedFromYourAcceptedOffer')}
                        </Typography>
                      </div>
                    ) : actionable ? (
                      <div className="flex flex-wrap gap-2">
                        {incoming ? (
                          <>
                            <Button
                              size="default"
                              className="rounded-full"
                              disabled={commerce.held}
                              onClick={() => void offers.act(offer, 'offer.accept')}
                            >
                              {ui('accept')}
                            </Button>
                            <Button
                              size="default"
                              variant="outline"
                              className="rounded-full"
                              disabled={commerce.held}
                              onClick={() => setCountering(offer)}
                            >
                              {ui('counter')}
                            </Button>
                            <Button
                              size="default"
                              variant="ghost"
                              className="rounded-full"
                              onClick={() => void offers.act(offer, 'offer.reject')}
                            >
                              {ui('decline')}
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="default"
                            variant="outline"
                            className="rounded-full"
                            onClick={() => void offers.act(offer, 'offer.withdraw')}
                          >
                            {ui('withdraw')}
                          </Button>
                        )}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        ) : (
          <MarketplaceEmptyState
            icon={HandCoins}
            title={ui('noOffersYet')}
            description={ui('offersYouSendAndReceiveWillAppearHere')}
          />
        )}
      </Container>

      <Dialog open={Boolean(countering)} onOpenChange={(open) => !open && setCountering(null)}>
        <DialogContent className="border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{ui('sendACounteroffer')}</DialogTitle>
          </DialogHeader>
          <ControlledInputField
            decimal
            name="amount"
            control={offers.form.control}
            label={ui('counterAmountValue1', {
              value1: String(countering ? amountInputUnitLabel(countering.amount) : 'USD'),
            })}
            placeholder={countering ? amountInputExample(countering.amount, AMOUNT_EXAMPLES.counterOffer) : '110.00'}
          />
          <ControlledInputField name="quantity" control={offers.form.control} label={ui('quantity')} placeholder="1" />
          <ControlledTextareaField
            name="message"
            control={offers.form.control}
            label={ui('message')}
            placeholder={ui('explainYourTerms')}
          />
          <DialogFooter>
            <Button variant="outline" className="rounded-full" onClick={() => setCountering(null)}>
              {ui('cancel')}
            </Button>
            <Button className="rounded-full" onClick={submitCounter}>
              {ui('sendCounter')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MarketplaceContentLayout>
  );
}

/** Open offers still have an expiry. Every other state is finished. */
export function offerIsOpen(state: MarketplaceOffer['state']): boolean {
  return state === 'pending' || state === 'countered';
}

export function offerStateLabel(state: MarketplaceOffer['state'], expiresAt: string, nowMs = Date.now()): string {
  if (state === 'rejected') return 'Declined';
  if (state === 'accepted' && Date.parse(expiresAt) <= nowMs) return 'Expired';
  return state.charAt(0).toUpperCase() + state.slice(1);
}

const LISTING_HYDRATION_CONCURRENCY = 4;

export async function loadOfferListings(offers: readonly MarketplaceOffer[]) {
  const ids = [...new Set(offers.map(listingCompositeId).filter(Boolean))];
  if (!ids.length) return new Map<string, CommerceListingRecord>();

  const localModels = await CommerceController.getManyListings(ids);
  const local = new Map([...localModels].map(([id, model]) => [id, model.record] as [string, CommerceListingRecord]));
  const missing = ids.filter((id) => !local.has(id));
  if (!missing.length) return local;

  const hydrated = new Map<string, CommerceListingRecord>();
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const compositeId = missing[next++];
      const separator = compositeId.indexOf(':');
      try {
        const record = await CommerceController.getOrFetchListing(
          compositeId.slice(0, separator),
          compositeId.slice(separator + 1),
        );
        hydrated.set(compositeId, record);
      } catch {
        // Missing listings are rendered as unavailable after bounded hydration.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LISTING_HYDRATION_CONCURRENCY, missing.length) }, () => worker()));
  return new Map([...local, ...hydrated]);
}

function listingCompositeId(offer: MarketplaceOffer): string {
  const listingRef = parseListingAggregateId(offer.listingAggregateId);
  return listingRef ? `${listingRef.sellerPubky}:${listingRef.listingId}` : '';
}

/** How long an offer waits before its listing, which failed to load, is tried again. */
export const OFFER_LISTING_RETRY_MS = 30_000;

function useOfferListings(offers: readonly MarketplaceOffer[]) {
  const ids = useMemo(() => offers.map(listingCompositeId).filter(Boolean).sort().join('|'), [offers]);
  const [listings, setListings] = useState<Map<string, CommerceListingRecord>>(new Map());
  const [isHydrating, setIsHydrating] = useState(false);
  // The offers poll hands back a new array every few seconds even when nothing changed. Reloading on it
  // cleared the listings each time, so every card's thumbnail fell back to the placeholder and loaded
  // again. Reload only when the set of listings changes, and keep the shown ones until the new ones land.
  const offersRef = useRef(offers);
  useEffect(() => {
    offersRef.current = offers;
  }, [offers]);

  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const loaded = new Map<string, CommerceListingRecord>();
    // A listing that failed to load (a transient fetch error) is tried again on a slow timer, alone, so
    // its card heals without the set of offers changing and the loaded ones are never reloaded.
    const load = (offersToLoad: readonly MarketplaceOffer[]) => {
      void loadOfferListings(offersToLoad).then((nextListings) => {
        if (!active) return;
        for (const [id, listing] of nextListings) loaded.set(id, listing);
        setListings(new Map(loaded));
        setIsHydrating(false);
        const missing = offersRef.current.filter((offer) => {
          const id = listingCompositeId(offer);
          return Boolean(id) && !loaded.has(id);
        });
        if (missing.length) retry = setTimeout(() => load(missing), OFFER_LISTING_RETRY_MS);
      });
    };
    load(offersRef.current);
    setIsHydrating(Boolean(ids));
    return () => {
      active = false;
      if (retry) clearTimeout(retry);
    };
  }, [ids]);

  return { listings, isHydrating };
}

/**
 * The offer the page's link names. An old `#offer-<id>` fragment can only be read after mount, so the page is not
 * `ready` until it has been: otherwise the list or "No offers yet" shows before the linked offer. Next reflects the
 * replaced `?offer=` in its search params only on a later render, so the fragment's id stands in until it does.
 */
function useLinkedOffer(isLoading: boolean) {
  const queryId = readLinkedOfferId(useSearchParams());
  const [fragment, setFragment] = useState<{ read: boolean; id: string | null }>({ read: false, id: null });

  useEffect(() => {
    const taken = takeDocumentFragment(window.location);
    const legacyId = taken ? readLegacyOfferFragment(taken) : null;
    if (legacyId) window.history.replaceState(null, '', withBasePath(getMarketplaceOfferRoute(legacyId)));
    // A repeated mount effect finds the fragment already taken; it must not drop the id the first run read.
    setFragment((current) => (current.id ? { ...current, read: true } : { read: true, id: legacyId }));
  }, []);

  useEffect(() => {
    if (fragment.id && queryId === fragment.id) setFragment({ read: true, id: null });
  }, [fragment.id, queryId]);

  const offerId = queryId ?? fragment.id;

  useEffect(() => {
    if (isLoading || !offerId) return;
    document.getElementById(`offer-${offerId}`)?.scrollIntoView({ block: 'center' });
  }, [isLoading, offerId]);

  return { offerId, ready: fragment.read };
}

export function isLinkedOfferMissing(
  linkedOfferId: string | null,
  offers: readonly MarketplaceOffer[],
  isLoading: boolean,
  error: string | null,
): boolean {
  return !isLoading && !error && linkedOfferId !== null && !offers.some((offer) => offer.id === linkedOfferId);
}

export function OfferListingSummary({
  offer,
  listing,
  isHydrating = false,
}: {
  offer: MarketplaceOffer;
  listing?: CommerceListingRecord;
  isHydrating?: boolean;
}) {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceOffers');
  const listingRef = parseListingAggregateId(offer.listingAggregateId);

  const imageUri = listing?.media.find(({ type }) => type === 'image')?.url ?? null;
  const mediaUrl = useMarketplaceFirstMediaUrl(imageUri ? [imageUri] : []);
  return (
    <MarketplaceProductSummary
      inset
      title={listing?.title ?? (isHydrating ? ui('loadingListing') : ui('listingDetailsUnavailable'))}
      href={
        listingRef && listing ? getMarketplaceListingRoute(listingRef.sellerPubky, listingRef.listingId) : undefined
      }
      imageUrl={mediaUrl}
      titleDetails={offer.award?.variant.options.map(({ value }) => value).filter(Boolean)}
      quantity={offer.quantity}
      price={
        <>
          {formatCommerceMoney(offer.amount, displayLocale)}
          <MarketplaceIndicativePrice money={offer.amount} className="font-normal" />
        </>
      }
    />
  );
}

export function parseListingAggregateId(value: string): { sellerPubky: string; listingId: string } | null {
  const encoded = value.startsWith('listing:') ? value.slice('listing:'.length) : '';
  if (encoded.length <= 53) return null;
  const sellerPubky = encoded.slice(0, 52);
  const listingId = encoded.slice(53);
  return sellerPubky && listingId ? { sellerPubky, listingId } : null;
}
