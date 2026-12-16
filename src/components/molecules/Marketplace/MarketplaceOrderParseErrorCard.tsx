'use client';

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/atoms/Badge/Badge';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import { orderParseErrorAnchorId } from '@/libs/commerce/activity-links';
import type { MarketplaceOrderParseError } from '@/services/marketplace/marketplace';

/**
 * Inline diagnostic card rendered when one entry in `/v1/orders` fails schema
 * validation, so valid orders stay visible and the bad record can be diagnosed
 * quickly from its id and Zod issue path(s).
 */
export function MarketplaceOrderParseErrorCard({ error }: { error: MarketplaceOrderParseError }) {
  const ui = useTranslations('MarketplaceOrderParseErrorCard');
  return (
    <Card
      id={orderParseErrorAnchorId(error.index)}
      role="alert"
      className="sentry-block scroll-mt-24 rounded-md border border-destructive/40 bg-destructive/5 p-0"
      data-testid="marketplace-order-parse-error"
    >
      <CardContent className="grid min-w-0 gap-3 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          <Typography as="p" className="font-semibold">
            {ui('orderCouldNotBeDisplayed')}
          </Typography>
          <Badge variant="outline" className="border-destructive/40 text-destructive">
            {ui('parseError')}
          </Badge>
        </div>
        <Typography as="p" className="text-sm text-muted-foreground">
          {error.orderId ? (
            <>
              {ui('order')} <code className="font-mono text-xs break-all text-foreground">{error.orderId}</code>{' '}
              {ui('returnedDataThisAppCouldNotRead')}
            </>
          ) : (
            <>
              {ui('orderEntry')}
              {error.index + 1} {ui('returnedDataThisAppCouldNotRead')}
            </>
          )}
        </Typography>
        <ul className="grid gap-1 font-mono text-xs break-words text-destructive">
          {error.issues.map((issue, issueIndex) => (
            <li key={`${issue.path}:${issueIndex}`}>
              {issue.path}: {issue.message}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
