import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceOrders as default } from '@/templates/Marketplace/MarketplaceOrders';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceOrdersPage');
  return gatedMarketplaceMetadata(
    ui('ordersPubkyMarket'),
    ui('trackYourPubkyMarketPurchasesAndSales'),
    MARKETPLACE_ROUTES.ORDERS,
  );
}
