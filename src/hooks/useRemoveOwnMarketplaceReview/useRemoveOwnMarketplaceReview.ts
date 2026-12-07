'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import { toast } from '@/molecules/Toaster/toast';

export interface UseRemoveOwnMarketplaceReviewResult {
  /** The order whose review is being removed, or null. */
  removingOrderId: string | null;
  /** Resolves true once the review is gone locally (confirmed or queued for the homeserver). */
  remove: (orderId: string, options?: { withheld?: boolean }) => Promise<boolean>;
}

/**
 * Removes the signed-in user's published review of one order. The local row
 * goes at once; a homeserver DEL that does not go through stays in the outbox
 * until the owner reconciles the public copy in Orders.
 */
export function useRemoveOwnMarketplaceReview(): UseRemoveOwnMarketplaceReviewResult {
  const productText = useTranslations('ProductCopy');
  const [removingOrderId, setRemovingOrderId] = useState<string | null>(null);

  const remove = async (orderId: string, options: { withheld?: boolean } = {}): Promise<boolean> => {
    if (removingOrderId !== null) return false;
    setRemovingOrderId(orderId);
    try {
      const outcome = await CommerceController.commitDeleteOwnMarketplaceReview(orderId);
      if (outcome === 'queued') {
        toast({
          variant: 'warning',
          description:
            options.withheld === true
              ? productText('yourReviewIsWithdrawnHereOpenYourOrderTo')
              : productText('yourReviewIsRemovedHereOpenYourOrderTo'),
        });
      } else if (outcome === 'removed') {
        toast({
          description:
            options.withheld === true
              ? productText('yourReviewWasWithdrawnAndWillNotBePublished')
              : productText('yourReviewWasRemovedFromYourHomeserver'),
        });
      }
      return outcome !== 'absent';
    } catch {
      toast({ variant: 'error', description: productText('yourReviewCouldNotBeRemovedTryAgain') });
      return false;
    } finally {
      setRemovingOrderId(null);
    }
  };

  return { removingOrderId, remove };
}
