'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useAuctionWinnerDeliveryAddress } from '@/hooks/useAuctionWinnerDeliveryAddress/useAuctionWinnerDeliveryAddress';
import { usePaykitOutage } from '@/hooks/usePaykitOutage/usePaykitOutage';
import { useUsdtPaymentsCapability } from '@/hooks/useUsdtPaymentsCapability/useUsdtPaymentsCapability';
import { hasInstantDigitalLines } from '@/libs/commerce/digital';
import {
  isBuyerWalletRequired,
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
import type { ToastHandle } from '@/molecules/Toaster/toast';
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

  // The picker names its assets from the seller config read with the USDT answer, so it waits for that answer.
  const ready = sellerConfig !== null && usdtCapability !== 'checking';
  const availableMethods = ready ? availablePaymentMethods(sellerConfig, { usdtPaymentsAvailable }) : null;
  const paykitSelectable =
    needsConfig && configError === null && !paykitOutage && availableMethods?.includes('paykit') === true;

  const bindInFlight = useRef(false);
  const paykitOrder = useRef<string | null>(null);
  // The refusal message whose "Try again" still counts. The buyer's next choice, a change of the order,
  // Paykit leaving the picker and leaving the page end it.
  const retry = useRef<ToastHandle | null>(null);
  const endRetry = useCallback(() => {
    retry.current?.dismiss();
    retry.current = null;
  }, []);
  useEffect(() => {
    paykitOrder.current = paykitSelectable ? order.id : null;
    return () => {
      paykitOrder.current = null;
      endRetry();
    };
  }, [endRetry, paykitSelectable, order.id]);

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
        // Only the missing-wallet message has a Try again. Every other message stays for its normal time.
        const canRetry = onRetry !== undefined && isBuyerWalletRequired(error) && paykitOrder.current === order.id;
        const message = showPaymentMethodRefusalToast({
          error,
          fallback: 'The payment action could not be completed.',
          title: ui('paymentActionFailed'),
          onRetry: canRetry
            ? () => {
                if (retry.current === message) onRetry();
              }
            : undefined,
          text: failureText,
        });
        if (canRetry) retry.current = message;
      } finally {
        setPendingAction(null);
      }
    },
    [onPaymentChanged, markPaykitRefused, order.id, ui, failureText],
  );

  const bind = async (method: PaymentMethodKind) => {
    if (bindInFlight.current) return;
    bindInFlight.current = true;
    endRetry();
    try {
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
      // Trying again is a new choice of the same method, with the delivery address of that moment.
      await runAction('bind', run, () => void latestBind.current(method));
    } finally {
      bindInFlight.current = false;
    }
  };
  const latestBind = useRef(bind);
  useEffect(() => {
    latestBind.current = bind;
  });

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

  return {
    availableMethods,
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
