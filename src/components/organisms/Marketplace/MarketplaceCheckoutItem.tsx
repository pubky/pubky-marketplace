'use client';

import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingRoute } from '@/app/routes';
import { Link } from '@/atoms/Link/Link';
import { useMarketplaceOrderItemMedia } from '@/hooks/useMarketplaceOrderItemMedia/useMarketplaceOrderItemMedia';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { parseListingAggregateId } from '@/libs/commerce/listing-aggregate';
import { MarketplaceProductSummary } from '@/molecules/Marketplace/MarketplaceProductSummary';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

export function MarketplaceCheckoutItem({
  line,
  showEstimate = false,
  orderHref,
}: {
  line: MarketplaceOrder['lines'][number];
  showEstimate?: boolean;
  /** Once the order exists, the item opens it; a small link keeps the listing reachable (#363). */
  orderHref?: string;
}) {
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceCheckoutItem');
  const orders = useTranslations('MarketplaceOffers');
  const coverUrl = useMarketplaceOrderItemMedia(line.listingAggregateId);
  const listing = parseListingAggregateId(line.listingAggregateId);
  const variantDetails = line.variantOptions?.map(({ name, value }) => `${name}: ${value}`);
  const listingHref = listing ? getMarketplaceListingRoute(listing.sellerPubky, listing.listingId) : undefined;

  return (
    <MarketplaceProductSummary
      inset
      title={line.title}
      href={orderHref ?? listingHref}
      linkLabel={orderHref ? orders('viewOrder') : undefined}
      details={
        orderHref && listingHref ? (
          <Link href={listingHref} overrideDefaults className="underline-offset-4 hover:text-brand hover:underline">
            {ui('viewListing')}
          </Link>
        ) : undefined
      }
      imageUrl={coverUrl}
      titleDetails={variantDetails}
      quantity={line.quantity}
      price={
        <>
          {formatCommerceMoney(line.subtotal, displayLocale)}
          {showEstimate && <MarketplaceIndicativePrice money={line.subtotal} className="font-normal" />}
        </>
      }
    />
  );
}
