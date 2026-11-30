'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Clock3, OctagonX, PackageOpen, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/atoms/Dialog/Dialog';
import { Heading } from '@/atoms/Heading/Heading';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useDropStudioCountdown } from '@/hooks/useDropStudio/useDropStudioCountdown';
import {
  DROP_CANCELLABLE_STATES,
  DROP_ENDED_STATES,
  useOwnDrop,
  type UseOwnDropResult,
} from '@/hooks/useOwnDrop/useOwnDrop';
import type { DropState } from '@/libs/commerce/transaction-contracts';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import type { MarketplaceSellerDrop } from '@/services/marketplace/marketplace-projections';

export interface DropMissionControlProps {
  dropId: string;
}

/**
 * Mission control for one of the seller's drops: the authoritative seller
 * projection polled while visible, a server-corrected countdown, the exact
 * numbers only the seller is entitled to, the CAS-guarded kill switch, and
 * the post-drop release/results panel. Every rendered state comes from the
 * service's projection — never from the record's stated schedule.
 */
export function DropMissionControl({ dropId }: DropMissionControlProps) {
  const ui = useTranslations('DropMissionControl');
  const ownDrop = useOwnDrop(dropId);

  return (
    <MarketplaceContentLayout className="pb-28 lg:pb-16" classNameWrapperContent="max-w-4xl">
      <Container overrideDefaults className="flex w-full flex-col gap-6 px-4 sm:px-6 lg:px-8">
        <Link
          href={MARKETPLACE_ROUTES.SELL_DROPS}
          overrideDefaults
          className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          {ui('drops')}
        </Link>

        <div>
          <Badge className="mb-4">{ui('missionControl')}</Badge>
          <Heading level={1} size="xl" className="text-3xl sm:text-5xl">
            {ownDrop.record?.title ?? ui('dropDropid', { dropId: String(dropId) })}
          </Heading>
        </div>

        {!ownDrop.isDurable ? (
          <Card className="rounded-md p-0">
            <CardContent className="p-6">
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('dropManagementIsUnavailableHere')}
              </Typography>
            </CardContent>
          </Card>
        ) : ownDrop.isLoading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-24 w-full rounded-md" />
            <Skeleton className="h-40 w-full rounded-md" />
          </div>
        ) : ownDrop.drop === null ? (
          <DropMissionControlUnregistered ownDrop={ownDrop} />
        ) : (
          <DropMissionControlPanel ownDrop={ownDrop} drop={ownDrop.drop} />
        )}
      </Container>
    </MarketplaceContentLayout>
  );
}

function DropMissionControlUnregistered({ ownDrop }: { ownDrop: UseOwnDropResult }) {
  const ui = useTranslations('DropMissionControl');
  return (
    <div className="flex flex-col gap-6">
      <Card className="rounded-md p-0">
        <CardContent className="flex flex-col gap-3 p-6">
          <div className="flex items-center gap-2">
            <Badge variant="outline">{ui('unregistered')}</Badge>
            <Typography as="p" className="text-sm font-semibold">
              {ui('thisDropIsNotReadyToLaunch')}
            </Typography>
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ownDrop.record ? ui('yourAnnouncementIsSavedButLaunchSetupIs') : ui('thisDropCouldNotBeLoadedItMay')}
          </Typography>
          {ownDrop.record && (
            <Button
              className="w-fit rounded-full"
              disabled={ownDrop.isActing}
              onClick={() => void ownDrop.syncRegistration()}
            >
              <RefreshCw className="size-4" />
              {ownDrop.isActing ? ui('registering') : ui('registerWithTheService')}
            </Button>
          )}
        </CardContent>
      </Card>
      {ownDrop.record && <DropMissionControlWithdrawUnregistered ownDrop={ownDrop} />}
    </div>
  );
}

function DropMissionControlWithdrawUnregistered({ ownDrop }: { ownDrop: UseOwnDropResult }) {
  const ui = useTranslations('DropMissionControl');
  const router = useRouter();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const closeDialog = (open: boolean) => {
    if (ownDrop.isActing) return;
    setIsDialogOpen(open);
    if (!open) setMessage(null);
  };

  const confirmWithdraw = async () => {
    const outcome = await ownDrop.withdrawUnregistered();
    if (outcome.ok) {
      setIsDialogOpen(false);
      toast({ title: ui('announcementWithdrawn'), description: ui('theDropIsDeletedAndLeavesTheMarket') });
      router.push(MARKETPLACE_ROUTES.SELL_DROPS);
    } else if (outcome.conflict) {
      setIsDialogOpen(false);
      toast({ title: ui('announcementNotWithdrawn'), description: outcome.message ?? undefined, variant: 'warning' });
    } else {
      setMessage(outcome.message);
    }
  };

  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <Typography as="h2" className="text-lg font-semibold">
          {ui('withdrawAnnouncement')}
        </Typography>
        <SettingsSectionContent>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('deletesThisAnnouncementItWasNeverRegisteredSo')}
          </Typography>
          <Button
            variant="destructive"
            className="w-fit rounded-full"
            disabled={ownDrop.isActing}
            onClick={() => setIsDialogOpen(true)}
          >
            <Trash2 className="size-4" />
            {ui('withdrawAnnouncement')}
          </Button>
        </SettingsSectionContent>
      </CardContent>

      <Dialog open={isDialogOpen} onOpenChange={closeDialog}>
        <DialogContent className="border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{ui('withdrawThisAnnouncement')}</DialogTitle>
            <DialogDescription asChild>
              <ul className="list-disc pl-5 text-sm">
                <li>{ui('theDropIsDeletedFromYourHomeserverAnd')}</li>
                <li>{ui('yourListingsStayInYourShop')}</li>
                <li>{ui('thisCannotBeUndoneAnnounceANewDrop')}</li>
              </ul>
            </DialogDescription>
          </DialogHeader>
          {message && (
            <Typography as="p" role="alert" className="text-sm text-destructive">
              {message}
            </Typography>
          )}
          <DialogFooter>
            <Button
              variant="secondary"
              className="rounded-full"
              disabled={ownDrop.isActing}
              onClick={() => closeDialog(false)}
            >
              {ui('keepTheAnnouncement')}
            </Button>
            <Button
              variant="destructive"
              className="rounded-full"
              disabled={ownDrop.isActing}
              onClick={() => void confirmWithdraw()}
            >
              {ownDrop.isActing ? ui('withdrawing') : ui('withdrawTheAnnouncement')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

const DROP_STATE_LABELS: Record<DropState, string> = {
  announced: 'Announced',
  live: 'Live',
  ended_sold_out: 'Sold out',
  ended_closed: 'Ended',
  ended_cancelled: 'Cancelled',
};

const DROP_STATE_GUIDANCE: Record<DropState, string> = {
  announced:
    "The drop's terms are locked at launch. Buyers can prepare, but nothing can be purchased until the service's clock opens the window.",
  live: 'The window is open. FCFS is a race — the service answers instantly, and every number below is its truth, not an estimate.',
  ended_sold_out:
    'Every unit was paid for. Listings release only after the drop ends — you can return the remainder to your shop below (there is none to return for a sell-out, but the release also clears the drop binding).',
  ended_closed:
    'The scheduled end passed. Listings release only after the drop ends — return the unsold stock to your shop below.',
  ended_cancelled:
    'You cancelled this drop. Paid orders continue through normal fulfillment; the public drop page shows it as cancelled.',
};

function DropMissionControlPanel({ ownDrop, drop }: { ownDrop: UseOwnDropResult; drop: MarketplaceSellerDrop }) {
  const ui = useTranslations('DropMissionControl');
  const countdown = useDropStudioCountdown(drop.startsAt, drop.endsAt ?? null, ownDrop.offsetMs);
  const isEnded = DROP_ENDED_STATES.includes(drop.state);
  const isCancellable = DROP_CANCELLABLE_STATES.includes(drop.state);
  const paidShare = drop.totalQuantity > 0 ? Math.min(1, drop.paidQuantity / drop.totalQuantity) : 0;

  const countdownText =
    drop.state === 'announced'
      ? `Starts in ${countdown.label}`
      : drop.state === 'live'
        ? drop.endsAt
          ? `Ends in ${countdown.label}`
          : 'No scheduled end — runs until sell-out or cancel'
        : 'The window is closed.';

  return (
    <div className="flex flex-col gap-6">
      <Card className="rounded-md p-0">
        <CardContent className="flex flex-col gap-4 p-6">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant={drop.state === 'live' ? 'default' : isEnded ? 'outline' : 'secondary'}>
              {DROP_STATE_LABELS[drop.state]}
            </Badge>
            <span className="inline-flex items-center gap-1.5 font-mono text-sm tabular-nums">
              <Clock3 className="size-4 text-brand" aria-hidden />
              <span aria-hidden>{countdownText}</span>
            </span>
            <span aria-live="polite" className="sr-only">
              {drop.state === 'announced'
                ? ui('dropStartsInAnnouncedlabel', { announcedLabel: String(countdown.announcedLabel) })
                : drop.state === 'live' && drop.endsAt
                  ? ui('dropEndsInAnnouncedlabel', { announcedLabel: String(countdown.announcedLabel) })
                  : countdownText}
            </span>
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {DROP_STATE_GUIDANCE[drop.state]}
          </Typography>

          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <DropMissionControlStat label={ui('remaining')} value={drop.remaining.toLocaleString('en-US')} />
            <DropMissionControlStat label={ui('paidUnits')} value={drop.paidQuantity.toLocaleString('en-US')} />
            <DropMissionControlStat label={ui('buyers')} value={drop.buyerCount.toLocaleString('en-US')} />
            <DropMissionControlStat label={ui('total')} value={drop.totalQuantity.toLocaleString('en-US')} />
          </dl>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-sm">
              <Typography as="span" className="text-sm text-muted-foreground">
                {ui('paid')} {drop.paidQuantity.toLocaleString('en-US')} {ui('of')}{' '}
                {drop.totalQuantity.toLocaleString('en-US')}
              </Typography>
              <Typography as="span" className="text-sm text-muted-foreground">
                {Math.round(paidShare * 100)}%
              </Typography>
            </div>
            <div
              role="progressbar"
              aria-label={ui('paidUnitsOutOfTheDropTotal')}
              aria-valuemin={0}
              aria-valuemax={drop.totalQuantity}
              aria-valuenow={drop.paidQuantity}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-brand transition-[width] duration-500 motion-reduce:transition-none"
                style={{ width: `${paidShare * 100}%` }}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {isEnded && <DropMissionControlResults drop={drop} />}
      {isEnded && <DropMissionControlRelease ownDrop={ownDrop} />}
      {isCancellable && <DropMissionControlKillSwitch ownDrop={ownDrop} state={drop.state} />}
    </div>
  );
}

function DropMissionControlStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[11px] leading-4 font-medium tracking-[1.2px] text-muted-foreground uppercase">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function DropMissionControlResults({ drop }: { drop: MarketplaceSellerDrop }) {
  const ui = useTranslations('DropMissionControl');
  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <Typography as="h2" className="text-lg font-semibold">
          {ui('results')}
        </Typography>
        <SettingsSectionContent>
          <Typography as="p" className="text-sm">
            {ui('finalPaidCount')}{' '}
            <span className="font-semibold tabular-nums">{drop.paidQuantity.toLocaleString('en-US')}</span>
          </Typography>
          {drop.state === 'ended_sold_out' && (
            <Typography as="p" className="text-sm">
              {ui('soldOut')} {drop.paidQuantity.toLocaleString('en-US')}/{drop.totalQuantity.toLocaleString('en-US')}{' '}
              {ui('paid2')}
            </Typography>
          )}
          <Typography as="p" className="text-sm">
            {drop.paidQuantity > 0
              ? ui('editions1Value1Issued', { value1: String(drop.paidQuantity.toLocaleString('en-US')) })
              : ui('noEditionsIssuedEditionsNumberPaidOrdersOnly')}
          </Typography>
        </SettingsSectionContent>
      </CardContent>
    </Card>
  );
}

function DropMissionControlRelease({ ownDrop }: { ownDrop: UseOwnDropResult }) {
  const ui = useTranslations('DropMissionControl');
  const [message, setMessage] = useState<string | null>(null);
  const release = async () => {
    const outcome = await ownDrop.releaseListings();
    if (outcome.ok) {
      setMessage(null);
      toast({ title: ui('listingsReleased'), description: ui('theRemainingUnsoldStockIsBackInYour') });
    } else {
      setMessage(outcome.message);
    }
  };
  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <Typography as="h2" className="text-lg font-semibold">
          {ui('releaseListings')}
        </Typography>
        <SettingsSectionContent>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('returnsTheRemainingUnsoldStockToYourShop')}
          </Typography>
          <Button className="w-fit rounded-full" disabled={ownDrop.isActing} onClick={() => void release()}>
            <PackageOpen className="size-4" />
            {ownDrop.isActing ? ui('releasing') : ui('releaseListings')}
          </Button>
          {message && (
            <Typography as="p" role="alert" className="text-sm text-destructive">
              {message}
            </Typography>
          )}
        </SettingsSectionContent>
      </CardContent>
    </Card>
  );
}

const CANCEL_CONFIRM_WORD = 'CANCEL';

/** Before launch the kill switch is the owner's "Withdraw announcement": the same `drop.cancel`. */
const KILL_SWITCH_COPY = {
  announced: {
    heading: 'Withdraw announcement',
    action: 'Withdraw announcement',
    dialogTitle: 'Withdraw this announcement?',
    confirm: 'Withdraw the announcement',
    pending: 'Withdrawing…',
    toastTitle: 'Announcement withdrawn',
  },
  live: {
    heading: 'Kill switch',
    action: 'Cancel drop',
    dialogTitle: 'Cancel this drop?',
    confirm: 'Cancel the drop',
    pending: 'Cancelling…',
    toastTitle: 'Drop cancelled',
  },
};

function DropMissionControlKillSwitch({ ownDrop, state }: { ownDrop: UseOwnDropResult; state: DropState }) {
  const ui = useTranslations('DropMissionControl');
  const copy = state === 'announced' ? KILL_SWITCH_COPY.announced : KILL_SWITCH_COPY.live;
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const closeDialog = (open: boolean) => {
    if (ownDrop.isActing) return;
    setIsDialogOpen(open);
    if (!open) {
      setConfirmText('');
      setMessage(null);
    }
  };

  const confirmCancel = async () => {
    const outcome = await ownDrop.cancel();
    if (outcome.ok) {
      setIsDialogOpen(false);
      setConfirmText('');
      setMessage(null);
      toast({ title: copy.toastTitle, description: ui('theDropIsEndedPaidOrdersContinueThrough') });
    } else {
      // CAS conflict included: fresh state was refetched by the hook — the
      // dialog stays open with the honest explanation so the seller can
      // review the new numbers and confirm again.
      setMessage(outcome.message);
    }
  };

  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <Typography as="h2" className="text-lg font-semibold">
          {copy.heading}
        </Typography>
        <SettingsSectionContent>
          <Typography as="p" className="text-sm text-muted-foreground">
            {state === 'live'
              ? ui('abortingALiveDropRefusesNewCheckoutsImmediately')
              : ui('cancellingBeforeLaunchEndsTheDropCleanlyIt')}
          </Typography>
          <Button
            variant="destructive"
            className="w-fit rounded-full"
            disabled={ownDrop.isActing}
            onClick={() => setIsDialogOpen(true)}
          >
            <OctagonX className="size-4" />
            {copy.action}
          </Button>
        </SettingsSectionContent>
      </CardContent>

      <Dialog open={isDialogOpen} onOpenChange={closeDialog}>
        <DialogContent className="border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{copy.dialogTitle}</DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-2">
                <span>{ui('honestlyWhatHappens')}</span>
                <ul className="list-disc pl-5 text-sm">
                  <li>{ui('theDropEndsAsCancelledAndNewCheckouts')}</li>
                  <li>{ui('ordersAlreadyPaidContinueThroughNormalFulfillmentCancelling')}</li>
                  <li>{ui('thePublicDropPageShowsTheCancellationNo')}</li>
                  <li>{ui('thisCannotBeUndone')}</li>
                </ul>
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="drop-cancel-confirm" className="text-sm">
              {ui('type')} {CANCEL_CONFIRM_WORD} {ui('toConfirm')}
            </Label>
            <Input
              theme="dashed"
              id="drop-cancel-confirm"
              value={confirmText}
              onChange={(event) => setConfirmText(event.target.value)}
              placeholder={CANCEL_CONFIRM_WORD}
              autoComplete="off"
              disabled={ownDrop.isActing}
            />
          </div>
          {message && (
            <Typography as="p" role="alert" className="text-sm text-destructive">
              {message}
            </Typography>
          )}
          <DialogFooter>
            <Button
              variant="secondary"
              className="rounded-full"
              disabled={ownDrop.isActing}
              onClick={() => closeDialog(false)}
            >
              {ui('keepTheDrop')}
            </Button>
            <Button
              variant="destructive"
              className="rounded-full"
              disabled={ownDrop.isActing || confirmText !== CANCEL_CONFIRM_WORD}
              onClick={() => void confirmCancel()}
            >
              {ownDrop.isActing ? copy.pending : copy.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
