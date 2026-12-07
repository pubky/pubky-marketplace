'use client';

import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslations } from 'next-intl';
import type { ListingCurrencyCode } from '@/config/currencies';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { CommerceShippingPresetModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import {
  type MarketplaceShippingPresetFields,
  shippingFieldsToPresetInput,
} from './useMarketplaceShippingPresets.types';

/** The stored primary key is `${owner_id}:${presetId}`; the controller takes the bare id. */
export function bareShippingPresetId(preset: CommerceShippingPresetModelSchema): string {
  return preset.id.slice(preset.owner_id.length + 1);
}

/**
 * The seller's device-local shipping preset templates
 * (`commerce_shipping_presets`). Presets are authoring convenience only —
 * nothing about them is published; applying one just fills the sell studio's
 * shipping fields, and the listing record keeps its existing shape.
 */
export function useMarketplaceShippingPresets() {
  const ui = useTranslations('useMarketplaceShippingPresets');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);

  const presets = useLiveQuery(
    async () => {
      if (!currentUserPubky) return [];
      return await CommerceController.getShippingPresets();
    },
    [currentUserPubky],
    undefined,
  );

  const saveFromFields = async (
    presetId: string | null,
    fields: MarketplaceShippingPresetFields,
    currency: ListingCurrencyCode,
  ): Promise<boolean> => {
    const input = shippingFieldsToPresetInput(fields, currency);
    if (!input) {
      toast({
        variant: 'error',
        description: ui('completeTheShippingLabelPriceAndDeliveryEstimates'),
      });
      return false;
    }
    try {
      await CommerceController.commitUpsertShippingPreset(presetId ?? crypto.randomUUID().replaceAll('-', ''), input);
      toast({
        title: ui('shippingPresetSaved'),
        description: ui('labelIsReadyToApplyToFutureListings', { label: String(input.label) }),
      });
      return true;
    } catch {
      toast({ variant: 'error', description: ui('theShippingPresetCouldNotBeSaved') });
      return false;
    }
  };

  const remove = async (preset: CommerceShippingPresetModelSchema): Promise<void> => {
    try {
      await CommerceController.commitDeleteShippingPreset(bareShippingPresetId(preset));
    } catch {
      toast({ variant: 'error', description: ui('theShippingPresetCouldNotBeDeleted') });
    }
  };

  return {
    presets: presets ?? [],
    isLoading: presets === undefined,
    saveFromFields,
    remove,
  };
}
