'use client';

import { useEffect, useState } from 'react';
import { Archive, ArrowLeft, Bell, CalendarClock, Search, ShieldCheck, Store, Users } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  getMarketplaceDropRoute,
  getMarketplaceHomeRoute,
  getMarketplaceShopRoute,
  MARKETPLACE_ROUTES,
} from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { withPublicPath } from '@/config/base-path';
import type { StoreState } from '@/config/store-mode';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useCommerceShopFollow } from '@/hooks/useCommerceShopFollow/useCommerceShopFollow';
import { useMarketplaceDrop } from '@/hooks/useMarketplaceDrop/useMarketplaceDrop';
import { useMarketplaceDropClaim } from '@/hooks/useMarketplaceDropClaim/useMarketplaceDropClaim';
import { useMarketplaceFirstMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { formatDateTime } from '@/libs/utils/dateTime';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { DropClaimPanel } from '@/organisms/Marketplace/DropClaimPanel';
import { DropCountdown } from '@/organisms/Marketplace/DropCountdown';
import { DropReadyCheckPanel } from '@/organisms/Marketplace/DropReadyCheckPanel';
import { DropRemindMe } from '@/organisms/Marketplace/DropRemindMe';
import { DropStockDisplay } from '@/organisms/Marketplace/DropStockDisplay';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

export interface MarketplaceDropProps {
  sellerPubky: string;
  dropId: string;
}

const DISPLAY_STATE_BADGES: Record<string, { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  unregistered: { label: 'announcedNotRegisteredYet', variant: 'outline' },
  announced: { label: 'announced', variant: 'secondary' },
  live: { label: 'live', variant: 'default' },
  ended_sold_out: { label: 'soldOut', variant: 'outline' },
  ended_closed: { label: 'ended', variant: 'outline' },
  ended_cancelled: { label: 'cancelledBySeller', variant: 'outline' },
};

const ARCHIVE_DESCRIPTION = {
  ended_sold_out: 'archiveSoldOut',
  ended_closed: 'archiveClosed',
  ended_cancelled: 'archiveCancelled',
} as const;

/** A store lists no drops page; its drops are reached from the shop. */
function dropsBackHref(storeState: StoreState): string {
  return storeState.kind !== 'off' ? getMarketplaceHomeRoute(storeState) : MARKETPLACE_ROUTES.DROPS;
}

/**
 * The shopper drop page (drops design, "The shopper experience"). Every
 * state renders from ONE derivation (`displayState`), which itself comes
 * only from the transaction service's projection — the corrected clock
 * schedules polls and countdown text, never claims. `announced` shows the
 * countdown, ready check, and remind-me; `live` shows the claim surface;
 * ended states show the archive with honest final-state copy.
 */
export function MarketplaceDrop({ sellerPubky, dropId }: MarketplaceDropProps) {
  const productText = useTranslations('ProductCopy');
  const labels = useTranslations('MarketplaceUiLabels');
  const locale = useLocale();
  const ui = useTranslations('MarketplaceDrop');
  const storeState = useStoreState();
  const storeMode = storeState.kind !== 'off';
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const drop = useMarketplaceDrop(sellerPubky, dropId);
  const claim = useMarketplaceDropClaim(drop.refresh);
  const shopFollow = useCommerceShopFollow(sellerPubky);
  const [shopName, setShopName] = useState<string | null>(null);
  const [shopRecord, setShopRecord] = useState<{ sellerStatus?: string; location?: { countryCode?: string } } | null>(
    null,
  );
  const teaserUrl = useMarketplaceFirstMediaUrl(drop.record?.media ?? []);

  useEffect(() => {
    let active = true;
    CommerceController.refreshShopOrGetCached(sellerPubky)
      .then((shop) => {
        if (!active) return;
        setShopName(shop.name);
        setShopRecord(shop);
      })
      .catch(() => {
        // No shop record: the page renders the bare seller key instead.
      });
    return () => {
      active = false;
    };
  }, [sellerPubky]);

  if (drop.isLoading) {
    return (
      <DropPageShell>
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </DropPageShell>
    );
  }

  if (!drop.record) {
    return (
      <DropPageShell>
        <Container className="min-h-96 items-center justify-center px-6 text-center">
          <CalendarClock className="mb-4 size-12 text-muted-foreground" />
          <Heading level={1} size="lg">
            {ui('dropUnavailable')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {drop.recordError ?? ui('thisDropCouldNotBeLoaded')}
          </Typography>
          <Button asChild className="mt-6 rounded-full">
            <Link href={dropsBackHref(storeState)} overrideDefaults>
              {storeMode ? ui('backToShop') : ui('backToDrops')}
            </Link>
          </Button>
        </Container>
      </DropPageShell>
    );
  }

  const record = drop.record;
  const projection = drop.projection;
  const state = drop.displayState;
  const stateBadge = DISPLAY_STATE_BADGES[state];
  const isEnded = state === 'ended_sold_out' || state === 'ended_closed' || state === 'ended_cancelled';
  const dropUrl =
    (typeof window !== 'undefined' ? window.location.origin : '') +
    withPublicPath(getMarketplaceDropRoute(sellerPubky, dropId));

  return (
    <DropPageShell>
      <Link
        href={dropsBackHref(storeState)}
        overrideDefaults
        className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {storeMode ? ui('shop') : ui('drops')}
      </Link>

      {teaserUrl ? (
        <div className="relative h-48 w-full overflow-hidden rounded-2xl bg-linear-to-br from-brand/20 via-card to-card">
          {/* eslint-disable-next-line @next/next/no-img-element -- homeserver media bypasses Next image optimization */}
          <img
            src={teaserUrl}
            alt={ui('titleTeaser', { title: String(record.title) })}
            className="absolute inset-0 size-full object-cover object-center"
          />
        </div>
      ) : (
        <div className="flex h-48 w-full items-center justify-center rounded-2xl bg-linear-to-br from-brand/20 via-card to-card">
          <CalendarClock className="size-12 text-muted-foreground" />
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {stateBadge && <Badge variant={stateBadge.variant}>{labels(stateBadge.label)}</Badge>}
          {projection && <DropStockDisplay projection={projection} />}
          <Badge variant="secondary">
            <Users className="mr-1 size-3" />
            {ui('limit')} {projection?.perBuyerLimit ?? record.perBuyerLimit} {ui('perBuyer')}
          </Badge>
          <Badge variant="secondary">{ui('fcfsFirstComeFirstServed')}</Badge>
        </div>
        <Heading level={1} size="xl" className="text-3xl leading-tight sm:text-5xl">
          {record.title}
        </Heading>
        <Typography as="p" className="max-w-3xl text-base leading-7 text-muted-foreground">
          {record.description}
        </Typography>
      </div>

      <Card className="gap-4 rounded-md p-0">
        <CardContent className="flex items-center justify-between gap-4 p-6">
          <div>
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('droppedBy')}
            </Typography>
            <Typography as="p" className="font-semibold">
              {shopName ?? `${sellerPubky.slice(0, 10)}…`}
            </Typography>
          </div>
          <Button asChild variant="secondary" size="sm" className="rounded-full">
            <Link href={getMarketplaceShopRoute(sellerPubky)} overrideDefaults>
              <Store className="size-4" />
              {ui('viewShop')}
            </Link>
          </Button>
        </CardContent>
      </Card>

      {state === 'unavailable' && (
        <div
          role="status"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-notice-foreground"
        >
          {ui('thisDropCannotGoLiveHereYouCan')}
        </div>
      )}

      {state === 'unregistered' && (
        <div
          role="status"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-notice-foreground"
        >
          {ui('thisDropIsNotReadyYetTheStart')}
        </div>
      )}

      {(state === 'announced' || state === 'unregistered' || state === 'unavailable') && (
        <DropCountdown
          startsAt={projection?.startsAt ?? record.startsAt}
          endsAt={projection?.endsAt ?? record.endsAt ?? null}
          clockOffsetMs={drop.clockOffsetMs}
          phaseLabel={projection ? labels('startsIn') : labels('startsInEstimate')}
        />
      )}

      {state === 'announced' && projection && (
        <Typography as="p" className="text-xs text-muted-foreground">
          {ui('availabilityWillUpdateWhenTheDropOpens')}
        </Typography>
      )}

      {(state === 'announced' || state === 'live') && currentUserPubky && (
        <DropReadyCheckPanel
          hasSession={marketplaceSession !== null}
          hasAddress={claim.claimAddress !== null}
          readyCheck={drop.readyCheck}
          returnTo={getMarketplaceDropRoute(sellerPubky, dropId)}
          onSessionConnected={drop.refresh}
        />
      )}

      {(state === 'announced' || state === 'unregistered') && (
        <DropRemindMe record={record} projection={projection} dropUrl={dropUrl} />
      )}

      {state === 'live' && (
        <>
          {projection?.endsAt && (
            <DropCountdown
              startsAt={projection.startsAt}
              endsAt={projection.endsAt}
              clockOffsetMs={drop.clockOffsetMs}
              phaseLabel={labels('endsIn')}
            />
          )}
          <DropClaimPanel
            record={record}
            claim={claim}
            remainingAllowance={drop.readyCheck?.remainingAllowance ?? null}
            isOwner={currentUserPubky === sellerPubky}
            shop={shopRecord}
          />
        </>
      )}

      {isEnded && projection && (
        <section
          aria-label={ui('dropArchive')}
          className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg [.light_&]:shadow-none"
        >
          <Heading level={2} size="md" className="flex items-center gap-2">
            <Archive className="size-5 text-muted-foreground" />
            {labels(stateBadge.label)}
          </Heading>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui(ARCHIVE_DESCRIPTION[state])}
          </Typography>
          <SettingsSectionContent>
            <div className="grid gap-3 sm:grid-cols-3">
              <ArchiveFact label={ui('totalQuantity')} value={String(projection.totalQuantity)} />
              <ArchiveFact label={ui('perBuyerLimit')} value={String(projection.perBuyerLimit)} />
              <ArchiveFact
                label={ui('window')}
                value={
                  projection.endsAt
                    ? ui('archiveWindowDates', {
                        start: formatDateTime(new Date(projection.startsAt), { locale }),
                        end: formatDateTime(new Date(projection.endsAt), { locale }),
                      })
                    : ui('archiveWindowOpenEnd', { start: formatDateTime(new Date(projection.startsAt), { locale }) })
                }
              />
            </div>
            <Typography as="p" className="text-xs text-muted-foreground">
              {ui('theFinalTermsAndOutcomeRemainPubliclyAvailable')}
            </Typography>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="secondary"
                className="rounded-full"
                disabled={shopFollow.isLoading || shopFollow.isMutating}
                onClick={shopFollow.toggle}
              >
                <Bell className={shopFollow.isFollowing ? 'size-4 fill-brand text-brand' : 'size-4'} />
                {shopFollow.isFollowing ? ui('watchingSeller') : ui('watchThisSeller')}
              </Button>
              <Button asChild className="rounded-full">
                <Link href={getMarketplaceHomeRoute(storeState)} overrideDefaults>
                  <Search className="size-4" />
                  {storeMode ? ui('browseTheShop') : ui('browseSimilar')}
                </Link>
              </Button>
            </div>
          </SettingsSectionContent>
        </section>
      )}

      <footer className="mt-4 flex items-start gap-2 rounded-md border border-dashed p-4">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
        <Typography as="p" className="text-xs text-muted-foreground">
          {productText('thisPageNeverShowsFakeQueuesFakeStockOr')}
        </Typography>
      </footer>
    </DropPageShell>
  );
}

function ArchiveFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-card/60 p-6">
      <Typography as="p" className="text-xs text-muted-foreground">
        {label}
      </Typography>
      <Typography as="p" className="text-sm font-semibold">
        {value}
      </Typography>
    </div>
  );
}

function DropPageShell({ children }: { children: React.ReactNode }) {
  return (
    <MarketplaceContentLayout className="pb-28 lg:pb-16">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        {children}
      </Container>
    </MarketplaceContentLayout>
  );
}
