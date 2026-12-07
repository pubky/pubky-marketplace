import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { MarketplaceMyShop } from '@/templates/Marketplace/MarketplaceMyShop';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceStorefrontPage');
  return gatedMarketplaceMetadata(
    ui('storefrontPubkyMarket'),
    ui('manageYourStorefrontOnPubkyMarket'),
    MARKETPLACE_ROUTES.MY_SHOP,
  );
}

export default function MarketplaceStorefrontPage() {
  return <MarketplaceMyShop />;
}
