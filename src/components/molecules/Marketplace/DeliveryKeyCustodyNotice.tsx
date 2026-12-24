'use client';

import { KeyRound, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';

/**
 * Seller studio notice that the delivery key's private half stays in this browser, so losing it
 * leaves earlier orders' addresses unopenable. Links to Delivery privacy in Shipping settings.
 */
export function DeliveryKeyCustodyNotice({ onDismiss }: { onDismiss: () => void }) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('DeliveryKeyCustodyNotice');

  return (
    <Card
      className="rounded-md bg-card p-0"
      data-testid="delivery-key-custody-notice"
      data-surface="delivery-key-custody-notice"
    >
      <CardContent className="flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <KeyRound className="mt-1 size-5 shrink-0 text-brand" aria-hidden="true" />
          <div>
            <Typography as="h2" className="font-semibold">
              {productText('yourDeliveryKeyIsStoredInThisBrowser')}
            </Typography>
            <Typography as="p" className="text-sm text-muted-foreground">
              {productText('buyersEncryptTheirShippingAddressToYourDeliveryKey')}
            </Typography>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button asChild variant="secondary" className="rounded-full">
            <Link href={MARKETPLACE_ROUTES.SETTINGS_SHIPPING} overrideDefaults>
              {ui('deliveryPrivacy')}
            </Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui('dismissDeliveryKeyNotice')}
            onClick={onDismiss}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
