'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import { isMarketplaceAwardCheckoutEligible } from '@/core/services/marketplace/marketplace-projections';
import { useDeliveryKeyGate } from '@/hooks/useDeliveryKeyGate/useDeliveryKeyGate';
import { checkDestinationCountry } from '@/hooks/useMarketplaceSellerShipsTo/useMarketplaceSellerShipsTo';
import { BIND_FAIL_CANCEL_REASON, extractCheckoutOrderIds } from '@/libs/commerce/checkout-phase';
import {
  isBuyerWalletRequired,
  isPaykitUnavailableRefusal,
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceOfferCheckoutFailureMessage,
  marketplaceRegionRefusalMessage,
} from '@/libs/commerce/failure-messages';
import type { PaymentMethodKind } from '@/libs/commerce/payment-methods';
import { buildMarketplaceOrderAggregateId } from '@/libs/commerce/transaction-commands';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { showPaymentMethodRefusalToast } from '@/molecules/Toaster/payment-method-refusal-toast';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOffer, MarketplaceOfferAward, MarketplaceOrder } from '@/services/marketplace/marketplace';

type DeliveryAddress = {
  name: string;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: string;
};

export type MarketplaceOfferCheckoutResult =
  | { ok: true; orderId: string | null; boundOrder: MarketplaceOrder | null }
  | { ok: false; code: string | null; paykitUnavailable?: boolean };

export function useMarketplaceOfferCheckout(onCompleted?: () => Promise<void> | void) {
  const productText = useTranslations('ProductCopy');
  const flow = useTranslations('CommerceFlow');
  const failureText = useTranslations('CheckoutFailures');
  const ui = useTranslations('useMarketplaceOfferCheckout');
  const submittingRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    resolveKeys,
    pendingChange: pendingKeyChange,
    decide: decideKeyChange,
    blocked: deliveryKeyBlock,
  } = useDeliveryKeyGate();
  /**
   * `deliveryAddress` is null exactly for a pickup award: the command then
   * carries `fulfillment: 'pickup'` and no address. A shipped award sends the
   * same payload as before, so older service builds keep accepting it.
   */
  const submit = async (
    offer: MarketplaceOffer,
    deliveryAddress: DeliveryAddress | null,
    method?: PaymentMethodKind | null,
    onRetry?: () => void,
  ): Promise<MarketplaceOfferCheckoutResult> => {
    if (submittingRef.current) return { ok: false, code: 'SUBMITTING' };
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      let currentOffer: MarketplaceOffer | undefined;
      try {
        currentOffer = (await CommerceController.getMarketplaceOffers()).find(({ id }) => id === offer.id);
      } catch (error) {
        if (isMarketplaceSessionRequiredError(error)) {
          toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
          return { ok: false, code: 'SESSION_REQUIRED' };
        }
        throw error;
      }
      if (!currentOffer) {
        toast({ variant: 'error', description: ui('thisOfferIsNoLongerAvailable') });
        return { ok: false, code: 'AWARD_UNAVAILABLE' };
      }
      const award: MarketplaceOfferAward | undefined = currentOffer.award;
      if (!award || award.state !== 'active' || !isMarketplaceAwardCheckoutEligible(award)) {
        toast({ variant: 'error', description: productText('checkoutForThisOfferIsUnavailable') });
        return { ok: false, code: 'AWARD_UNAVAILABLE' };
      }
      const commandId = crypto.randomUUID();
      let addressFields:
        | { fulfillment: 'pickup' }
        | { deliveryAddress: DeliveryAddress }
        | { deliveryAddressEnvelope: { keyId: string; envelope: string } } = { fulfillment: 'pickup' };
      if (deliveryAddress) {
        const sellerPubky = award.listing.sellerPubky;
        const destinationError = await checkDestinationCountry(deliveryAddress.countryCode, [sellerPubky]);
        if (destinationError) {
          toast({ variant: 'error', description: destinationError });
          return { ok: false, code: 'DESTINATION_COUNTRY' };
        }
        const gate = await resolveKeys([sellerPubky]);
        if (!gate.ok) return { ok: false, code: 'DELIVERY_KEY' };
        const key = gate.keys.get(sellerPubky);
        if (key) {
          const [sealed] = await CommerceController.sealDeliveryAddressForCheckout({
            checkoutCommandId: commandId,
            address: deliveryAddress,
            keys: new Map([[sellerPubky, key]]),
          });
          addressFields = { deliveryAddressEnvelope: { keyId: sealed.keyId, envelope: sealed.envelope } };
        } else {
          addressFields = { deliveryAddress };
        }
      }
      try {
        const response = await CommerceController.commitOfferCheckout({
          version: 1,
          commandId,
          aggregateId: currentOffer.aggregateId,
          expectedRevision: currentOffer.revision,
          issuedAt: new Date().toISOString(),
          kind: 'offer.checkout',
          payload: {
            offerId: currentOffer.id,
            awardId: award.id,
            listingAggregateId: award.listing.aggregateId,
            listingRevision: award.listing.listingRevision,
            listingRecordSha256: award.listing.listingRecordSha256,
            variantId: award.variant.id,
            quantity: award.quantity,
            ...addressFields,
          },
        });
        if (!response.ok) {
          toast({
            variant: 'error',
            description:
              marketplaceRegionRefusalMessage(response.error) ??
              marketplaceOfferCheckoutFailureMessage(response.error.code, flow),
          });
          return { ok: false, code: response.error.code };
        }
        const createdOrder = response.result.order;
        const orderId =
          createdOrder &&
          typeof createdOrder === 'object' &&
          'id' in createdOrder &&
          typeof createdOrder.id === 'string'
            ? createdOrder.id
            : (extractCheckoutOrderIds(response.result)[0] ?? null);
        let boundOrder: MarketplaceOrder | null = null;
        if (method && orderId) {
          try {
            boundOrder = await CommerceController.bindPaymentMethod(orderId, method);
          } catch (bindError) {
            if (isBuyerWalletRequired(bindError)) {
              // The order stays open: canceling it would lose the accepted price.
              showPaymentMethodRefusalToast({
                error: bindError,
                fallback: MARKETPLACE_FAILURE_MESSAGES.checkout,
                text: failureText,
              });
              await onCompleted?.();
              return { ok: true, orderId, boundOrder: null };
            }
            try {
              await CommerceController.executeMarketplaceCommand({
                version: 1,
                commandId: crypto.randomUUID(),
                aggregateId: buildMarketplaceOrderAggregateId(orderId),
                expectedRevision: 1,
                issuedAt: new Date().toISOString(),
                kind: 'order.cancel_request',
                payload: { orderId, reason: BIND_FAIL_CANCEL_REASON },
              });
            } catch {
              // Bind already failed; leftover expires on the hold clock.
            }
            showPaymentMethodRefusalToast({
              error: bindError,
              fallback: MARKETPLACE_FAILURE_MESSAGES.checkout,
              onRetry,
            });
            return {
              ok: false,
              code: 'BIND_FAILED',
              ...(isPaykitUnavailableRefusal(bindError) ? { paykitUnavailable: true } : {}),
            };
          }
        }
        await onCompleted?.();
        return { ok: true, orderId, boundOrder };
      } catch (error) {
        if (isMarketplaceSessionRequiredError(error)) {
          toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
          return { ok: false, code: 'SESSION_REQUIRED' };
        }
        toast({ variant: 'error', description: productText('checkoutCouldNotBeCompleted') });
        return { ok: false, code: null };
      }
    } catch {
      toast({ variant: 'error', description: productText('checkoutForThisOfferIsUnavailable') });
      return { ok: false, code: 'AWARD_UNAVAILABLE' };
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return { submit, isSubmitting, pendingKeyChange, decideKeyChange, deliveryKeyBlock };
}
