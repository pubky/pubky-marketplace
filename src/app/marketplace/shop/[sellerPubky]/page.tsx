import { notFound } from 'next/navigation';
import type { Metadata as NextMetadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getMarketplaceShopRoute } from '@/app/routes';
import { localizedMetadata } from '@/i18n/metadata';
import { buildShopDescription, buildShopTitle, MARKETPLACE_STATIC_SEO } from '@/libs/commerce/seo';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { fetchShopForMetadata } from '@/libs/og/ogCommerceData';
import { MarketplaceShop } from '@/templates/Marketplace/MarketplaceShop';

// Dynamic rendering keeps shop metadata bounded to fetchShopForMetadata's
// 60-second in-process TTL + single-flight cache; prerendering would pin stale copy.
export const dynamic = 'force-dynamic';

export interface MarketplaceShopPageProps {
  params: Promise<{
    sellerPubky: string;
  }>;
}

/**
 * Dynamic metadata for a shop page, built strictly from the canonical
 * `shop.json` record on the seller's homeserver (shared with the
 * `opengraph-image` route via `fetchShopForMetadata`'s 60-second bounded
 * in-process TTL and single-flight cache; missing records retry after 15
 * seconds). The preview image comes from the dynamic `opengraph-image` /
 * `twitter-image` file convention (`omitImages`). A missing/unparseable record
 * falls back to the static marketplace copy. A shop with no bio emits
 * `description: null`, suppressing the app's generic tagline rather than
 * inventing shop copy.
 */
export async function generateMetadata({ params }: MarketplaceShopPageProps): Promise<NextMetadata> {
  const { sellerPubky } = await params;
  const canonical = getMarketplaceShopRoute(sellerPubky);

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

  const result = await fetchShopForMetadata(sellerPubky);
  if (result.kind !== 'found') return fallback();

  const title = buildShopTitle(result.record);
  const description = buildShopDescription(result.record);
  const { openGraph, twitter, alternates } = await localizedMetadata({
    title,
    description,
    url: canonical,
    omitImages: true,
  });

  return { title, description: description || null, openGraph, twitter, alternates };
}

export default async function MarketplaceShopPage({ params }: MarketplaceShopPageProps) {
  const { sellerPubky } = await params;
  if (!commercePubkySchema.safeParse(sellerPubky).success) notFound();
  return <MarketplaceShop sellerPubky={sellerPubky} />;
}
