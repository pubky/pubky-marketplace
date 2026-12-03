'use client';

import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { usePackingSlipAddress } from '@/hooks/usePackingSlipAddress/usePackingSlipAddress';
import { bitcoinPaymentBreakdown, formatBitcoinAwareMoney } from '@/libs/commerce/bitcoin-payment-code';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { formatPublicKey } from '@/libs/utils/utils';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';

/**
 * A print-friendly packing slip for the seller, rendered purely from what the
 * seller's client legitimately holds: the order projection the transaction
 * service serves to participants.
 *
 * The seller's paid/processing shipping single-order projection carries the
 * delivery address sealed to this seller's delivery key. The dialog opens it
 * with the key kept on this device and holds the plaintext in component state
 * only (see `usePackingSlipAddress`). If this device cannot open it, the slip
 * says so and shows no address: there is no paste fallback and no guess.
 *
 * Printing uses plain browser print CSS (`@media print` rules in
 * `globals.css` keyed on `data-packing-slip`) — no PDF dependency.
 */
export function MarketplacePackingSlipDialog({ order }: { order: MarketplaceOrder }) {
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplacePackingSlipDialog');
  const [open, setOpen] = useState(false);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const { deliveryAddress, clear } = usePackingSlipAddress({ order, enabled: open });
  const serviceAddress = deliveryAddress.status === 'ready' ? deliveryAddress.address : null;
  // Pickup orders (local pickup design §A5): nothing is posted, so the
  // delivery-address block is suppressed — a pickup order never had an
  // address, and the meeting point is only ever visible to the buyer in the
  // app.
  const isPickup = order.fulfillment === 'pickup';
  const bitcoinBreakdown = bitcoinPaymentBreakdown(order);

  useEffect(() => {
    setOpen(false);
  }, [currentUserPubky]);

  const handleOpenChange = (next: boolean) => {
    // Closing the dialog always drops the decrypted address; it is held for
    // one print job, not remembered.
    if (!next) clear();
    setOpen(next);
  };

  return (
    <>
      <Button
        size="icon"
        variant="secondary"
        className="rounded-full"
        aria-label={ui('packingSlip')}
        onClick={() => setOpen(true)}
      >
        <Printer className="size-4" />
      </Button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-2xl border-border bg-popover" centered>
          <DialogHeader>
            <DialogTitle>{ui('packingSlip')}</DialogTitle>
          </DialogHeader>
          <div
            data-packing-slip
            className="rounded-md border border-neutral-300 bg-white p-6 font-mono text-sm text-black"
          >
            <div className="flex items-start justify-between gap-4 border-b border-neutral-300 pb-4">
              <div>
                <p className="text-lg font-bold tracking-wide uppercase">{ui('packingSlip')}</p>
                <p className="mt-1">
                  {ui('order')} {order.id.slice(0, 8)}
                </p>
                <p className="text-neutral-600">{order.id}</p>
              </div>
              <div className="text-right">
                <p>
                  {ui('ordered')} {order.createdAt.slice(0, 10)}
                </p>
                <p className="mt-1">
                  {ui('buyer')} {formatPublicKey({ key: order.buyerPubky, length: 12 })}
                </p>
              </div>
            </div>

            <table className="mt-4 w-full border-collapse">
              <thead>
                <tr className="border-b border-neutral-300 text-left">
                  <th className="py-1 pr-2 font-semibold">{ui('qty')}</th>
                  <th className="py-1 pr-2 font-semibold">{ui('item')}</th>
                  <th className="py-1 text-right font-semibold">{ui('subtotal')}</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((line) => (
                  <tr key={line.listingAggregateId} className="border-b border-neutral-200 align-top">
                    <td className="py-1.5 pr-2">{line.quantity}</td>
                    <td className="py-1.5 pr-2">
                      {line.title}
                      {/* The buyer's variant snapshot from checkout — the whole
                          point of a packing slip is packing the right variant. */}
                      {line.variantOptions?.length ? (
                        <span className="block text-xs text-neutral-800">
                          {line.variantOptions.map(({ name, value }) => `${name}: ${value}`).join(' · ')}
                        </span>
                      ) : null}
                      <span className="block text-xs text-neutral-600">
                        {formatCommerceMoney(line.unitPrice, displayLocale)} {ui('each')}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">{formatCommerceMoney(line.subtotal, displayLocale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2 ml-auto w-fit text-right">
              {bitcoinBreakdown ? (
                <>
                  <p>
                    {ui('items')} {formatBitcoinAwareMoney(bitcoinBreakdown.items, displayLocale)}
                  </p>
                  <p>
                    {ui('shipping')} {formatBitcoinAwareMoney(bitcoinBreakdown.shipping, displayLocale)}
                  </p>
                  <p>
                    {ui('paymentCode')} {formatBitcoinAwareMoney(bitcoinBreakdown.paymentCode, displayLocale)}
                  </p>
                  <p className="font-bold">
                    {ui('total')} {formatBitcoinAwareMoney(bitcoinBreakdown.payable, displayLocale)}
                  </p>
                </>
              ) : (
                <>
                  <p>
                    {ui('items')} {formatCommerceMoney(order.subtotal, displayLocale)}
                  </p>
                  <p>
                    {ui('shipping')} {formatCommerceMoney(order.shipping, displayLocale)}
                  </p>
                  <p className="font-bold">
                    {ui('total')} {formatCommerceMoney(order.total, displayLocale)}
                  </p>
                </>
              )}
            </div>

            {order.shipment && (
              <div className="mt-4 border-t border-neutral-300 pt-3">
                <p className="font-semibold">{ui('shipment')}</p>
                <p>
                  {order.shipment.carrier} · {order.shipment.trackingNumber}
                </p>
              </div>
            )}

            <div className="mt-4 border-t border-neutral-300 pt-3">
              <p className="font-semibold">{ui('deliverTo')}</p>
              {isPickup ? (
                <p className="mt-1 text-xs leading-relaxed text-neutral-700">
                  {ui('localPickupMeetingPointIsOnlyVisibleTo')}
                </p>
              ) : serviceAddress ? (
                <div className="mt-1" data-sentry-mask>
                  <p>{serviceAddress.name}</p>
                  <p>{serviceAddress.line1}</p>
                  {serviceAddress.line2 ? <p>{serviceAddress.line2}</p> : null}
                  <p>
                    {serviceAddress.city}, {serviceAddress.region} {serviceAddress.postalCode}
                  </p>
                  <p>{serviceAddress.countryCode}</p>
                </div>
              ) : deliveryAddress.status === 'undecryptable' ? (
                <p className="mt-1 text-xs leading-relaxed text-neutral-700" role="alert">
                  {productText('thisDeliveryAddressCannotBeOpenedOnThisDevice')}
                </p>
              ) : deliveryAddress.status === 'loading' ? (
                <p className="mt-1 text-xs leading-relaxed text-neutral-700">
                  {productText('openingTheDeliveryAddressOnThisDevice')}
                </p>
              ) : (
                <>
                  <p className="mt-1 text-xs leading-relaxed text-neutral-700">
                    {productText('theDeliveryAddressIsNotAvailableForThisOrder')}
                  </p>
                  <div className="mt-3 space-y-4" aria-hidden="true">
                    <div className="border-b border-neutral-400" />
                    <div className="border-b border-neutral-400" />
                    <div className="border-b border-neutral-400" />
                  </div>
                </>
              )}
            </div>

            <div className="mt-4 border-t border-neutral-300 pt-3">
              <p className="font-semibold">{ui('notes')}</p>
              <div className="mt-3 space-y-4" aria-hidden="true">
                <div className="border-b border-neutral-400" />
                <div className="border-b border-neutral-400" />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => handleOpenChange(false)}>
              {ui('close')}
            </Button>
            <Button className="rounded-full" onClick={() => window.print()}>
              <Printer className="size-4" />
              {ui('print')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
