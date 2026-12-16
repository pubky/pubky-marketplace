import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceNotifications as default } from '@/templates/Marketplace/MarketplaceNotifications';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceNotificationsPage');
  return gatedMarketplaceMetadata(
    ui('notificationsPubkyMarket'),
    ui('yourPubkyMarketNotifications'),
    MARKETPLACE_ROUTES.NOTIFICATIONS,
  );
}
