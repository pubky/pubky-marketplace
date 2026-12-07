import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceInventory } from '@/templates/Marketplace/MarketplaceInventory';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceDashboardInventoryPage');
  return gatedMarketplaceMetadata(
    ui('inventoryPubkyMarket'),
    ui('viewAndSetListingStockOnPubkyMarket'),
    MARKETPLACE_ROUTES.INVENTORY,
  );
}

export default function MarketplaceInventoryPage() {
  return (
    <SellingUnavailableGate>
      <MarketplaceInventory />
    </SellingUnavailableGate>
  );
}
