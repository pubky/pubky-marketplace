'use client';

import { type ReactNode, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Link } from '@/atoms/Link/Link';
import { formatOrderInstant } from '@/libs/commerce/checkout-hold';
import { copyToClipboard } from '@/libs/utils/utils';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';
import { sellerPaypalActivityUrl, shortOrderReference } from './order-reference';

export function MarketplaceOrderReference({
  order,
  isBuyer,
  showPlacedAt = false,
  status,
}: {
  order: MarketplaceOrder;
  isBuyer: boolean;
  showPlacedAt?: boolean;
  status?: ReactNode;
}) {
  const ui = useTranslations('MarketplaceOrderReference');
  const reference = shortOrderReference(order.id);
  const paypalUrl = sellerPaypalActivityUrl(order, isBuyer);
  const locale = useLocale();
  const placedAt = showPlacedAt ? formatOrderInstant(order.createdAt, locale) : null;
  const [copied, setCopied] = useState(false);

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-testid="order-reference">
      <span className="text-sm font-medium" data-testid="order-reference-label">
        {ui('order')} {reference}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={copied ? ui('copied') : ui('copyOrderReference')}
        title={copied ? ui('copied') : ui('copyOrderReference')}
        data-testid="order-reference-copy"
        onClick={() => {
          void copyToClipboard({ text: reference })
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
      </Button>
      {status}
      {paypalUrl ? (
        <Link
          href={paypalUrl}
          overrideDefaults
          data-testid="open-in-paypal"
          className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline"
        >
          {ui('openInPaypal')}
          <ExternalLink className="size-3.5" />
        </Link>
      ) : null}
      {placedAt ? (
        <time
          dateTime={order.createdAt}
          className="w-full text-left text-sm text-muted-foreground sm:ml-auto sm:w-auto sm:text-right"
          data-testid="order-placed-at"
        >
          {ui('placed')} {placedAt}
        </time>
      ) : null}
    </div>
  );
}
