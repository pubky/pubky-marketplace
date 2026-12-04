import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { getStoreConnectionCatalogRoute } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceConnectorCatalog } from '@/templates/Marketplace/MarketplaceConnectorCatalog';

export interface MarketplaceConnectorCatalogPageProps {
  params: Promise<{
    connectionId: string;
  }>;
}

// Seller-only: generic copy, nothing about the store belongs in the preview.
export async function generateMetadata({ params }: MarketplaceConnectorCatalogPageProps) {
  const ui = await getTranslations('RouteMarketplaceSettingsStoreConnectionsConnectionIdPage');
  const { connectionId } = await params;
  return gatedMarketplaceMetadata(
    ui('storeProductsPubkyMarket'),
    ui('chooseWhichProductsOfYourStoreToAlso'),
    getStoreConnectionCatalogRoute(connectionId),
  );
}

export default async function MarketplaceConnectorCatalogPage({ params }: MarketplaceConnectorCatalogPageProps) {
  const { connectionId } = await params;
  return (
    <SellingUnavailableGate>
      <MarketplaceConnectorCatalog connectionId={connectionId} />
    </SellingUnavailableGate>
  );
}
