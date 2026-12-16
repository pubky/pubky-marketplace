import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceInventoryAutomations } from '@/templates/Marketplace/MarketplaceInventoryAutomations';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceDashboardInventoryAutomationsPage');
  return gatedMarketplaceMetadata(
    ui('automationsPubkyMarket'),
    ui('manageShopSessionsAndWebhookEndpointsOnPubky'),
    MARKETPLACE_ROUTES.INVENTORY_AUTOMATIONS,
  );
}

export default function MarketplaceInventoryAutomationsPage() {
  return (
    <SellingUnavailableGate>
      <MarketplaceInventoryAutomations />
    </SellingUnavailableGate>
  );
}
