import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { MarketplaceDashboard } from '@/templates/Marketplace/MarketplaceDashboard';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceDashboardPage');
  return gatedMarketplaceMetadata(
    ui('sellerStudioPubkyMarket'),
    ui('manageYourShopListingsAndSalesOnPubky'),
    MARKETPLACE_ROUTES.DASHBOARD,
  );
}

export default function MarketplaceDashboardPage() {
  return <MarketplaceDashboard />;
}
