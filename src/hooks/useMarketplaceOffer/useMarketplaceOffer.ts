'use client';

import { useTranslations } from 'next-intl';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import {
  marketplaceListingNotActiveMessage,
  marketplaceOfferFailureMessage,
  marketplaceRegionRefusalMessage,
} from '@/libs/commerce/failure-messages';
import { amountInputSchemaForAsset, amountInputToMoney, type CommerceAsset } from '@/libs/commerce/pricing';
import { isMarketplaceRevisionConflict } from '@/libs/commerce/transaction-commands';
import { toast } from '@/molecules/Toaster/toast';
import {
  type MarketplaceOfferData,
  marketplaceOfferDefaults,
  marketplaceOfferSchema,
} from './useMarketplaceOffer.types';

export interface UseMarketplaceOfferResult {
  form: UseFormReturn<MarketplaceOfferData>;
  submit: () => Promise<boolean>;
  reset: () => void;
}

/**
 * `priceAsset` is the listing's own pricing asset: the offer's money is built
 * in it (bitcoin offers on bitcoin listings, USD on USD) because the record and
 * service reject cross-asset amounts.
 */
export function useMarketplaceOffer(
  aggregateId: string,
  expectedRevision: number | null,
  onConflict: () => void | Promise<void>,
  priceAsset: CommerceAsset,
  isOwner = false,
): UseMarketplaceOfferResult {
  const ui = useTranslations('useMarketplaceOffer');
  const form = useForm<MarketplaceOfferData>({
    resolver: useLocalizedFormResolver(marketplaceOfferSchema),
    defaultValues: marketplaceOfferDefaults,
    mode: 'onChange',
  });

  const submit = async (): Promise<boolean> => {
    if (isOwner) {
      toast({ variant: 'error', description: ui('youCannotBuyYourOwnListing') });
      return false;
    }
    if (expectedRevision === null) return false;
    let succeeded = false;
    await form.handleSubmit(async (data) => {
      const assetCheck = amountInputSchemaForAsset(priceAsset).safeParse(data.amount);
      if (!assetCheck.success) {
        form.setError('amount', { message: assetCheck.error.issues[0]?.message ?? 'Enter a valid amount.' });
        return;
      }
      try {
        const response = await CommerceController.executeMarketplaceCommand({
          version: 1,
          commandId: crypto.randomUUID(),
          aggregateId,
          expectedRevision,
          issuedAt: new Date().toISOString(),
          kind: 'offer.create',
          payload: {
            amount: amountInputToMoney(data.amount, priceAsset),
            quantity: Number(data.quantity),
            expiresInSeconds: 24 * 60 * 60,
            message: data.message,
          },
        });
        if (!response.ok) {
          if (isMarketplaceRevisionConflict(response)) {
            await onConflict();
            toast({
              variant: 'error',
              description: ui('thisListingChangedSinceYouLoadedItThe'),
            });
            return;
          }
          toast({
            variant: 'error',
            description:
              marketplaceRegionRefusalMessage(response.error) ??
              marketplaceListingNotActiveMessage(response.error) ??
              marketplaceOfferFailureMessage(response.error.code, response.error.message),
          });
          return;
        }
        succeeded = true;
        toast({ title: ui('offerSent'), description: ui('theSellerHas24HoursToRespond') });
      } catch {
        toast({ variant: 'error', description: ui('couldNotSendThisOffer') });
      }
    })();
    return succeeded;
  };

  const reset = () => form.reset(marketplaceOfferDefaults);
  return { form, submit, reset };
}
