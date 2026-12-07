import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceSell } from '@/templates/Marketplace/MarketplaceSell';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSellPage');
  return gatedMarketplaceMetadata(ui('sellPubkyMarket'), ui('createAListingOnPubkyMarket'), MARKETPLACE_ROUTES.SELL);
}

export default function MarketplaceSellPage() {
  return (
    <SellingUnavailableGate>
      <MarketplaceSell />
    </SellingUnavailableGate>
  );
}
