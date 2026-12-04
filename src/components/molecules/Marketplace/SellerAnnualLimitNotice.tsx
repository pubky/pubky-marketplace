'use client';

import { useTranslations } from 'next-intl';
import { Typography } from '@/atoms/Typography/Typography';
import type { MarketplaceSellerAnnualLimit } from '@/core/services/marketplace/marketplace-projections';
import { InfoHint } from '@/molecules/InfoHint/InfoHint';

const euro = new Intl.NumberFormat('en', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

function euros(cents: number): string {
  return euro.format(cents / 100);
}

/**
 * A seller's counters under the EU annual limit (legal launch plan C4): shown only to sellers
 * resident in the EU, with one line on why, and a prompt to re-confirm a private status once the
 * seller's sales to EU buyers reach the same numbers.
 */
export function SellerAnnualLimitNotice({ limit }: { limit: MarketplaceSellerAnnualLimit }) {
  const ui = useTranslations('SellerAnnualLimitNotice');
  const showCounters = limit.residentInEu && limit.sales !== undefined && limit.eurCents !== undefined;
  if (!showCounters && !limit.reconfirmationRequired) return null;

  return (
    <div className="grid gap-2 rounded-md border p-4" data-testid="seller-annual-limit">
      {showCounters && (
        <div className="flex items-center gap-1.5">
          <Typography as="p" className="text-sm font-medium" data-testid="seller-annual-limit-counters">
            {ui('salesThisYear')} {limit.sales} {ui('of')} {limit.salesLimit}, {euros(limit.eurCents ?? 0)} {ui('of')}{' '}
            {euros(limit.eurLimitCents ?? 0)}
          </Typography>
          <InfoHint label={ui('aboutTheYearlyLimit')} data-testid="seller-annual-limit-info">
            {ui('sellersBasedInTheEuCanMakeSaleslimit', {
              salesLimit: String(limit.salesLimit),
              value2: String(euros(limit.eurLimitCents ?? 0)),
            })}
          </InfoHint>
        </div>
      )}
      {limit.reconfirmationRequired && (
        <Typography as="p" className="text-sm font-medium" role="status" data-testid="seller-annual-limit-reconfirm">
          {ui('youVeSold')} {limit.euBuyerSales} {ui('timesToBuyersInTheEuConfirmBelow')}
        </Typography>
      )}
    </div>
  );
}
