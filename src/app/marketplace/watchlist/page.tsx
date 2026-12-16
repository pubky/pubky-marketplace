import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';

export { MarketplaceWatchlist as default } from '@/templates/Marketplace/MarketplaceWatchlist';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceWatchlistPage');
  return gatedMarketplaceMetadata(
    ui('watchlistPubkyMarket'),
    ui('itemsYouAreWatchingOnThePubkyMarket'),
    MARKETPLACE_ROUTES.WATCHLIST,
  );
}
