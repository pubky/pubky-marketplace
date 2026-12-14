import type { Metadata as NextMetadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getMarketplaceListingRoute } from '@/app/routes';
import { localizedMetadata } from '@/i18n/metadata';
import { buildListingDescription, buildListingTitle, MARKETPLACE_STATIC_SEO } from '@/libs/commerce/seo';
import { fetchListingForMetadata } from '@/libs/og/ogCommerceData';
import { getConfiguredShopOriginOnServer } from '@/libs/runtime-config/runtime-config';
import { MarketplaceListing } from '@/templates/Marketplace/MarketplaceListing';

// Dynamic rendering keeps listing metadata bounded to fetchListingForMetadata's
// 60-second in-process TTL + single-flight cache; prerendering would pin stale copy.
export const dynamic = 'force-dynamic';

export interface MarketplaceListingPageProps {
  params: Promise<{
    sellerPubky: string;
    listingId: string;
  }>;
}

/**
 * Dynamic metadata for a listing page, built strictly from the canonical
 * listing record on the seller's homeserver (shared with the `opengraph-image`
 * route via `fetchListingForMetadata`'s 60-second bounded in-process TTL and
 * single-flight cache; missing/removed records retry after 15 seconds). The
 * preview image comes from the dynamic `opengraph-image` / `twitter-image` file
 * convention, so static images are omitted (`omitImages`). A
 * missing/removed/unparseable record falls back to the static marketplace copy
 * (never inventing listing details), keeping the canonical URL.
 */
export async function generateMetadata({ params }: MarketplaceListingPageProps): Promise<NextMetadata> {
  const { sellerPubky, listingId } = await params;
  const canonical = getMarketplaceListingRoute(sellerPubky, listingId);

  const fallback = async () => {
    const t = await getTranslations('SiteMetadata');
    const description = t('description');
    const { openGraph, twitter, alternates } = await localizedMetadata({
      title: MARKETPLACE_STATIC_SEO.title,
      description,
      url: canonical,
      omitImages: true,
    });
    return {
      title: MARKETPLACE_STATIC_SEO.title,
      description,
      openGraph,
      twitter,
      alternates,
    };
  };

  const result = await fetchListingForMetadata(sellerPubky, listingId);
  if (result.kind !== 'found') return fallback();

  const title = buildListingTitle(result.record);
  const description = buildListingDescription(result.record);
  const { openGraph, twitter, alternates } = await localizedMetadata({
    title,
    description,
    url: canonical,
    omitImages: true,
  });

  return { title, description, openGraph, twitter, alternates };
}

export default async function MarketplaceListingPage({ params }: MarketplaceListingPageProps) {
  const { sellerPubky, listingId } = await params;
  return (
    <MarketplaceListing
      sellerPubky={sellerPubky}
      listingId={listingId}
      shareOrigin={getConfiguredShopOriginOnServer()}
    />
  );
}
