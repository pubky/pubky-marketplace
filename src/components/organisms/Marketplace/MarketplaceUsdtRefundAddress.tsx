'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useWatch } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Heading } from '@/atoms/Heading/Heading';
import { RadioGroup, RadioGroupItem } from '@/atoms/RadioGroup/RadioGroup';
import { Typography } from '@/atoms/Typography/Typography';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useConfirmRefundDestination } from '@/hooks/useConfirmRefundDestination/useConfirmRefundDestination';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard/useCopyToClipboard';
import { formatOrderInstant, isPaymentGone } from '@/libs/commerce/checkout-hold';
import {
  formatUsdtRefundAmount,
  isUsdtRefundOrder,
  usdtRefundDueMoney,
  usdtRefundSurface,
} from '@/libs/commerce/usdt-refund';
import { Logger } from '@/libs/logger/logger';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ArbiscanLookupLink } from '@/molecules/Marketplace/ArbiscanLookupLink';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

const PANEL_CLASSNAME = 'mt-3 grid gap-3 rounded-md border border-border/60 bg-card/50 p-4';

type ActOnOrder = (order: MarketplaceOrder, kind: string, payload: Record<string, unknown>) => Promise<boolean>;

/**
 * The refund address on a USDT order (plan §2.6, W4). The buyer confirms where
 * a refund should go; the seller sees it, sends the refund from Bitkit and
 * records the Arbitrum transaction hash with "Record refund". Everything here
 * is a record of what people said and did: the Shop never moves or checks the
 * money. It renders only for orders projected as paid in USDT, and the
 * new-offer flag does not gate it, so an existing USDT order stays refundable
 * after the flag flips.
 */
export function MarketplaceUsdtRefundAddress({
  order,
  isBuyer,
  payment,
  actOnOrder,
}: {
  order: MarketplaceOrder;
  isBuyer: boolean;
  payment?: MarketplacePayment | null;
  actOnOrder: ActOnOrder;
}) {
  const surface = usdtRefundSurface(order, isBuyer, payment);
  if (surface.kind === 'hidden') return null;
  return surface.kind === 'buyer' ? (
    <BuyerRefundAddress
      order={order}
      phase={surface.phase}
      refundDue={surface.refundDue}
      undecided={surface.undecided}
      actOnOrder={actOnOrder}
    />
  ) : (
    <SellerRefundAddress
      order={order}
      phase={surface.phase}
      refundDue={surface.refundDue}
      paymentInReview={payment?.state === 'manual_review'}
      reviewAbandoned={payment?.state === 'expired' && payment.resolutionOutcome === 'abandoned'}
    />
  );
}

function AddressLine({ address, confirmedAt }: { address: string; confirmedAt?: string }) {
  const ui = useTranslations('MarketplaceUsdtRefundAddress');
  const locale = useLocale();
  const confirmed = formatOrderInstant(confirmedAt, locale);
  return (
    <div className="grid gap-1" data-testid="usdt-refund-destination">
      <Typography as="p" className="font-mono text-sm break-all" data-sentry-mask>
        {address}
      </Typography>
      <Typography as="p" className="text-xs text-muted-foreground">
        {confirmed ? ui('networkConfirmedAt', { confirmed }) : ui('usdtOnArbitrumOne')}
      </Typography>
      <ArbiscanLookupLink kind="address" value={address} />
    </div>
  );
}

function BuyerRefundAddress({
  order,
  phase,
  refundDue,
  undecided,
  actOnOrder,
}: {
  order: MarketplaceOrder;
  phase: 'needed' | 'confirmed' | 'recorded';
  refundDue: boolean;
  undecided?: boolean;
  actOnOrder: ActOnOrder;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceUsdtRefundAddress');
  const [editing, setEditing] = useState(false);
  // Offer the USDT address the buyer's Paykit wallet publishes, when it does (pubky/pubky-marketplace#371).
  const [paykitAddress, setPaykitAddress] = useState<string | null>(null);
  // Set once the buyer picks a choice, even if they pick the default again.
  const pickedRef = useRef(false);
  const { form, paymentAddress, submit, reset } = useConfirmRefundDestination(order, actOnOrder, paykitAddress);
  const source = useWatch({ control: form.control, name: 'source' });
  const destination = order.refundDestination ?? null;
  const showForm = phase === 'needed' || (phase === 'confirmed' && editing);
  useEffect(() => {
    if (!showForm) return;
    let active = true;
    CommerceController.fetchBuyerPaykitUsdtAddress(order.buyerPubky)
      .then((address) => {
        if (!active || !address) return;
        setPaykitAddress(address);
        // Preselect it only while the buyer hasn't picked a choice, ticked the
        // network box or typed an address: a late lookup never changes their pick.
        if (
          !pickedRef.current &&
          !form.getFieldState('source').isDirty &&
          !form.getValues('networkConfirmed') &&
          !form.getValues('address')
        ) {
          form.setValue('source', 'paykit');
        }
      })
      .catch((error: unknown) => {
        Logger.warn('Could not read the buyer Paykit USDT address', { error });
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per buyer while the form shows
  }, [showForm, order.buyerPubky]);
  const copy =
    phase === 'recorded'
      ? ui('buyerRecorded')
      : phase === 'confirmed'
        ? undecided
          ? ui('buyerConfirmedUnverified')
          : ui('buyerConfirmed')
        : refundDue
          ? ui('buyerNeededDue')
          : ui('buyerNeeded');

  const confirm = async () => {
    if (await submit()) setEditing(false);
  };

  return (
    <section className={PANEL_CLASSNAME} aria-label={productText('refundAddress')} data-testid="usdt-refund-buyer">
      <Heading level={3} size="sm" className="text-base font-semibold">
        {productText('refundAddress')}
      </Heading>
      <Typography as="p" className="text-sm text-muted-foreground">
        {copy}
      </Typography>
      {destination && <AddressLine address={destination.address} confirmedAt={destination.confirmedAt} />}
      {phase === 'confirmed' && !editing && (
        <div>
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full"
            onClick={() => {
              reset(destination?.address);
              pickedRef.current = false;
              setEditing(true);
            }}
          >
            {ui('changeAddress')}
          </Button>
        </div>
      )}
      {showForm && (
        <form
          className="grid gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          {(paymentAddress || paykitAddress) && (
            <Controller
              name="source"
              control={form.control}
              render={({ field }) => (
                <RadioGroup
                  value={field.value}
                  onValueChange={(value) => {
                    pickedRef.current = true;
                    field.onChange(value);
                  }}
                >
                  {paymentAddress && (
                    <RadioGroupItem
                      value="payment"
                      variant="box"
                      label={productText('sendItBackToTheAddressIPaidFrom')}
                      description={paymentAddress}
                    />
                  )}
                  <RadioGroupItem
                    value="another"
                    variant="box"
                    label={productText('sendItToAnotherArbitrumOneUsdtAddress')}
                  />
                  {/* Last, so a lookup that finishes late doesn't move the choices under the cursor. */}
                  {paykitAddress && (
                    <RadioGroupItem
                      value="paykit"
                      variant="box"
                      label={productText('sendItToMyPaykitUsdtAddress')}
                      description={paykitAddress}
                    />
                  )}
                </RadioGroup>
              )}
            />
          )}
          {((!paymentAddress && !paykitAddress) || source === 'another') && (
            <ControlledInputField
              name="address"
              control={form.control}
              label={ui('arbitrumOneUsdtAddress')}
              placeholder={ui('0x')}
            />
          )}
          <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-refund-network-warning">
            {productText('ifThisIsAnExchangeDepositAddressCheckThat')}
          </Typography>
          <Controller
            name="networkConfirmed"
            control={form.control}
            render={({ field, fieldState }) => (
              <div className="grid gap-1">
                <Checkbox
                  checked={field.value}
                  onCheckedChange={(checked) => field.onChange(checked === true)}
                  label={productText('thisAddressAcceptsUsdtOnArbitrumOne')}
                />
                {fieldState.error && (
                  <Typography as="p" role="alert" className="text-xs text-destructive">
                    {fieldState.error.message}
                  </Typography>
                )}
              </div>
            )}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" className="rounded-full" disabled={form.formState.isSubmitting}>
              {ui('confirmRefundAddress')}
            </Button>
            {editing && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="rounded-full"
                onClick={() => setEditing(false)}
              >
                {ui('cancel')}
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function SellerRefundAddress({
  order,
  phase,
  refundDue,
  paymentInReview,
  reviewAbandoned,
}: {
  order: MarketplaceOrder;
  phase: 'waiting' | 'confirmed' | 'recorded' | 'undecided';
  refundDue: boolean;
  paymentInReview: boolean;
  reviewAbandoned: boolean;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceUsdtRefundAddress');
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const { copyToClipboard } = useCopyToClipboard({
    successTitle: ui('addressCopied'),
    onSuccess: () => setCopied(true),
  });
  const destination = order.refundDestination ?? null;
  const due = usdtRefundDueMoney(order);
  const dueUsdt = isUsdtRefundOrder(order) ? formatUsdtRefundAmount(order, due.amountMinor, { locale }) : null;
  // A payment in review can still disappear, so nothing asks the seller to send money yet: the review form does,
  // once they choose Refunded. Nor for a gone one whose review closed as Abandoned. A paid order's refund is owed
  // once the order is cancelled or the return is received; until then a retained address stays neutral.
  const unsettled =
    phase === 'undecided' || (phase !== 'recorded' && (paymentInReview || (reviewAbandoned && isPaymentGone(order))));
  const copy = unsettled
    ? destination
      ? ui('sellerUnverifiedWithAddress')
      : ui('sellerUnverifiedWithoutAddress')
    : phase === 'recorded'
      ? typeof order.externalRefund?.receivedUnits === 'number'
        ? ui('sellerRecordedChecked')
        : ui('sellerRecorded')
      : phase === 'confirmed'
        ? refundDue
          ? ui('sellerConfirmed')
          : null
        : ui('sellerAwaitingBuyer');

  return (
    <section
      className={PANEL_CLASSNAME}
      aria-label={productText('buyerRefundAddress')}
      data-testid="usdt-refund-seller"
    >
      <Heading level={3} size="sm" className="text-base font-semibold">
        {productText('buyerRefundAddress')}
      </Heading>
      {copy && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {copy}
        </Typography>
      )}
      {destination && (
        <>
          <AddressLine address={destination.address} confirmedAt={destination.confirmedAt} />
          {dueUsdt && phase !== 'recorded' && !unsettled && refundDue && (
            <Typography as="p" className="text-sm" data-testid="usdt-refund-amount">
              {ui('refundAmountValue', { amount: dueUsdt })}
            </Typography>
          )}
          <div>
            <Button
              size="sm"
              variant="secondary"
              className="rounded-full"
              onClick={() => void copyToClipboard(destination.address)}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? ui('copied') : ui('copyAddress')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
