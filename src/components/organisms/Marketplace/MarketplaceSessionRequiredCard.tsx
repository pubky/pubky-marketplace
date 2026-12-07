'use client';

import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Heading } from '@/atoms/Heading/Heading';
import { Typography } from '@/atoms/Typography/Typography';
import { MarketplaceSessionConnectDialog } from './MarketplaceSessionConnectDialog';

/**
 * Shows static approval copy on durable marketplace surfaces when the durable
 * transport reports `isMarketplaceSessionRequiredError`, naming the signer that
 * approves the grant link (`useMarketplaceApprovalSigner`). Sandbox surfaces
 * never see this card because they do not use the durable transport.
 */
export function MarketplaceSessionRequiredCard({
  onConnected,
  note,
  intent = 'buy',
}: {
  onConnected?: () => void | Promise<void>;
  note?: string;
  intent?: 'buy' | 'sell';
}) {
  const ui = useTranslations('MarketplaceSessionRequiredCard');
  return (
    <div
      role="alert"
      className="flex min-h-56 flex-col items-center justify-center gap-4 rounded-md border border-dashed px-6 py-8 text-center"
    >
      <KeyRound className="size-10 text-muted-foreground" />
      <div>
        <Heading level={2} size="md">
          {intent === 'sell' ? ui('enableSelling') : ui('enablePurchases')}
        </Heading>
        <Typography as="p" className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
          {intent === 'sell'
            ? ui('manageYourListingsOrdersAndOffersWithOne')
            : ui('buyBidAndMakeOffersWithOneApproval')}
        </Typography>
        {note ? (
          <Typography as="p" className="mx-auto max-w-lg text-sm text-muted-foreground">
            {note}
          </Typography>
        ) : null}
      </div>
      <MarketplaceSessionConnectDialog triggerLabel="Authorize" onConnected={onConnected} intent={intent} />
    </div>
  );
}
