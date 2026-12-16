'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, ArrowRight, SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { readMarketplaceListingComposerReturnTo } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Switch } from '@/atoms/Switch/Switch';
import { Typography } from '@/atoms/Typography/Typography';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  consumeListingComposerReturnTo,
  evaluateSellerPaymentMethodGate,
  peekListingComposerReturnTo,
  rememberListingComposerReturnTo,
} from '@/libs/commerce/listing-publish-guards';
import type { SellerPaymentConfigOwnView } from '@/libs/commerce/payment-methods';
import { BackToMyShop } from '@/molecules/Marketplace/BackToMyShop';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceAccountSettings } from '@/organisms/Marketplace/MarketplaceAccountSettings';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceDeliveryKeyStep } from '@/organisms/Marketplace/MarketplaceDeliveryKeyStep';
import { MarketplaceGetPaidSettings } from '@/organisms/Marketplace/MarketplaceGetPaidSettings';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useMarketplaceDisplayStore } from '@/stores/marketplace-display/marketplace-display.store';

function ownViewLooksBuyerPayable(config: SellerPaymentConfigOwnView): boolean {
  return Boolean(
    config.paypalMerchantEmail || config.bitcoinEnabled || (config.usdtEnabled && config.usdtSetup === 'ready'),
  );
}

export function MarketplacePaymentSettings() {
  const ui = useTranslations('MarketplacePaymentSettings');
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const showFxEstimate = useMarketplaceDisplayStore((state) => state.showFxEstimate);
  const setShowFxEstimate = useMarketplaceDisplayStore((state) => state.setShowFxEstimate);
  const measurementSystem = useMarketplaceDisplayStore((state) => state.measurementSystem);
  const setMeasurementSystem = useMarketplaceDisplayStore((state) => state.setMeasurementSystem);
  const returnPath =
    readMarketplaceListingComposerReturnTo(searchParams.get('returnTo')) ??
    readMarketplaceListingComposerReturnTo(peekListingComposerReturnTo());
  const [canContinue, setCanContinue] = useState(false);

  useEffect(() => {
    if (returnPath) rememberListingComposerReturnTo(returnPath);
  }, [returnPath]);

  useEffect(() => {
    if (!returnPath || !currentUserPubky) {
      setCanContinue(false);
      return;
    }
    let active = true;
    void evaluateSellerPaymentMethodGate({
      ownerPubky: currentUserPubky,
      loadPaymentConfig: (pubky) => CommerceController.getSellerPaymentConfig(pubky),
      loadUsdtPaymentsAvailable: () => CommerceController.fetchUsdtPaymentsAvailable(),
    }).then((reason) => {
      if (active) setCanContinue(reason === null);
    });
    return () => {
      active = false;
    };
  }, [currentUserPubky, returnPath]);

  const resumeComposer = () => {
    if (!returnPath) return;
    consumeListingComposerReturnTo();
    router.push(returnPath);
  };

  const onPaymentSaved = (config: SellerPaymentConfigOwnView) => {
    if (!returnPath) return;
    if (ownViewLooksBuyerPayable(config)) {
      setCanContinue(true);
      resumeComposer();
    }
  };

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <BackToMyShop />
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
              {ui('paymentSettings')}
            </Heading>
            <Typography as="p" className="mt-2 text-muted-foreground">
              {ui('manageYourPaymentMethodsAndPreferences')}
            </Typography>
          </div>
          {returnPath && (
            <div data-testid="listing-composer-return" className="shrink-0">
              {canContinue ? (
                <Button onClick={resumeComposer}>
                  {ui('continueListing')}
                  <ArrowRight className="size-4" />
                </Button>
              ) : (
                <Button asChild variant="secondary" className="w-fit">
                  <Link href={returnPath} overrideDefaults>
                    <ArrowLeft className="size-4" />
                    {ui('backToListing')}
                  </Link>
                </Button>
              )}
            </div>
          )}
        </div>

        <MarketplaceGetPaidSettings onSaved={onPaymentSaved} />

        <MarketplaceDeliveryKeyStep />

        <Card className="rounded-md p-0 shadow-lg">
          <CardContent className="grid gap-6 p-6">
            <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-center gap-x-3">
              <SlidersHorizontal className="size-6 shrink-0 text-brand" />
              <Heading level={2} size="md">
                {ui('displayPreferences')}
              </Heading>
              <Typography as="p" className="col-start-2 text-sm text-muted-foreground">
                {ui('savedOnThisDevice')}
              </Typography>
            </div>

            <SettingsSectionContent>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <Typography as="label" htmlFor="marketplace-fx-estimate" className="block text-sm font-semibold">
                    {ui('approximatePriceConversions')}
                  </Typography>
                  <Typography as="p" className="text-sm text-muted-foreground">
                    {ui('showEstimatedConversionsYourPaymentCurrencyStaysThe')}
                  </Typography>
                </div>
                <Switch
                  id="marketplace-fx-estimate"
                  checked={showFxEstimate}
                  onCheckedChange={setShowFxEstimate}
                  aria-label={ui('showApproximatePriceConversions')}
                />
              </div>

              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <Typography
                    as="label"
                    htmlFor="marketplace-measurement-system"
                    className="block text-sm font-semibold"
                  >
                    {ui('measurementSystem')}
                  </Typography>
                  <Typography as="p" className="text-sm text-muted-foreground">
                    {ui('unitsForPackageSizeAndWeight')}
                  </Typography>
                </div>
                <Select
                  value={measurementSystem ?? 'auto'}
                  onValueChange={(value) =>
                    setMeasurementSystem(value === 'auto' ? null : (value as 'metric' | 'imperial'))
                  }
                >
                  <SelectTrigger
                    theme="secondary"
                    id="marketplace-measurement-system"
                    className="w-full shrink-0 sm:w-56"
                    aria-label={ui('measurementSystem')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{ui('automatic')}</SelectItem>
                    <SelectItem value="metric">{ui('metricCmG')}</SelectItem>
                    <SelectItem value="imperial">{ui('imperialInOz')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </SettingsSectionContent>
          </CardContent>
        </Card>

        <MarketplaceAccountSettings />
      </Container>
    </MarketplaceContentLayout>
  );
}
