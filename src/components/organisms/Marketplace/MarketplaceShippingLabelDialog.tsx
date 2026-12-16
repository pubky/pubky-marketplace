'use client';

import { useState } from 'react';
import { LoaderCircle, Printer, Ship } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { CommerceController } from '@/controllers/commerce/commerce';
import { shippingFailureMessage } from '@/libs/commerce/failure-messages';
import type { ShippingLabel, ShippoRate } from '@/libs/commerce/shipping';
import { isUsdtFulfilmentBlocked } from '@/libs/commerce/usdt-buyer-status';
import { Logger } from '@/libs/logger/logger';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * Seller-side Shippo label purchase for a paid order: confirm the parcel,
 * quote REAL rates against the seller's own Shippo account, buy one (real
 * money, charged by Shippo to the seller), then print the label and reuse
 * its tracking number for the ship action.
 *
 * Everything runs in this browser: the delivery address is opened with the
 * key kept on this device, goes to Shippo for the quote and nowhere else, and
 * is not stored. The marketplace service is never called. When this device
 * cannot open the address the dialog says so and no Shippo call is made.
 */
export function MarketplaceShippingLabelDialog({
  order,
  actOnOrder,
}: {
  order: MarketplaceOrder;
  actOnOrder: (order: MarketplaceOrder, kind: string, payload: Record<string, unknown>) => Promise<boolean>;
}) {
  const productText = useTranslations('ProductCopy');
  const dimensions = useTranslations('MarketplaceListingForm');
  const failure = useTranslations('CheckoutFailures');
  const ui = useTranslations('MarketplaceShippingLabelDialog');
  const [open, setOpen] = useState(false);
  const [weightGrams, setWeightGrams] = useState('');
  const [lengthMm, setLengthMm] = useState('');
  const [widthMm, setWidthMm] = useState('');
  const [heightMm, setHeightMm] = useState('');
  const [rates, setRates] = useState<ShippoRate[] | null>(null);
  const [label, setLabel] = useState<ShippingLabel | null>(null);
  const [pending, setPending] = useState<'quote' | 'buy' | 'load' | 'ship' | null>(null);
  const [addressProblem, setAddressProblem] = useState<'undecryptable' | 'none' | null>(null);

  if (!isDurableCommerceMode(getCommerceAdapterMode())) return null;

  const openDialog = async () => {
    setOpen(true);
    setAddressProblem(null);
    setPending('load');
    try {
      const stored = await CommerceController.getShippingLabel(order.id);
      setLabel(stored);
    } catch (error) {
      Logger.error('Failed to load the stored shipping label', { error });
    } finally {
      setPending(null);
    }
  };

  const parcel = () => {
    const values = [weightGrams, lengthMm, widthMm, heightMm].map((value) => Number(value.trim()));
    if (values.some((value) => !Number.isInteger(value) || value <= 0)) return null;
    const [weight, length, width, height] = values;
    return { weightGrams: weight, lengthMm: length, widthMm: width, heightMm: height };
  };

  const quote = async () => {
    const body = parcel();
    if (!body) {
      toast({ description: ui('enterTheParcelWeightGAndDimensionsMm') });
      return;
    }
    setPending('quote');
    setRates(null);
    setAddressProblem(null);
    try {
      const result = await CommerceController.quoteShippingRates(order, body);
      if (result.kind === 'rates') setRates(result.rates);
      else setAddressProblem(result.kind);
    } catch (error) {
      Logger.error('Failed to quote shipping rates', { error });
      toast({
        title: ui('couldNotQuoteRates'),
        description: shippingFailureMessage(error, failure('shippingRatesUnavailable'), failure),
      });
    } finally {
      setPending(null);
    }
  };

  const buy = async (rate: ShippoRate) => {
    setPending('buy');
    try {
      const purchased = await CommerceController.purchaseShippingLabel(order.id, rate.rateId);
      setLabel(purchased);
      setRates(null);
      toast({
        description: ui('labelPurchasedCarrierServicelevel', {
          carrier: String(purchased.carrier),
          servicelevel: String(purchased.servicelevel),
        }),
      });
    } catch (error) {
      Logger.error('Failed to purchase the shipping label', { error });
      toast({
        title: ui('labelPurchaseFailed'),
        description: shippingFailureMessage(error, failure('shippingLabelFailed'), failure),
      });
    } finally {
      setPending(null);
    }
  };

  const shipWithLabel = async () => {
    if (!label) return;
    setPending('ship');
    try {
      if (
        await actOnOrder(order, 'fulfillment.ship', {
          carrier: label.carrier,
          trackingNumber: label.trackingNumber,
        })
      ) {
        setOpen(false);
      }
    } finally {
      setPending(null);
    }
  };

  const canShip = ['paid', 'processing'].includes(order.state);
  const fulfilmentBlocked = isUsdtFulfilmentBlocked(order);

  return (
    <>
      <Button size="default" variant="secondary" className="rounded-full" onClick={() => void openDialog()}>
        <Ship className="size-4" />
        {ui('shippingLabel')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{ui('shippingLabel')}</DialogTitle>
          </DialogHeader>
          {pending === 'load' ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />
              {ui('checkingForAPurchasedLabel')}
            </div>
          ) : label ? (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">
                  {label.carrier} {label.servicelevel}
                </Badge>
                <Badge variant="outline">
                  {label.amount} {label.currency}
                </Badge>
              </div>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('tracking')} {label.trackingNumber}
                {ui('theLabelWasPurchasedThroughYourOwnShippo')}
              </Typography>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" className="rounded-full">
                  <a href={label.labelUrl} target="_blank" rel="noopener noreferrer">
                    <Printer className="size-4" />
                    {ui('printLabel')}
                  </a>
                </Button>
                {canShip && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="rounded-full"
                    disabled={pending !== null || fulfilmentBlocked}
                    onClick={() => void shipWithLabel()}
                  >
                    {pending === 'ship' ? <LoaderCircle className="size-4 animate-spin" /> : null}
                    {ui('markShippedWithThisTracking')}
                  </Button>
                )}
              </div>
              {canShip && fulfilmentBlocked && (
                <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-payment-not-final">
                  {productText('waitToShipThisUsdtPaymentIsnTFinal')}
                </Typography>
              )}
            </div>
          ) : (
            <div className="grid gap-3">
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('quoteRealRatesFromYourOwnShippoAccount')}
              </Typography>
              {addressProblem && (
                <Typography
                  as="p"
                  className="text-sm text-destructive"
                  role="alert"
                  data-testid="shipping-address-problem"
                >
                  {addressProblem === 'undecryptable'
                    ? productText('thisDeliveryAddressCannotBeOpenedOnThisDevice')
                    : productText('theDeliveryAddressIsNotAvailableForThisOrder')}
                </Typography>
              )}
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    [dimensions('weightValue1', { value1: 'g' }), weightGrams, setWeightGrams, 'label-weight'],
                    [dimensions('lengthValue1', { value1: 'mm' }), lengthMm, setLengthMm, 'label-length'],
                    [dimensions('widthValue1', { value1: 'mm' }), widthMm, setWidthMm, 'label-width'],
                    [dimensions('heightValue1', { value1: 'mm' }), heightMm, setHeightMm, 'label-height'],
                  ] as const
                ).map(([fieldLabel, value, setValue, id]) => (
                  <div key={id} className="grid gap-1">
                    <Label htmlFor={id} className={FORM_LABEL_CLASSES}>
                      {fieldLabel}
                    </Label>
                    <Input
                      theme="dashed"
                      id={id}
                      inputMode="numeric"
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                    />
                  </div>
                ))}
              </div>
              <Button size="sm" className="w-fit rounded-full" disabled={pending !== null} onClick={() => void quote()}>
                {pending === 'quote' ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {ui('getRates')}
              </Button>
              {rates && (
                <div className="grid gap-2">
                  {rates.map((rate) => (
                    <div key={rate.rateId} className="flex flex-wrap items-center justify-between gap-2 rounded-md p-3">
                      <div className="min-w-0">
                        <Typography as="p" className="text-sm font-medium">
                          {rate.provider} {rate.servicelevel}
                        </Typography>
                        <Typography as="p" className="text-xs text-muted-foreground">
                          {rate.amount} {rate.currency}
                          {rate.estimatedDays
                            ? ui('estimateddaysDays', { estimatedDays: String(rate.estimatedDays) })
                            : ''}
                        </Typography>
                      </div>
                      <Button
                        size="sm"
                        className="rounded-full"
                        disabled={pending !== null}
                        onClick={() => void buy(rate)}
                      >
                        {pending === 'buy' ? <LoaderCircle className="size-4 animate-spin" /> : null}
                        {ui('buyFor')} {rate.amount} {rate.currency}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
              {ui('close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
