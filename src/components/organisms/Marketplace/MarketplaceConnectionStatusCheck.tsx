'use client';

import { AlertTriangle, CheckCircle2, Clock, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getStoreConnectionCatalogRoute } from '@/app/routes';
import type { ConnectionCheck } from '@/application/connectors/connectors';
import { Button } from '@/atoms/Button/Button';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import type { StatusCheckPhase } from '@/hooks/useConnectionStatusCheck/useConnectionStatusCheck';

type MarketplaceConnectionStatusCheckProps = {
  phase: StatusCheckPhase;
  result: ConnectionCheck | null;
  onCheck: () => void;
  /** Words for the idle and waiting states, for example "Shopify" or "WooCommerce". */
  storeLabel: string;
};

/**
 * The status check shown after connecting: the store's name, the permissions it
 * granted and how many products are ready to choose from, or what is wrong.
 */
export function MarketplaceConnectionStatusCheck({
  phase,
  result,
  onCheck,
  storeLabel,
}: MarketplaceConnectionStatusCheckProps) {
  const ui = useTranslations('MarketplaceConnectionStatusCheck');
  const connection = result?.connection ?? null;

  if (phase === 'checking') {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" data-testid="status-check">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {ui('checkingYour')} {storeLabel} {ui('connection')}
      </div>
    );
  }

  if (phase === 'connected' && connection) {
    const permissions = result?.store?.grantedScopes ?? connection.scopes;
    const store = result?.store ?? null;
    return (
      <div className="grid gap-3" role="status" data-testid="status-check" data-phase="connected">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="size-5 shrink-0 text-brand" aria-hidden="true" />
          <Typography as="p" className="font-semibold">
            {ui('connectedTo')} {store?.shopName ?? connection.domain}
          </Typography>
        </div>
        <ul className="grid list-disc gap-1 pl-7 text-sm text-muted-foreground">
          {permissions.length > 0 && (
            <li>
              {ui('permissionsGranted')} {permissions.join(', ')}
            </li>
          )}
          {typeof store?.locationCount === 'number' && (
            <li>
              {store.locationCount} {store.locationCount === 1 ? ui('location') : ui('locations')}
            </li>
          )}
          <li>
            {result?.productCount && result.productCount > 0
              ? ui('productcountValue2ReadyToImport', {
                  productCount: String(result.productCount),
                  value2: String(result.productCount === 1 ? 'product is' : 'products are'),
                })
              : ui('noProductsFoundInYourStoreYet')}
          </li>
        </ul>
        <Button asChild className="w-fit rounded-full">
          <Link href={getStoreConnectionCatalogRoute(connection.id)} overrideDefaults>
            {ui('chooseProducts')}
          </Link>
        </Button>
      </div>
    );
  }

  if (phase === 'attention') {
    return (
      <div className="grid gap-3" role="alert" data-testid="status-check" data-phase="attention">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <div className="grid gap-1 text-sm">
            <Typography as="p" className="font-semibold">
              {ui('thisConnectionNeedsAttention')}
            </Typography>
            {result?.health?.reasons.map((reason) => (
              <Typography as="p" key={reason} className="text-muted-foreground">
                {reason}
              </Typography>
            ))}
            {result && result.health?.reasons.length === 0 && !result.catalogReadable && (
              <Typography as="p" className="text-muted-foreground">
                {ui('connectedButYourProductListCouldNotBe')}
              </Typography>
            )}
          </div>
        </div>
        <Button type="button" variant="secondary" className="w-fit rounded-full" onClick={onCheck}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {ui('checkAgain')}
        </Button>
      </div>
    );
  }

  if (phase === 'waiting') {
    return (
      <div className="grid gap-3" role="status" data-testid="status-check" data-phase="waiting">
        <div className="flex items-center gap-2 text-sm">
          <Clock className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Typography as="p" className="text-muted-foreground">
            {storeLabel} {ui('hasNotConfirmedTheConnectionYetThisCan')}
          </Typography>
        </div>
        <Button type="button" variant="secondary" className="w-fit rounded-full" onClick={onCheck}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {ui('checkAgain')}
        </Button>
      </div>
    );
  }

  return (
    <Button
      type="button"
      variant="secondary"
      className="w-fit rounded-full"
      onClick={onCheck}
      data-testid="status-check"
    >
      <RefreshCw className="size-4" aria-hidden="true" />
      {ui('checkConnection')}
    </Button>
  );
}
