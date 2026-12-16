import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { getMarketplaceListingEditRoute } from '@/app/routes';
import { SellingUnavailableGate } from '@/organisms/Marketplace/SellingUnavailableGate';
import { MarketplaceEditListing } from '@/templates/Marketplace/MarketplaceEditListing';

export interface MarketplaceEditListingPageProps {
  params: Promise<{
    sellerPubky: string;
    listingId: string;
  }>;
}

// Seller-only editor: static generic copy (no record fetch — nothing about the
// listing belongs in this page's preview) and noindex.
export async function generateMetadata({ params }: MarketplaceEditListingPageProps) {
  const ui = await getTranslations('RouteMarketplaceListingSellerPubkyListingIdEditPage');
  const { sellerPubky, listingId } = await params;
  return gatedMarketplaceMetadata(
    ui('editListingPubkyMarket'),
    ui('editYourPubkyMarketListing'),
    getMarketplaceListingEditRoute(sellerPubky, listingId),
  );
}

export default async function MarketplaceEditListingPage({ params }: MarketplaceEditListingPageProps) {
  const { sellerPubky, listingId } = await params;
  return (
    <SellingUnavailableGate>
      <MarketplaceEditListing sellerPubky={sellerPubky} listingId={listingId} />
    </SellingUnavailableGate>
  );
}
