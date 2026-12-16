import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceCheckout as default } from '@/templates/Marketplace/MarketplaceCheckout';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceCheckoutPage');
  return gatedMarketplaceMetadata(
    ui('checkoutPubkyMarket'),
    ui('payForItemsInYourPubkyMarketCart'),
    MARKETPLACE_ROUTES.CHECKOUT,
  );
}
