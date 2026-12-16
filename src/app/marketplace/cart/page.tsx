import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceCart as default } from '@/templates/Marketplace/MarketplaceCart';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceCartPage');
  return gatedMarketplaceMetadata(ui('cartPubkyMarket'), ui('yourPubkyMarketCart'), MARKETPLACE_ROUTES.CART);
}
