'use client';

import { Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingRoute } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode, sellsLocksItems } from '@/config/commerce';
import { useCommerceAvailability } from '@/hooks/useCommerceAvailability/useCommerceAvailability';
import { useMarketplaceCart } from '@/hooks/useMarketplaceCart/useMarketplaceCart';
import { useMarketplaceCartStock } from '@/hooks/useMarketplaceCartStock/useMarketplaceCartStock';
import { useMarketplaceFirstMediaUrls } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useMarketplaceOffers } from '@/hooks/useMarketplaceOffers/useMarketplaceOffers';
import { cartLineStockLabel } from '@/libs/commerce/cart-stock';
import { getMarketplaceCheckoutRoute, getMarketplaceOfferCheckoutRoute } from '@/libs/commerce/checkout-phase';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { cartItemVariantNeedsReselection } from '@/libs/commerce/listing-variants';
import { commerceListingFulfillmentMethods, commerceVariantUnitPrice } from '@/libs/commerce/marketplace-records';
import { formatDateTime } from '@/libs/utils/dateTime';
import { CommerceBlockedNotice } from '@/molecules/Marketplace/CommerceBlockedNotice';
import { MarketplaceCheckoutSteps } from '@/molecules/Marketplace/MarketplaceCheckoutSteps';
import { MarketplaceEmptyState } from '@/molecules/Marketplace/MarketplaceEmptyState';
import { MarketplaceProductSummary } from '@/molecules/Marketplace/MarketplaceProductSummary';
import { MarketplaceSellerLink } from '@/molecules/Marketplace/MarketplaceSellerLink';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceCartSkeleton } from './MarketplaceCart.skeleton';

export function MarketplaceCart() {
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceCart');
  const cart = useMarketplaceCart();
  const commerce = useCommerceAvailability();
  const cartMediaUris = cart.items.map((item) =>
    item.listing.record.media.filter(({ type }) => type === 'image').map(({ url }) => url),
  );
  const cartMediaUrls = useMarketplaceFirstMediaUrls(cartMediaUris);
  const ordinaryItems = cart.ordinaryItems ?? cart.items;
  const digitalOnlyCount = ordinaryItems.filter((item) => {
    const methods = commerceListingFulfillmentMethods(item.listing.record.fulfillmentMethods);
    return methods.length === 1 && methods[0] === 'digital';
  }).length;
  const allDigital = ordinaryItems.length > 0 && digitalOnlyCount === ordinaryItems.length;
  const awardItems = cart.awardItems ?? [];
  const offers = useMarketplaceOffers();
  const stock = useMarketplaceCartStock(ordinaryItems);
  const sellsLocks = sellsLocksItems(getCommerceAdapterMode());
  const hasVariantReselection = ordinaryItems.some(cartItemVariantNeedsReselection);
  const hasUnavailableLocks = ordinaryItems.some(
    (item) => item.listing.record.digitalLock !== undefined && !sellsLocks,
  );

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <div className="grid items-end gap-4 md:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
              {ui('cart')}
            </Heading>
            <Typography as="p" className="mt-2 text-muted-foreground">
              {cart.itemCount} {cart.itemCount === 1 ? ui('item') : ui('items')} {ui('inYourCart')}
            </Typography>
          </div>
          <div className="w-full justify-self-end md:w-auto">
            <MarketplaceCheckoutSteps currentStep={1} />
          </div>
        </div>

        {commerce.blocked && commerce.message && commerce.info && (
          <CommerceBlockedNotice
            message={commerce.message}
            info={commerce.info}
            source={commerce.source}
            testId="marketplace-cart-blocked"
          />
        )}

        {cart.isLoading ? (
          <div data-surface="marketplace-cart">
            <MarketplaceCartSkeleton />
          </div>
        ) : cart.items.length ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_420px]" data-surface="marketplace-cart">
            <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-1">
              <div className="flex flex-col gap-3" data-testid="marketplace-cart-items">
                {awardItems.map((item) => {
                  const variant = item.listing.record.variants.find(({ id }) => id === item.variantId);
                  const award = offers.offers.find(({ award }) => award?.id === item.awardId)?.award;
                  const locksUnavailable = item.listing.record.digitalLock !== undefined && !sellsLocks;
                  return (
                    <section
                      key={item.id}
                      className="grid gap-3"
                      aria-label={ui('acceptedOfferCheckout')}
                      data-surface="marketplace-award-cart-group"
                    >
                      <Heading level={2} size="sm" className="text-xl font-semibold">
                        {ui('acceptedOffer')}
                      </Heading>
                      <Card className="rounded-md p-0">
                        <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 flex-1">
                            <MarketplaceProductSummary
                              title={item.listing.record.title}
                              href={getMarketplaceListingRoute(item.listing.record.ownerPubky, item.listing.listing_id)}
                              imageUrl={cartMediaUrls[cart.items.findIndex(({ id }) => id === item.id)] ?? null}
                              quantity={item.quantity}
                              details={
                                <>
                                  <MarketplaceSellerLink sellerPubky={item.listing.record.ownerPubky} />
                                  {locksUnavailable && (
                                    <Badge
                                      variant="outline"
                                      className="mt-2 border-destructive/50 text-destructive"
                                      data-testid="marketplace-cart-line-locks-unavailable"
                                    >
                                      {ui('unavailableHere')}
                                    </Badge>
                                  )}
                                </>
                              }
                              titleDetails={variant ? Object.values(variant.options).filter(Boolean) : undefined}
                              price={
                                award && (
                                  <>
                                    {formatCommerceMoney(award.unitPrice, displayLocale)}
                                    <MarketplaceIndicativePrice money={award.unitPrice} className="font-normal" />
                                  </>
                                )
                              }
                            />
                            {award && (
                              <>
                                <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                                  {formatCommerceMoney(award.unitPrice, displayLocale)} × {award.quantity} +{' '}
                                  {formatCommerceMoney(award.shipping, displayLocale)} {ui('shipping')}{' '}
                                  {formatCommerceMoney(award.merchandiseTotal, displayLocale)}
                                </Typography>
                                <Typography as="p" className="text-sm text-muted-foreground">
                                  {ui('buyBy')} {formatDateTime(new Date(award.convertBy), { locale: displayLocale })}
                                </Typography>
                              </>
                            )}
                            <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                              {locksUnavailable
                                ? productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn')
                                : ui('quantityAndVariantAreFixedAtTheAccepted')}
                            </Typography>
                          </div>
                          {commerce.held || locksUnavailable ? (
                            <Button className="rounded-full" disabled>
                              {ui('checkout')}
                            </Button>
                          ) : (
                            <Button asChild className="rounded-full">
                              <Link href={getMarketplaceOfferCheckoutRoute(item.awardId)} overrideDefaults>
                                {ui('checkout')}
                              </Link>
                            </Button>
                          )}
                          <Button
                            size="icon"
                            variant="secondary"
                            aria-label={ui('removeTitle', { title: String(item.listing.record.title) })}
                            onClick={() => void cart.remove(item.listingId, item.variantId, item.awardId ?? undefined)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </CardContent>
                      </Card>
                    </section>
                  );
                })}
                {cart.groups.map((group) => (
                  <section
                    key={group.sellerPubky}
                    className="grid gap-3"
                    aria-label={ui('cartItemsFromSellerpubky', { sellerPubky: String(group.sellerPubky) })}
                  >
                    {group.items.map((item) => {
                      const locksUnavailable = item.listing.record.digitalLock !== undefined && !sellsLocks;
                      const variantChanged = cartItemVariantNeedsReselection(item);
                      const variant = variantChanged
                        ? undefined
                        : item.listing.record.variants.find(({ id }) => id === item.variantId);
                      const price = variantChanged ? null : commerceVariantUnitPrice(item.listing.record, variant);
                      const coverUrl = cartMediaUrls[cart.items.findIndex(({ id }) => id === item.id)] ?? null;
                      const listingRoute = getMarketplaceListingRoute(
                        item.listing.record.ownerPubky,
                        item.listing.listing_id,
                      );
                      const lineStock = variantChanged ? null : stock.stockFor(item.id);
                      const titleDetails = variantChanged
                        ? item.variantLabel && item.variantLabel.length > 0
                          ? item.variantLabel
                          : undefined
                        : variant
                          ? Object.values(variant.options).filter(Boolean)
                          : undefined;
                      return (
                        <Card key={item.id} className="rounded-md p-0">
                          <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center">
                            <MarketplaceProductSummary
                              className="flex-1"
                              title={item.listing.record.title}
                              href={listingRoute}
                              imageUrl={coverUrl}
                              details={
                                <>
                                  <MarketplaceSellerLink sellerPubky={group.sellerPubky} />
                                  {locksUnavailable ? (
                                    <Badge
                                      variant="outline"
                                      className="mt-2 border-destructive/50 text-destructive"
                                      data-testid="marketplace-cart-line-locks-unavailable"
                                    >
                                      {ui('unavailableHere')}
                                    </Badge>
                                  ) : variantChanged ? (
                                    <div
                                      className="mt-2 flex flex-wrap items-center gap-2"
                                      data-testid="marketplace-cart-line-variant-changed"
                                    >
                                      <Badge
                                        variant="outline"
                                        className="border-amber-500/50 bg-amber-500/10 text-warning-foreground"
                                      >
                                        {ui('optionChanged')}
                                      </Badge>
                                      <Link
                                        href={listingRoute}
                                        overrideDefaults
                                        className="text-xs font-medium text-brand underline"
                                      >
                                        {ui('chooseNewOption')}
                                      </Link>
                                    </div>
                                  ) : (
                                    lineStock && (
                                      <Badge
                                        variant="outline"
                                        className="mt-2 border-destructive/50 text-destructive"
                                        data-testid="marketplace-cart-line-sold-out"
                                      >
                                        {cartLineStockLabel(lineStock)}
                                      </Badge>
                                    )
                                  )}
                                </>
                              }
                              titleDetails={titleDetails}
                              price={
                                price && (
                                  <>
                                    {formatCommerceMoney(price, displayLocale)}{' '}
                                    <MarketplaceIndicativePrice money={price} className="font-normal" />
                                  </>
                                )
                              }
                            />
                            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1 sm:flex sm:shrink-0">
                              {!locksUnavailable &&
                                !lineStock &&
                                !variantChanged &&
                                ((variant?.quantity ?? 0) > 1 || item.quantity > 1) && (
                                  <div className="col-start-2 flex items-center gap-1">
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={ui('decreaseTitleQuantity', {
                                        title: String(item.listing.record.title),
                                      })}
                                      disabled={item.quantity <= 1}
                                      onClick={() =>
                                        void cart.update(item.listingId, item.variantId, item.quantity - 1)
                                      }
                                    >
                                      <Minus className="size-4" />
                                    </Button>
                                    <Typography as="span" className="min-w-8 text-center">
                                      {item.quantity}
                                    </Typography>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={ui('increaseTitleQuantity', {
                                        title: String(item.listing.record.title),
                                      })}
                                      disabled={!variant || item.quantity >= variant.quantity}
                                      onClick={() =>
                                        void cart.update(item.listingId, item.variantId, item.quantity + 1)
                                      }
                                    >
                                      <Plus className="size-4" />
                                    </Button>
                                  </div>
                                )}
                              <Button
                                className="col-start-3 justify-self-end"
                                size="icon"
                                variant="secondary"
                                aria-label={ui('removeTitle', { title: String(item.listing.record.title) })}
                                onClick={() => void cart.remove(item.listingId, item.variantId)}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </section>
                ))}
              </div>
            </div>

            {ordinaryItems.length > 0 && (
              <Card
                className="h-fit rounded-md p-0 shadow-lg lg:col-start-2 lg:row-start-1 lg:self-start"
                data-testid="marketplace-cart-summary"
              >
                <CardContent className="grid min-w-0 gap-6 p-6">
                  <section className="grid min-w-0 gap-6" aria-label={ui('total')}>
                    <Heading level={2} size="sm" className="text-xl font-semibold">
                      {ui('total')}
                    </Heading>
                    <SettingsSectionContent>
                      <div className="grid gap-6">
                        <div className="flex justify-between">
                          <Typography as="span">{ui('items2')}</Typography>
                          <div className="flex flex-col items-end">
                            {cart.subtotals.map((subtotal) => (
                              <Typography
                                key={`${subtotal.currency}:${subtotal.exponent}`}
                                as="span"
                                className="flex flex-col items-end font-bold"
                              >
                                {formatCommerceMoney(subtotal, displayLocale)}
                                <MarketplaceIndicativePrice money={subtotal} className="font-normal" />
                              </Typography>
                            ))}
                          </div>
                        </div>
                        <hr className="m-0 border-border" />
                        <div className="grid gap-1">
                          <Typography as="p" className="text-foreground">
                            {allDigital ? ui('delivery') : ui('shipping2')}
                          </Typography>
                          <Typography as="p" className="text-xs text-muted-foreground">
                            {allDigital
                              ? productText('noShippingForDigitalItems')
                              : digitalOnlyCount > 0
                                ? productText('shippingIsCalculatedAtCheckoutForItemsThatShip')
                                : ui('shippingIsCalculatedAtCheckout')}
                          </Typography>
                        </div>
                      </div>
                      {hasUnavailableLocks || hasVariantReselection || stock.hasSoldOut ? (
                        <div className="grid gap-2">
                          <Button
                            className="w-full rounded-full"
                            disabled
                            aria-describedby={
                              hasUnavailableLocks
                                ? 'marketplace-cart-locks-unavailable-reason'
                                : hasVariantReselection
                                  ? 'marketplace-cart-variant-changed-reason'
                                  : 'marketplace-cart-sold-out-reason'
                            }
                            data-testid="marketplace-cart-checkout"
                          >
                            {ui('checkout')}
                          </Button>
                          <Typography
                            id={
                              hasUnavailableLocks
                                ? 'marketplace-cart-locks-unavailable-reason'
                                : hasVariantReselection
                                  ? 'marketplace-cart-variant-changed-reason'
                                  : 'marketplace-cart-sold-out-reason'
                            }
                            as="p"
                            role="status"
                            className="text-xs text-muted-foreground"
                          >
                            {hasUnavailableLocks
                              ? productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn')
                              : hasVariantReselection
                                ? ui('reselectChangedItemsToCheckOut')
                                : productText('removeSoldOutItemsToCheckOut')}
                          </Typography>
                        </div>
                      ) : commerce.held ? (
                        <Button className="w-full rounded-full" disabled data-testid="marketplace-cart-checkout">
                          {ui('checkout')}
                        </Button>
                      ) : (
                        <Button asChild className="w-full rounded-full">
                          <Link
                            href={getMarketplaceCheckoutRoute()}
                            overrideDefaults
                            data-testid="marketplace-cart-checkout"
                          >
                            {ui('checkout')}
                          </Link>
                        </Button>
                      )}
                    </SettingsSectionContent>
                  </section>
                </CardContent>
              </Card>
            )}
          </div>
        ) : (
          <MarketplaceEmptyState
            icon={ShoppingCart}
            title={ui('yourCartIsEmpty')}
            description={ui('itemsYouAddFromListingsAppearHereSaved')}
            surface="marketplace-cart"
          />
        )}
      </Container>
    </MarketplaceContentLayout>
  );
}
