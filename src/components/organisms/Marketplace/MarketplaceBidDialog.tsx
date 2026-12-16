'use client';

import { useState } from 'react';
import { Gavel } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import { useBuyerCountry } from '@/hooks/useBuyerCountry/useBuyerCountry';
import { useCommerceAvailability } from '@/hooks/useCommerceAvailability/useCommerceAvailability';
import { useMarketplaceBid } from '@/hooks/useMarketplaceBid/useMarketplaceBid';
import { marketplaceBidMinimum } from '@/hooks/useMarketplaceBid/useMarketplaceBid.types';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import type { AuctionPhase } from '@/libs/commerce/auction-phase';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { AMOUNT_EXAMPLES, amountInputExample, amountInputUnitLabel, type CommerceAsset } from '@/libs/commerce/pricing';
import { getEuFenceEnabled } from '@/libs/runtime-config/runtime-config';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { BuyerCountryField } from '@/molecules/Marketplace/BuyerCountryField';
import type { MarketplaceListingProjection } from '@/services/marketplace/marketplace';

export function MarketplaceBidDialog({
  aggregateId,
  projection,
  priceAsset,
  isSessionRequired = false,
  onSessionRequired,
  onAccepted,
  auctionPhase = 'live',
  isOwner = false,
  regionHeld = false,
}: {
  aggregateId: string;
  projection: MarketplaceListingProjection | null;
  /** The auction's own pricing asset — bids are made in it, never converted. */
  priceAsset: CommerceAsset;
  isSessionRequired?: boolean;
  onSessionRequired?: () => void;
  onAccepted: () => void | Promise<void>;
  auctionPhase?: AuctionPhase;
  isOwner?: boolean;
  /** Commerce is blocked for this listing (its seller's country); the visitor's own region is read here. */
  regionHeld?: boolean;
}) {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceBidDialog');
  const [open, setOpen] = useState(false);
  const commerce = useCommerceAvailability();
  const commerceHeld = regionHeld || commerce.held;
  // `onAccepted` refreshes the projection, which is exactly the recovery a
  // revision conflict needs: reload the price/revision, then the user rebids.
  const bid = useMarketplaceBid(
    aggregateId,
    projection?.serverRevision ?? null,
    onAccepted,
    priceAsset,
    auctionPhase,
    projection?.auction
      ? {
          ...projection.auction,
          viewerBid: projection.viewerBid,
        }
      : undefined,
    isOwner,
  );
  const { requireAuth } = useRequireAuth();

  const buyer = useBuyerCountry();
  const showsCountry = getEuFenceEnabled();
  const needsCountry = showsCountry && buyer.country === null;
  const submit = async () => {
    if (!(await bid.submit())) return;
    setOpen(false);
    bid.reset();
    await onAccepted();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setOpen(false);
          return;
        }
        if (auctionPhase === 'ended' || commerceHeld) return;
        if (isSessionRequired) {
          requireAuth(() => onSessionRequired?.());
          return;
        }
        requireAuth(() => setOpen(true));
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="default"
          className="w-fit rounded-full"
          disabled={isOwner || auctionPhase === 'ended' || commerceHeld || (!projection?.auction && !isSessionRequired)}
        >
          <Gavel className="size-4" />
          {auctionPhase === 'ended'
            ? ui('auctionEnded')
            : isOwner
              ? ui('youCannotBidOnYourOwnListing')
              : ui('placeABid')}
        </Button>
      </DialogTrigger>
      <DialogContent className="border-border bg-popover">
        <DialogHeader>
          <DialogTitle>{ui('setYourMaximumBid')}</DialogTitle>
        </DialogHeader>
        {projection?.auction && (
          <div className="rounded-md bg-card p-6">
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('currentVisiblePrice')}
            </Typography>
            <Typography as="p" className="text-2xl font-bold text-brand">
              {formatCommerceMoney(projection.auction.currentPrice, displayLocale)}
            </Typography>
            <Typography as="p" className="mt-1 text-sm text-muted-foreground">
              {projection.auction.bidCount} {projection.auction.bidCount === 1 ? ui('bid') : ui('bids')}
            </Typography>
            <Typography as="p" className="mt-2 text-sm text-muted-foreground">
              {ui('minimumMaximum')}{' '}
              {formatCommerceMoney(
                {
                  ...projection.auction.currentPrice,
                  amountMinor: marketplaceBidMinimum(
                    projection.auction.currentPrice.amountMinor,
                    projection.auction.minimumIncrement.amountMinor,
                    projection.auction.bidCount,
                    projection.viewerBid?.minimumNextBid.amountMinor,
                  ),
                },
                displayLocale,
              )}{' '}
              {projection.viewerBid &&
              projection.viewerBid.minimumNextBid.amountMinor >
                projection.auction.currentPrice.amountMinor + projection.auction.minimumIncrement.amountMinor
                ? ui('minimumRequiredToExceedYourOwnCurrentProxy')
                : projection.auction.bidCount === 0
                  ? ui('theStartingBid')
                  : ui('floorBasedOnTheVisiblePrice')}
            </Typography>
            {projection.viewerBid && (
              <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                {ui('yourCurrentProxyMaximum')} {formatCommerceMoney(projection.viewerBid.maximumAmount, displayLocale)}
              </Typography>
            )}
          </div>
        )}
        <ControlledInputField
          decimal
          name="maximumAmount"
          control={bid.form.control}
          label={ui('maximumBidValue1', { value1: String(amountInputUnitLabel(priceAsset)) })}
          placeholder={amountInputExample(priceAsset, AMOUNT_EXAMPLES.offer)}
        />
        <Typography as="p" className="text-sm text-muted-foreground">
          {ui('weBidOnlyWhatSNeededToKeep')}
        </Typography>
        <Typography as="p" className="text-sm text-muted-foreground">
          {ui('yourMaximumStaysPrivateTheVisiblePriceAdvances')}
        </Typography>
        {showsCountry && (
          <BuyerCountryField value={buyer.country} onChange={buyer.setCountry} id="dialog-buyer-country" />
        )}
        <DialogFooter>
          <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
            {ui('cancel')}
          </Button>
          <Button className="rounded-full" onClick={submit} disabled={auctionPhase === 'ended' || needsCountry}>
            {ui('confirmBid')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
