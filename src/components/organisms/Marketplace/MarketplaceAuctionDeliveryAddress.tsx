'use client';

import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Heading } from '@/atoms/Heading/Heading';
import { Label } from '@/atoms/Label/Label';
import { Link } from '@/atoms/Link/Link';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import type { useAuctionWinnerDeliveryAddress } from '@/hooks/useAuctionWinnerDeliveryAddress/useAuctionWinnerDeliveryAddress';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { DeliveryKeyBlockedNotice } from '@/molecules/Marketplace/DeliveryKeyBlockedNotice';
import { MarketplaceAddressFields } from '@/molecules/MarketplaceAddressFields/MarketplaceAddressFields';
import { MarketplaceDeliveryKeyChangeDialog } from '@/organisms/Marketplace/MarketplaceDeliveryKeyChangeDialog';

export type MarketplaceAuctionDeliveryAddressProps = {
  delivery: ReturnType<typeof useAuctionWinnerDeliveryAddress>;
  disabled?: boolean;
};

/**
 * Where an auction winner's order ships. The order is created when the
 * auction closes, so the address is asked for here, before a payment method,
 * and travels sealed to the seller with the method the winner picks.
 */
export function MarketplaceAuctionDeliveryAddress({
  delivery,
  disabled = false,
}: MarketplaceAuctionDeliveryAddressProps) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceAuctionDeliveryAddress');
  const { form, addresses, selectedAddressId } = delivery;
  return (
    <section className="grid gap-4" aria-label={ui('deliveryAddress')} data-testid="auction-delivery-address">
      <Heading level={3} size="sm" className="text-base font-semibold">
        {ui('deliveryAddress')}
      </Heading>
      <Typography as="p" className="text-sm text-muted-foreground">
        {ui('auctionsShipToYouTellTheSellerWhere')}
      </Typography>
      {addresses.length > 0 && (
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="auction-address-picker">{ui('savedAddresses')}</Label>
            <Link
              href={MARKETPLACE_ROUTES.SETTINGS_ADDRESSES}
              overrideDefaults
              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              {ui('manage')}
            </Link>
          </div>
          <Select
            value={selectedAddressId ?? 'new'}
            onValueChange={(value) => delivery.selectAddress(value === 'new' ? null : value)}
            disabled={disabled}
          >
            <SelectTrigger theme="secondary" id="auction-address-picker" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {addresses.map((address) => (
                <SelectItem key={address.id} value={address.id}>
                  {address.label} · {address.city}
                  {address.is_default ? ' ' + ui('default') : ''}
                </SelectItem>
              ))}
              <SelectItem value="new">{ui('newAddress')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <ControlledInputField name="name" control={form.control} label={ui('fullName')} disabled={disabled} />
      <MarketplaceAddressFields control={form.control} setValue={form.setValue} disabled={disabled} />
      <Typography as="p" className="text-sm text-muted-foreground">
        {productText('yourAddressIsEncryptedOnThisDeviceToThe')}
      </Typography>
      <DeliveryKeyBlockedNotice block={delivery.deliveryKeyBlock} />
      <MarketplaceDeliveryKeyChangeDialog change={delivery.pendingKeyChange} onDecision={delivery.decideKeyChange} />
    </section>
  );
}
