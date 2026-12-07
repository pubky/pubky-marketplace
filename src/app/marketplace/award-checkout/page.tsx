import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { gatedMarketplaceMetadata } from '@/app/marketplace/gated-metadata';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { getMarketplaceOfferCheckoutRoute } from '@/libs/commerce/checkout-phase';

export async function generateMetadata() {
  const ui = await getTranslations('RouteMarketplaceAwardCheckoutPage');
  return gatedMarketplaceMetadata(
    ui('checkoutPubkyMarket'),
    ui('reviewAndPayTheTermsAcceptedForYour'),
    MARKETPLACE_ROUTES.CHECKOUT,
  );
}

export default async function AwardCheckoutRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ offer?: string }>;
}) {
  const { offer } = await searchParams;
  redirect(getMarketplaceOfferCheckoutRoute(offer));
}
