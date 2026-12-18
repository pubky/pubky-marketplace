'use client';

import Link from 'next/link';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getMarketplaceShopRoute, MARKETPLACE_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import { getShopBaseUrl } from '@/config/base-path';
import { CopyField } from '@/molecules/Marketplace/CopyField';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useStoreSetupStore } from '@/stores/storeSetup/storeSetup.store';

export function MarketplaceFinishSetupPanel({
  catalogEmpty,
  sellingHeld = false,
}: {
  catalogEmpty: boolean;
  sellingHeld?: boolean;
}) {
  const ui = useTranslations('StoreClaim');
  const productText = useTranslations('ProductCopy');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const dismissedSellers = useStoreSetupStore((state) => state.dismissedSellers);
  const dismiss = useStoreSetupStore((state) => state.dismissFinishPanel);
  const state = useStoreState();
  if (
    state.kind !== 'claimed' ||
    state.source !== 'claim' ||
    currentUserPubky !== state.seller ||
    !catalogEmpty ||
    dismissedSellers.includes(state.seller)
  ) {
    return null;
  }

  const shopUrl = `${getShopBaseUrl()}${getMarketplaceShopRoute(state.seller)}`;

  return (
    <Card
      className="rounded-md bg-brand/5 p-0"
      data-surface="marketplace-finish-setup-panel"
      data-testid="finish-setup-panel"
    >
      <CardContent className="relative flex flex-col gap-5 p-6">
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-3 right-3"
          aria-label={ui('finishDismiss')}
          onClick={() => dismiss(state.seller)}
        >
          <X className="size-4" />
        </Button>
        <div className="pr-8">
          <Typography as="h2" className="text-xl font-semibold">
            {ui('finishTitle')}
          </Typography>
        </div>
        <ol className="flex list-decimal flex-col gap-4 pl-5">
          <li>
            {sellingHeld ? (
              <span aria-disabled="true" className="font-medium text-muted-foreground">
                {ui('finishCreateListing')}
              </span>
            ) : (
              <Link href={MARKETPLACE_ROUTES.SELL} className="font-medium text-brand hover:underline">
                {ui('finishCreateListing')}
              </Link>
            )}
          </li>
          <li>
            <Typography as="p">
              {ui.rich('finishGetPaid', {
                settings: (chunks) => (
                  <Link href={MARKETPLACE_ROUTES.SETTINGS} className="font-medium text-brand hover:underline">
                    {chunks}
                  </Link>
                ),
              })}
            </Typography>
          </li>
          <li>
            <Typography as="p" className="mb-2 font-medium">
              {ui('finishCopyShopLink')}
            </Typography>
            <CopyField
              label={ui('finishShopLink')}
              copyLabel={productText('copy')}
              value={shopUrl}
              copiedMessage={ui('finishShopLinkCopied')}
            />
          </li>
        </ol>
        <Typography as="p" className="text-sm text-muted-foreground">
          {ui.rich('finishRemoveEnv', {
            tokenVariable: 'STORE_CLAIM_TOKEN',
            linkVariable: 'STORE_SETUP_LINK',
            token: (chunks) => <code>{chunks}</code>,
            link: (chunks) => <code>{chunks}</code>,
          })}
        </Typography>
      </CardContent>
    </Card>
  );
}
