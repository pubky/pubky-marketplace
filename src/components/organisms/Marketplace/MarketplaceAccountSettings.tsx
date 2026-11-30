'use client';

import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { MarketplaceSignOutCard } from '@/organisms/Marketplace/MarketplaceSignOutCard';
import { LanguageSelector } from '@/organisms/Settings/LanguageSelector/LanguageSelector';

export function MarketplaceAccountSettings() {
  const ui = useTranslations('MarketplaceAccountSettings');
  const language = useTranslations('Language');
  return (
    <>
      <Card className="rounded-md p-0">
        <CardContent className="flex flex-col items-start gap-4 p-6">
          <Heading level={2} size="md">
            {ui('yourMarketAccount')}
          </Heading>
          <Button asChild variant="secondary">
            <Link href={MARKETPLACE_ROUTES.SETTINGS_ADDRESSES} overrideDefaults>
              {ui('manageDeliveryAddresses')}
            </Link>
          </Button>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('withPermissionToFollowTheShopPubliclyFollows')}
          </Typography>
        </CardContent>
      </Card>
      <Card className="rounded-md p-0">
        <CardContent className="flex flex-col items-start gap-4 p-6">
          <Heading level={2} size="md">
            {language('title')}
          </Heading>
          <LanguageSelector />
        </CardContent>
      </Card>
      <MarketplaceSignOutCard />
    </>
  );
}
