import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceOffers as default } from '@/templates/Marketplace/MarketplaceOffers';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceOffersPage');
  return gatedMarketplaceMetadata(
    ui('offersPubkyMarket'),
    ui('manageOffersYouHaveMadeAndReceivedOn'),
    MARKETPLACE_ROUTES.OFFERS,
  );
}
