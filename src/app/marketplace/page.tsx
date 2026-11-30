import type { Metadata as NextMetadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { APP_ROUTES } from '@/app/routes';
import { localizedMetadata } from '@/i18n/metadata';
import { MARKETPLACE_STATIC_SEO } from '@/libs/commerce/seo';
import { fetchMarketplaceCatalogForSsr } from '@/libs/og/ogCatalogData';
import { Marketplace } from '@/templates/Marketplace/Marketplace';

/**
 * ISR window matching listing/shop OG (`OG_COMMERCE_REVALIDATE`). Segment
 * config must be a statically-analyzable literal — Next won't resolve an
 * imported constant here.
 */
export const revalidate = 300;

/**
 * Static marketplace-specific metadata for the browse home. The preview image
 * is the branded card from this segment's `opengraph-image` file convention
 * (`omitImages`); auth-gated nested routes reference the same image route
 * explicitly via `gatedMarketplaceMetadata`.
 */
export async function generateMetadata(): Promise<NextMetadata> {
  const t = await getTranslations('SiteMetadata');
  const description = t('description');
  const { openGraph, twitter, alternates } = await localizedMetadata({
    title: MARKETPLACE_STATIC_SEO.title,
    description,
    url: APP_ROUTES.MARKETPLACE,
    omitImages: true,
  });

  return {
    title: MARKETPLACE_STATIC_SEO.title,
    description,
    openGraph,
    twitter,
    alternates,
  };
}

export default async function MarketplacePage() {
  const { listings, shops } = await fetchMarketplaceCatalogForSsr();
  return <Marketplace initialListings={listings} initialShops={shops} />;
}
