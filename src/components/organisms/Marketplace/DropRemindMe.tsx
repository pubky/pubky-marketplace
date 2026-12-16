'use client';

import { BellRing, CalendarPlus, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Typography } from '@/atoms/Typography/Typography';
import { useCommerceShopFollow } from '@/hooks/useCommerceShopFollow/useCommerceShopFollow';
import { buildDropCalendarIcs } from '@/hooks/useMarketplaceDrop/drop-ics';
import type { CommerceDropRecord } from '@/libs/commerce/marketplace-records';
import type { MarketplacePublicDrop } from '@/services/marketplace/marketplace';

export interface DropRemindMeProps {
  record: CommerceDropRecord;
  /** Authoritative schedule when registered; the ICS uses it over the record. */
  projection: MarketplacePublicDrop | null;
  /** Absolute URL of this drop page for the calendar event. */
  dropUrl: string;
}

export function DropRemindMe({ record, projection, dropUrl }: DropRemindMeProps) {
  const ui = useTranslations('DropRemindMe');
  const follow = useCommerceShopFollow(record.ownerPubky);

  const downloadCalendarFile = () => {
    const startsAtIso = projection?.startsAt ?? record.startsAt;
    const endsAtIso = projection?.endsAt ?? record.endsAt ?? null;
    const ics = buildDropCalendarIcs({
      uid: `${record.ownerPubky}:${record.dropId}`,
      title: ui('dropTitle', { title: String(record.title) }),
      description: ui('titleStartsDropurl', { title: String(record.title), dropUrl: String(dropUrl) }),
      startsAtMs: Date.parse(startsAtIso),
      endsAtMs: endsAtIso ? Date.parse(endsAtIso) : null,
      url: dropUrl,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `drop-${record.dropId}.ics`;
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  };

  return (
    <section aria-label={ui('remindMe')} className="flex flex-col gap-3 rounded-md bg-card p-6">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" className="rounded-full" onClick={downloadCalendarFile}>
          <CalendarPlus className="size-4" />
          {ui('addToCalendarIcs')}
        </Button>
        <Button
          variant={follow.isFollowing ? 'default' : 'secondary'}
          size="sm"
          className="rounded-full"
          aria-pressed={follow.isFollowing}
          disabled={follow.isMutating}
          onClick={() => void follow.toggle()}
        >
          {follow.isMutating ? <LoaderCircle className="size-4 animate-spin" /> : <BellRing className="size-4" />}
          {follow.isFollowing ? ui('watchingThisSeller') : ui('watchThisSeller')}
        </Button>
      </div>
      <Typography as="p" className="text-xs text-muted-foreground">
        {ui('theCalendarAlertFiresFromYourOwnCalendar')}
        {projection ? ' ' + ui('atTheServiceEnforcedStartTime') : ' ' + ui('atTheSellerSStatedStartTimeNot')}.
      </Typography>
    </section>
  );
}
