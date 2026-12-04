import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceStoreConnections } from '@/templates/Marketplace/MarketplaceStoreConnections';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSettingsStoreConnectionsPage');
  return gatedMarketplaceMetadata(
    ui('storeConnectionsPubkyMarket'),
    ui('connectYourWoocommerceOrShopifyStoreToPubky'),
    MARKETPLACE_ROUTES.SETTINGS_STORE_CONNECTIONS,
  );
}

export default function MarketplaceStoreConnectionsPage() {
  return (
    <SellingUnavailableGate>
      <MarketplaceStoreConnections />
    </SellingUnavailableGate>
  );
}
