import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceAddressSettings as default } from '@/templates/Marketplace/MarketplaceAddressSettings';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSettingsAddressesPage');
  return gatedMarketplaceMetadata(
    ui('deliveryAddressesPubkyMarket'),
    ui('manageTheDeliveryAddressesSavedPrivatelyOnThis'),
    MARKETPLACE_ROUTES.SETTINGS_ADDRESSES,
  );
}
