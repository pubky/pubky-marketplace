import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { MarketplaceAccountSettings } from '@/organisms/Marketplace/MarketplaceAccountSettings';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplacePaymentSettings } from '@/templates/Marketplace/MarketplacePaymentSettings';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceSettingsPage');
  return gatedMarketplaceMetadata(
    ui('shopSettingsPubkyMarket'),
    ui('manageYourMarketAccountDeliveryAddressesAndPayment'),
    MARKETPLACE_ROUTES.SETTINGS,
  );
}

export default function MarketplacePaymentSettingsPage() {
  return (
    <SellingUnavailableGate whileHeld={<MarketplaceAccountSettings />}>
      <MarketplacePaymentSettings />
    </SellingUnavailableGate>
  );
}
