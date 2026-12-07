import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceShippingSettings as default } from '@/templates/Marketplace/MarketplaceShippingSettings';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSettingsShippingPage');
  return gatedMarketplaceMetadata(
    ui('shippingPresetsPubkyMarket'),
    ui('manageTheReusableShippingOptionTemplatesSavedOn'),
    MARKETPLACE_ROUTES.SETTINGS_SHIPPING,
  );
}
