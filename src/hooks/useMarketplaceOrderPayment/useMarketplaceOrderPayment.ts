'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useAuctionWinnerDeliveryAddress } from '@/hooks/useAuctionWinnerDeliveryAddress/useAuctionWinnerDeliveryAddress';
import { usePaykitOutage } from '@/hooks/usePaykitOutage/usePaykitOutage';
import { useUsdtPaymentsCapability } from '@/hooks/useUsdtPaymentsCapability/useUsdtPaymentsCapability';
import { hasInstantDigitalLines } from '@/libs/commerce/digital';
import {
  isPaykitUnavailableRefusal,
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceErrorCode,
  marketplaceFailureMessage,
} from '@/libs/commerce/failure-messages';
import {
  availablePaymentMethods,
  type BindDeliveryAddress,
  type PaymentMethodKind,
  sellerPaykitAssets,
  type SellerPaymentConfig,
} from '@/libs/commerce/payment-methods';
import { Logger } from '@/libs/logger/logger';
import { showPaymentMethodRefusalToast } from '@/molecules/Toaster/payment-method-refusal-toast';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * Buyer/seller actions for one order's payment method (durable modes only):
 * loads the seller's available rails while no method is bound, binds the
 * buyer's choice, and drives the per-rail follow-ups — the PayPal report, and the seller's PayPal receipt confirmation. Every
 * successful action calls `onPaymentChanged` so the parent refetches the
 * authoritative order.
 */
export function useMarketplaceOrderPayment({
  order,
  enabled,
  onPaymentChanged,
}: {
  order: MarketplaceOrder;
  enabled: boolean;
  onPaymentChanged: () => void | Promise<void>;
}) {
  const ui = useTranslations('useMarketplaceOrderPayment');
  const failureText = useTranslations('CheckoutFailures');
  const needsConfig = enabled && !order.paymentMethod;
  const [sellerConfig, setSellerConfig] = useState<SellerPaymentConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<'bind' | 'verify' | 'mark-paid' | 'confirm' | null>(null);
  // Re-reads the rails without blanking them: after a refused bind, and while Paykit is down.
  const [railRefresh, setRailRefresh] = useState(0);
  const {
    outage: paykitOutage,
    recheck: paykitRecheck,
    markRefused: markPaykitRefused,
    settleRead: settlePaykitRead,
  } = usePaykitOutage(sellerConfig?.paykitUnreachable === true || configError !== null, needsConfig);

  const shippingAddressRequired = needsConfig && order.shippingAddressRequired === true;
  const winnerDelivery = useAuctionWinnerDeliveryAddress({
    sellerPubky: order.sellerPubky,
    orderId: order.id,
    enabled: shippingAddressRequired,
  });
  const usdtCapability = useUsdtPaymentsCapability(needsConfig).status;
  const usdtPaymentsAvailable = usdtCapability === 'available';

  useEffect(() => {
    if (!needsConfig) return;
    let active = true;
    const load = async () => {
      try {
        const config = await CommerceController.getSellerPaymentConfig(order.sellerPubky);
        if (active) {
          setConfigError(null);
          setSellerConfig(config);
          settlePaykitRead(paykitRecheck, config.paykitUnreachable !== true);
        }
      } catch (error) {
        Logger.error('Failed to load the seller payment configuration', { error });
        if (active)
          setConfigError(
            marketplaceFailureMessage(marketplaceErrorCode(error), MARKETPLACE_FAILURE_MESSAGES.paymentSettings, error),
          );
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [needsConfig, order.sellerPubky, railRefresh, paykitRecheck, settlePaykitRead]);

  const runAction = useCallback(
    async (action: 'bind' | 'verify' | 'mark-paid' | 'confirm', run: () => Promise<void>, onRetry?: () => void) => {
      setPendingAction(action);
      try {
        await run();
        await onPaymentChanged();
      } catch (error) {
        Logger.error(`Marketplace payment action '${action}' failed`, { error });
        if (action === 'bind') {
          if (isPaykitUnavailableRefusal(error)) markPaykitRefused();
          setRailRefresh((refresh) => refresh + 1);
        }
        showPaymentMethodRefusalToast({
          error,
          fallback: 'The payment action could not be completed.',
          title: ui('paymentActionFailed'),
          onRetry,
          text: failureText,
        });
      } finally {
        setPendingAction(null);
      }
    },
    [onPaymentChanged, markPaykitRefused, ui, failureText],
  );

  const bind = async (method: PaymentMethodKind) => {
    let delivery: BindDeliveryAddress | undefined;
    if (shippingAddressRequired) {
      setPendingAction('bind');
      const prepared = await winnerDelivery.prepare();
      if (!prepared.ok) {
        setPendingAction(null);
        return;
      }
      delivery = prepared.delivery;
    }
    const run = async () => {
      await CommerceController.bindPaymentMethod(order.id, method, delivery);
      if (shippingAddressRequired) await winnerDelivery.rememberUsed();
    };
    async function attempt(): Promise<void> {
      await runAction('bind', run, () => void attempt());
    }
    await attempt();
  };

  const markPaid = useCallback(
    async (transactionRef: string) => {
      await runAction('mark-paid', async () => {
        await CommerceController.markFiatPaid(order.id, transactionRef.trim() || undefined);
      });
    },
    [order.id, runAction],
  );

  const releasesDigital = hasInstantDigitalLines(order);
  const confirmReceived = useCallback(async () => {
    await runAction('confirm', async () => {
      await CommerceController.confirmFiatReceived(order.id, releasesDigital);
    });
  }, [order.id, releasesDigital, runAction]);

  // The picker names its assets from the seller config read with the USDT answer, so it waits for that answer.
  const ready = sellerConfig !== null && usdtCapability !== 'checking';

  return {
    availableMethods: ready ? availablePaymentMethods(sellerConfig, { usdtPaymentsAvailable }) : null,
    paykitAssets: ready ? sellerPaykitAssets(sellerConfig, { usdtPaymentsAvailable }) : [],
    bitcoinOfferUnavailable:
      paykitOutage || (sellerConfig?.bitcoinAvailable === true && sellerConfig.bitcoinOfferAvailable === false),
    /** Paykit is down, so the Paykit entry is missing or paused for that reason and not because the seller has no setup. */
    paykitOutage,
    configError,
    /** Set while an auction winner's order still needs the address it ships to. */
    deliveryAddress: shippingAddressRequired ? winnerDelivery : null,
    pendingAction,
    bind,
    markPaid,
    confirmReceived,
  };
}
