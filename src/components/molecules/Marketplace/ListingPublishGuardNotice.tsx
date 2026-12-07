'use client';

import { useTranslations } from 'next-intl';
import {
  getMarketplacePaymentSettingsRoute,
  getMarketplaceShippingSettingsRoute,
  MARKETPLACE_ROUTES,
} from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import {
  type ListingPublishBlockReason,
  rememberListingComposerReturnTo,
} from '@/libs/commerce/listing-publish-guards';
import { MarketplaceSessionConnectDialog } from '@/organisms/Marketplace/MarketplaceSessionConnectDialog';
import { PaykitOutageNotice } from './PaykitOutageNotice';

export function ListingPublishGuardNotice({
  reason,
  surface,
  id,
  density = 'banner',
  returnTo,
  onSessionConnected,
  onLeaveForSettings,
}: {
  reason: ListingPublishBlockReason;
  surface: string;
  id?: string;
  density?: 'banner' | 'action';
  returnTo?: string;
  onSessionConnected?: () => void | Promise<void>;
  /** Called when the seller follows a settings link, before the composer unmounts. */
  onLeaveForSettings?: () => void;
}) {
  const ui = useTranslations('ListingPublishGuardNotice');
  const block = useTranslations('ListingPublishBlock');
  if (reason === 'paykit-unreachable') {
    return (
      <PaykitOutageNotice
        audience="seller"
        surface={surface}
        id={id}
        className={`flex items-start gap-3 rounded-md bg-brand/5 ${density === 'action' ? 'p-3' : 'p-4'}`}
      />
    );
  }
  const needsSession = reason === 'session' || reason === 'unverified';
  const composerPath = returnTo ?? MARKETPLACE_ROUTES.SELL;
  const leaveForSettings = () => {
    rememberListingComposerReturnTo(composerPath);
    onLeaveForSettings?.();
  };

  return (
    <div
      role="alert"
      id={id}
      data-surface={surface}
      className={
        density === 'action'
          ? 'rounded-md border border-amber-500/40 bg-amber-500/10 p-3'
          : 'rounded-md border border-amber-500/40 bg-amber-500/10 p-4'
      }
      tabIndex={-1}
    >
      <Typography as="p" className="font-semibold">
        {block(`${reason}Title`)}
      </Typography>
      <Typography as="p" className="mt-1 text-sm text-muted-foreground">
        {block(`${reason}Body`)}
      </Typography>
      {reason === 'no-method' ? (
        <Button asChild variant="link" className="mt-2 h-auto p-0">
          <Link href={getMarketplacePaymentSettingsRoute(composerPath)} overrideDefaults onClick={leaveForSettings}>
            {ui('paymentSettings')}
          </Link>
        </Button>
      ) : reason === 'no-delivery-key' ? (
        <Button asChild variant="link" className="mt-2 h-auto p-0">
          <Link href={getMarketplaceShippingSettingsRoute(composerPath)} overrideDefaults onClick={leaveForSettings}>
            {ui('createDeliveryKey')}
          </Link>
        </Button>
      ) : needsSession ? (
        <div className="mt-3">
          <MarketplaceSessionConnectDialog
            triggerLabel={block('enableSelling')}
            intent="sell"
            onConnected={onSessionConnected}
          />
        </div>
      ) : null}
    </div>
  );
}
