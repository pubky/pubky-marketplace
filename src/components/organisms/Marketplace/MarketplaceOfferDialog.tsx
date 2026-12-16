'use client';

import { useState } from 'react';
import { HandCoins } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import { useBuyerCountry } from '@/hooks/useBuyerCountry/useBuyerCountry';
import { useCommerceAvailability } from '@/hooks/useCommerceAvailability/useCommerceAvailability';
import { useMarketplaceOffer } from '@/hooks/useMarketplaceOffer/useMarketplaceOffer';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { formatCommerceMoney } from '@/libs/commerce/format';
import {
  AMOUNT_EXAMPLES,
  amountInputExample,
  amountInputUnitLabel,
  type CommerceAsset,
  tryAmountInputToMoney,
} from '@/libs/commerce/pricing';
import type { CommerceMoney } from '@/libs/commerce/transaction-contracts';
import { getEuFenceEnabled } from '@/libs/runtime-config/runtime-config';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { BuyerCountryField } from '@/molecules/Marketplace/BuyerCountryField';

export function MarketplaceOfferDialog({
  aggregateId,
  expectedRevision,
  priceAsset,
  askingPrice = null,
  isSessionRequired = false,
  onSessionRequired,
  onAccepted,
  isOwner = false,
  holdDisabled = false,
  holdLabel,
  regionHeld = false,
}: {
  aggregateId: string;
  expectedRevision: number | null;
  /** The listing's own pricing asset — offers are made in it, never converted. */
  priceAsset: CommerceAsset;
  askingPrice?: CommerceMoney | null;
  isSessionRequired?: boolean;
  onSessionRequired?: () => void;
  onAccepted: () => void | Promise<void>;
  isOwner?: boolean;
  holdDisabled?: boolean;
  holdLabel?: string;
  /** Commerce is blocked for this listing (its seller's country); the visitor's own region is read here. */
  regionHeld?: boolean;
}) {
  const ui = useTranslations('MarketplaceOfferDialog');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const commerce = useCommerceAvailability();
  const commerceHeld = regionHeld || commerce.held;
  // `onAccepted` refreshes the projection, which is exactly the recovery a
  // revision conflict needs: reload the terms/revision, then the user re-offers.
  const offer = useMarketplaceOffer(aggregateId, expectedRevision, onAccepted, priceAsset, isOwner);
  const { requireAuth } = useRequireAuth();
  const amount = offer.form.watch('amount');
  const comparableAsking = askingPriceComparableToAsset(askingPrice, priceAsset);
  const askingPriceLine = comparableAsking
    ? ui('askingPrice', { price: formatCommerceMoney(comparableAsking, locale) })
    : null;
  const comparisonLine = formatOfferComparisonLine(amount, comparableAsking, priceAsset, ui);

  const buyer = useBuyerCountry();
  const showsCountry = getEuFenceEnabled();
  const needsCountry = showsCountry && buyer.country === null;
  const submit = async () => {
    if (!(await offer.submit())) return;
    setOpen(false);
    offer.reset();
    await onAccepted();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setOpen(false);
          return;
        }
        if (isSessionRequired) {
          requireAuth(() => onSessionRequired?.());
          return;
        }
        if (holdDisabled || commerceHeld) return;
        requireAuth(() => setOpen(true));
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="default"
          variant="secondary"
          className="w-fit rounded-full"
          disabled={isOwner || holdDisabled || commerceHeld || (expectedRevision === null && !isSessionRequired)}
        >
          <HandCoins className="size-4" />
          {isOwner ? ui('youCannotBuyYourOwnListing') : holdDisabled ? (holdLabel ?? ui('held')) : ui('makeOffer')}
        </Button>
      </DialogTrigger>
      <DialogContent className="border-border bg-popover">
        <DialogHeader>
          <DialogTitle>{ui('makeAPrivateOffer')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <ControlledInputField
            decimal
            name="amount"
            control={offer.form.control}
            label={ui('offerAmountValue1', { value1: String(amountInputUnitLabel(priceAsset)) })}
            placeholder={amountInputExample(priceAsset, AMOUNT_EXAMPLES.offer)}
          />
          {(askingPriceLine || comparisonLine) && (
            <div className="-mt-2 grid gap-1">
              {askingPriceLine && (
                <Typography as="p" className="text-sm text-muted-foreground">
                  {askingPriceLine}
                </Typography>
              )}
              {comparisonLine && (
                <Typography as="p" className="text-sm text-brand">
                  {comparisonLine}
                </Typography>
              )}
            </div>
          )}
          <ControlledInputField name="quantity" control={offer.form.control} label={ui('quantity')} placeholder="1" />
          <ControlledTextareaField
            name="message"
            control={offer.form.control}
            label={ui('messageOptional')}
            placeholder={ui('addContextForTheSeller')}
            rows={4}
          />
        </div>
        {showsCountry && (
          <BuyerCountryField value={buyer.country} onChange={buyer.setCountry} id="dialog-buyer-country" />
        )}
        <DialogFooter>
          <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
            {ui('cancel')}
          </Button>
          <Button className="rounded-full" onClick={submit} disabled={needsCountry}>
            {ui('sendOffer')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function askingPriceComparableToAsset(
  askingPrice: CommerceMoney | null,
  priceAsset: CommerceAsset,
): CommerceMoney | null {
  if (!askingPrice || askingPrice.currency !== priceAsset.currency) return null;
  return askingPrice;
}

function formatOfferComparisonLine(
  amount: string,
  askingPrice: CommerceMoney | null,
  priceAsset: CommerceAsset,
  text: ReturnType<typeof useTranslations>,
): string | null {
  if (!askingPrice || askingPrice.amountMinor <= 0 || amount.trim() === '') return null;

  const offerAmount = tryAmountInputToMoney(amount, priceAsset);
  if (offerAmount === null || offerAmount.amountMinor <= 0) return null;

  const difference = offerAmount.amountMinor - askingPrice.amountMinor;
  if (difference === 0) return text('matchesAsking');

  const percent = Math.max(1, Math.round((Math.abs(difference) / askingPrice.amountMinor) * 100));
  return text(difference < 0 ? 'belowAsking' : 'aboveAsking', { fraction: percent / 100 });
}
