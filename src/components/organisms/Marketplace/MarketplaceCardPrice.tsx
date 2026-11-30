'use client';

import { useLocale } from 'next-intl';
import { formatCommerceMoney } from '@/libs/commerce/format';
import type { CommerceMoney } from '@/libs/commerce/transaction-contracts';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';

/**
 * A listing price on a card: always in the listing's own currency, with the
 * buyer's optional converted hint beside it.
 */
export function MarketplaceCardPrice({ money }: { money: CommerceMoney }) {
  const displayLocale = useLocale();
  return (
    <span>
      {formatCommerceMoney(money, displayLocale)}
      <MarketplaceIndicativePrice money={money} className="ml-2 font-normal" />
    </span>
  );
}
