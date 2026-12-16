'use client';

import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import { type CommerceAdapterMode, isLocksPaykitCommerceMode } from '@/config/commerce';

/**
 * Pre-purchase notice on a Locks-guarded digital listing. Purely
 * informational: the payment itself happens after checkout, from the order
 * (see `MarketplacePaymentStatusCard`), where the transaction service
 * independently verifies the Locks entitlement before the order advances.
 */
export function MarketplaceDigitalDeliveryNotice({ adapterMode }: { adapterMode: CommerceAdapterMode }) {
  const ui = useTranslations('MarketplaceDigitalDeliveryNotice');
  return (
    <Card className="gap-4 rounded-md p-0">
      <CardContent className="flex items-start gap-3 p-6">
        <div className="rounded-full bg-brand/15 p-2 text-brand">
          <KeyRound className="size-5" />
        </div>
        <div>
          <Typography as="h2" className="font-semibold">
            {ui('locksProtectedDigitalDelivery')}
          </Typography>
          <Typography as="p" className="text-sm text-muted-foreground">
            {isLocksPaykitCommerceMode(adapterMode)
              ? ui('afterCheckoutApproveTheBitcoinPaymentInYour')
              : ui('purchasesOfThisDigitalItemAreUnavailableHere')}
          </Typography>
        </div>
      </CardContent>
    </Card>
  );
}
