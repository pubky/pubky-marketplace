'use client';

import { CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Switch } from '@/atoms/Switch/Switch';
import { Typography } from '@/atoms/Typography/Typography';
import { usdtNeedsBitkitCopy, type UsdtSellerReadiness } from '@/libs/commerce/usdt-seller-setup';
import type { GrantSigner } from '@/stores/auth/auth.types';

type MarketplaceUsdtSellerSetupProps = {
  readiness: UsdtSellerReadiness;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onSetup: () => void;
  onReconnect: () => void;
  onRetry: () => void;
  isRetrying: boolean;
  /** Bitkit setup needs the signed-in seller; without one the buttons stay disabled. */
  canOpenBitkit: boolean;
  /** How the seller signed in; the not-ready wording names the signer that cannot share a USDT address. */
  signer: GrantSigner | null;
};

/**
 * The seller's "Accept USDT" control and its readiness (docs/ecommerce/usdt-payments.md).
 * Readiness comes only from the service's signed Paykit lookup, never from how
 * the seller signed in; only the explanatory wording follows the sign-in. The USDT address itself is never shown: it lives in
 * Bitkit and paykit-server.
 */
export function MarketplaceUsdtSellerSetup({
  readiness,
  enabled,
  onEnabledChange,
  onSetup,
  onReconnect,
  onRetry,
  isRetrying,
  canOpenBitkit,
  signer,
}: MarketplaceUsdtSellerSetupProps) {
  const ui = useTranslations('MarketplaceUsdtSellerSetup');
  return (
    <div className="grid gap-6" data-testid="usdt-seller-setup">
      <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div>
          <Typography as="label" htmlFor="get-paid-usdt" className="block text-sm font-semibold">
            {ui('acceptUsdt')}
          </Typography>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('offerUsdtUsdt0OnArbitrumOneAtCheckout')}
          </Typography>
        </div>
        <Switch
          id="get-paid-usdt"
          checked={enabled}
          onCheckedChange={onEnabledChange}
          disabled={!enabled && readiness !== 'ready'}
          aria-label={ui('acceptUsdt')}
        />
      </div>

      {readiness === 'ready' ? (
        <Typography as="p" className="flex items-center gap-2 text-sm text-brand" data-testid="usdt-readiness-ready">
          <CheckCircle2 className="size-4" />
          {ui('usdtReady')}
        </Typography>
      ) : (
        <div className="grid justify-items-start gap-3" data-testid={`usdt-readiness-${readiness}`}>
          <Typography as="p" className="text-sm text-muted-foreground">
            {usdtNeedsBitkitCopy(signer)}
          </Typography>
          {readiness === 'setup' && (
            <>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('setUpBitkitPaymentsToReceiveBitcoinAnd')}
              </Typography>
              <Button variant="secondary" className="w-fit" disabled={!canOpenBitkit} onClick={onSetup}>
                {ui('setUpBitkitPayments')}
                <ExternalLink className="size-4" />
              </Button>
            </>
          )}
          {readiness === 'reconnect' && (
            <>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('reconnectToShareAUsdtAddress')}
              </Typography>
              <Button variant="secondary" className="w-fit" disabled={!canOpenBitkit} onClick={onReconnect}>
                {ui('addUsdtInBitkit')}
                <ExternalLink className="size-4" />
              </Button>
            </>
          )}
          {readiness === 'unavailable' && (
            <>
              <Typography as="p" role="status" className="text-sm text-warning-foreground">
                {ui('usdtCanTBeCheckedRightNowTry')}
              </Typography>
              <Button variant="secondary" className="w-fit" disabled={isRetrying} onClick={onRetry}>
                <RefreshCw className="size-4" />
                {ui('checkAgain')}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
