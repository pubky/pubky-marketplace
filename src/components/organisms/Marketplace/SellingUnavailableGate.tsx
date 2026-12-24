'use client';

import { Store } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { getMarketplaceHomeRoute } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { useSellingAvailability } from '@/hooks/useSellingAvailability/useSellingAvailability';
import { InfoHint } from '@/molecules/InfoHint/InfoHint';
import { SellingUnavailableHint } from '@/molecules/Marketplace/SellingUnavailableNotice';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';

/**
 * Wraps a seller page (the studio, Sell, drops, store connections, Get paid). Where selling is
 * blocked it shows the one line, the info icon, the way out (update the shop country, when that is
 * the reason) and a way back to the Market (or shop in store mode) instead of the page;
 * everywhere else it renders the page untouched. While the visitor's region is still being read it
 * shows nothing rather than flashing the studio.
 */
export function SellingUnavailableGate({ children, whileHeld }: { children: ReactNode; whileHeld?: ReactNode }) {
  const productText = useTranslations('ProductCopy');
  const selling = useSellingAvailability();
  const storeState = useStoreState();

  if (!selling.held) return <>{children}</>;

  return (
    <MarketplaceContentLayout className="marketplace-surface">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        {selling.blocked && selling.sellingMessage && selling.info && (
          <Card className="rounded-md p-0" data-testid="selling-unavailable">
            <CardContent className="flex flex-col items-center gap-4 p-8 text-center">
              <Store className="size-10 text-muted-foreground" aria-hidden="true" />
              <div role="status" className="flex items-center gap-2">
                <Heading level={1} size="md">
                  {selling.sellingMessage}
                </Heading>
                <InfoHint label={productText('aboutThisLimit')}>{selling.info}</InfoHint>
              </div>
              <SellingUnavailableHint selling={selling} />
              <Button asChild variant="secondary" className="rounded-full">
                <Link href={getMarketplaceHomeRoute(storeState)} overrideDefaults>
                  {storeState.kind !== 'off' ? productText('backToTheShop') : productText('backToTheMarket')}
                </Link>
              </Button>
            </CardContent>
          </Card>
        )}
        {whileHeld}
      </Container>
    </MarketplaceContentLayout>
  );
}
