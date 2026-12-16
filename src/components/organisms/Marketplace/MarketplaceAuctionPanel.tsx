'use client';

import { useEffect, useState } from 'react';
import { Clock3, Gavel } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { AuctionPhase } from '@/libs/commerce/auction-phase';
import { dropClockOffsetMs, formatDropCountdown } from '@/libs/commerce/drop-clock';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { Logger } from '@/libs/logger/logger';
import { formatDateTime } from '@/libs/utils/dateTime';
import type { MarketplaceBidHistory, MarketplaceListingProjection } from '@/services/marketplace/marketplace';

/**
 * Auction transparency panel: the service-corrected end countdown and the
 * bid history as the VISIBLE price progression. Both read the transaction
 * service — the only clock auctions run on and the only authority for bids.
 * Proxy maximums are never served, so nothing here can leak one; bids
 * recorded before the service stored visible prices render without an
 * amount rather than inventing one.
 *
 * Signed-out fallback: the bids read needs a session, so without one the
 * panel shows the seller-signed scheduled end from the record and says the
 * history needs sign-in — never a fabricated history.
 */
export function MarketplaceAuctionPanel({
  sellerPubky,
  listingId,
  auction,
  scheduledEndsAt,
  isSignedIn,
  auctionPhase,
}: {
  sellerPubky: string;
  listingId: string;
  /** The live auction projection, when the viewer has a service session. */
  auction: NonNullable<MarketplaceListingProjection['auction']> | null;
  /** The seller-signed `sale.endsAt` from the record (pre-session fallback). */
  scheduledEndsAt: string | null;
  isSignedIn: boolean;
  auctionPhase?: AuctionPhase;
}) {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceAuctionPanel');
  const [history, setHistory] = useState<MarketplaceBidHistory | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState<number | null>(null);
  const [deviceNowMs, setDeviceNowMs] = useState<number | null>(null);
  const bidCount = auction?.bidCount ?? 0;

  useEffect(() => {
    if (!isSignedIn) return;
    let active = true;
    setHistoryError(false);
    setHistory(null);
    const timeout = window.setTimeout(() => {
      if (!active) return;
      active = false;
      setHistoryError(true);
    }, 15_000);
    const load = async () => {
      try {
        const bids = await CommerceController.getMarketplaceListingBids(sellerPubky, listingId);
        if (!active) return;
        if (bids === null) {
          setHistoryError(true);
          return;
        }
        setHistory(bids);
        setClockOffsetMs(dropClockOffsetMs(bids.serverTime, Date.now()));
      } catch (error) {
        if (!active) return;
        setHistoryError(true);
        Logger.error('Failed to load the auction bid history', { error });
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void load();
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
    // Refetches whenever the projection reports a new bid.
  }, [isSignedIn, sellerPubky, listingId, bidCount]);

  // Render-loop tick (1s): the countdown is rendering, never a claim — the
  // projection's status stays the authority for active/ended.
  const endsAt = auction?.endsAt ?? history?.auction?.endsAt ?? scheduledEndsAt;
  useEffect(() => {
    if (!endsAt) return;
    setDeviceNowMs(Date.now());
    const timer = window.setInterval(() => setDeviceNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  const remainingMs =
    endsAt && deviceNowMs !== null ? Math.max(0, Date.parse(endsAt) - (deviceNowMs + (clockOffsetMs ?? 0))) : null;

  return (
    <Card className="rounded-md p-0">
      <CardContent className="grid gap-6 p-6">
        {(remainingMs !== null || auctionPhase === 'ended') && (
          <div className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-3 gap-y-1 [&>ol]:col-start-2 [&>p]:col-start-2">
            {endsAt && remainingMs !== null && (
              <div className="col-span-2 grid grid-cols-subgrid items-start">
                <Clock3 className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                {auctionPhase !== 'ended' ? (
                  <Typography as="p" className="text-sm leading-5 font-semibold">
                    {ui('endsIn')}{' '}
                    <span className="font-semibold tabular-nums">
                      {formatDropCountdown(remainingMs, displayLocale)}
                    </span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {formatDateTime(new Date(endsAt), { locale: displayLocale })}
                    </span>
                  </Typography>
                ) : (
                  <Typography as="p" className="text-sm leading-5 font-semibold">
                    {ui('auctionEnded')}
                  </Typography>
                )}
              </div>
            )}
            {auctionPhase === 'ended' && endsAt && (
              <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                {formatDateTime(new Date(endsAt), { locale: displayLocale })}
              </Typography>
            )}
            {auctionPhase === 'ended' && (
              <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                {ui('biddingIsClosedForThisAuction')}
              </Typography>
            )}
            {auctionPhase !== 'ended' && remainingMs !== null && (
              <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                {ui('aBidInTheFinalWindowExtendsThe')}
              </Typography>
            )}
          </div>
        )}
        <div className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-3 gap-y-1 [&>ol]:col-start-2 [&>p]:col-start-2">
          <div className="col-span-2 grid grid-cols-subgrid items-start">
            <Gavel className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Typography as="h3" className="text-sm leading-5 font-semibold">
              {ui('bidHistory')}
            </Typography>
          </div>
          {!isSignedIn ? (
            <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
              {ui('signInToSeeTheBidHistory')}
            </Typography>
          ) : historyError ? (
            <Typography as="p" role="status" className="text-sm leading-5 font-medium text-muted-foreground">
              {ui('bidHistoryUnavailable')}
            </Typography>
          ) : history === null ? (
            <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
              {ui('loadingBidHistory')}
            </Typography>
          ) : history.bids.length === 0 ? (
            <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
              {ui('noBids')}
            </Typography>
          ) : (
            <ol className="grid gap-1">
              {[...history.bids].reverse().map((bid) => (
                <li key={bid.sequence} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="text-muted-foreground">
                    #{bid.sequence} · {bid.bidderPubky.slice(0, 10)}…
                  </span>
                  <span className="tabular-nums">
                    {/* The visible price after this bid — proxy maximums are
                    secret and never served. Older bids may predate the
                    recorded progression. */}
                    {bid.visibleAmount
                      ? formatCommerceMoney(bid.visibleAmount, displayLocale)
                      : ui('amountNotRecorded')}
                    <span className="text-sm leading-5 font-medium text-muted-foreground">
                      {' '}
                      · {formatDateTime(new Date(bid.createdAt), { includeSeconds: true, locale: displayLocale })}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {isSignedIn && history !== null && (
            <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
              {ui('amountsAreTheVisiblePriceAfterEachBid')}
            </Typography>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
