import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { DropStudioHome } from '@/organisms/Marketplace/DropStudioHome';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSellDropsPage');
  return gatedMarketplaceMetadata(
    ui('dropsPubkyMarket'),
    ui('composeAndRunTimedLimitedReleasesOnPubky'),
    MARKETPLACE_ROUTES.SELL_DROPS,
  );
}

export default function DropStudioPage() {
  return (
    <SellingUnavailableGate>
      <DropStudioHome />
    </SellingUnavailableGate>
  );
}
