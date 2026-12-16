'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useWatch } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { useOrderTracking } from '@/hooks/useOrderTracking/useOrderTracking';
import { OTHER_CARRIER_ID } from '@/libs/commerce/carriers';
import { canEditOrderTracking, hasTrackingNumber } from '@/libs/commerce/order-tracking';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { MarketplaceCarrierSelect } from '@/molecules/Marketplace/MarketplaceCarrierSelect';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * The seller's way to add or correct tracking after an order is marked
 * shipped. Renders nothing unless the service would accept the change: the
 * seller's own order, shipped and not yet delivered.
 */
export function MarketplaceTrackingDialog({
  order,
  isBuyer = false,
  onChanged,
}: {
  order: MarketplaceOrder;
  isBuyer?: boolean;
  /** Reloads the order list after a save. */
  onChanged: () => Promise<void> | void;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceTrackingDialog');
  const [open, setOpen] = useState(false);
  const tracking = useOrderTracking(order, onChanged);
  const carrierChoice = useWatch({ control: tracking.form.control, name: 'carrierChoice' });

  if (!canEditOrderTracking(order, isBuyer)) return null;

  const label = hasTrackingNumber(order.shipment) ? productText('editTracking') : productText('addTracking');

  const submit = async () => {
    if (await tracking.submit()) setOpen(false);
  };

  return (
    <>
      <Button
        size="default"
        variant="secondary"
        className="rounded-full"
        onClick={() => {
          tracking.reset();
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-full max-w-lg border-border bg-popover" centered>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
          </DialogHeader>
          <MarketplaceCarrierSelect control={tracking.form.control} name="carrierChoice" id="tracking-carrier-select" />
          {carrierChoice === OTHER_CARRIER_ID && (
            <ControlledInputField name="carrier" control={tracking.form.control} label={ui('carrierName')} />
          )}
          <ControlledInputField name="trackingNumber" control={tracking.form.control} label={ui('trackingNumber')} />
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
              {ui('cancel')}
            </Button>
            <Button className="rounded-full" onClick={submit} disabled={tracking.isSubmitting}>
              {ui('save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
