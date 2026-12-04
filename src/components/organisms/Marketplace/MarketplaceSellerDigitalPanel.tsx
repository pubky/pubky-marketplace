'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Heading } from '@/atoms/Heading/Heading';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useSellerDigitalDelivery } from '@/hooks/useSellerDigitalDelivery/useSellerDigitalDelivery';
import {
  DIGITAL_RELEASE_REFUSAL_COPY,
  digitalEvidenceLines,
  digitalPaymentTakenBack,
  isDigitalOrderEnded,
} from '@/libs/commerce/digital';
import { SETTINGS_SECTION_CONTENT_CLASSNAME } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * The seller's delivery panel on a digital order (digital delivery design §3
 * "Seller's orders", §4.3): the delivery evidence; for email lines Show email,
 * then Mark emailed; Mark delivered for message lines. The address is masked from
 * session replay and dropped when hidden or once marked.
 */
export function MarketplaceSellerDigitalPanel({
  order,
  onChanged,
}: {
  order: MarketplaceOrder;
  onChanged?: () => Promise<void> | void;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceSellerDigitalPanel');
  const delivery = useSellerDigitalDelivery(order, onChanged);
  const { email, evidence } = delivery;
  const locale = useLocale();
  const flow = useTranslations('CommerceFlow');
  const evidenceLines =
    evidence.status === 'ready' && evidence.record.orderId === order.id
      ? digitalEvidenceLines(evidence.record, order.lines, order, { locale, text: flow })
      : [];
  if (
    delivery.channels.length === 0 &&
    !delivery.awaitsRelease &&
    evidence.status !== 'failed' &&
    evidenceLines.length === 0
  ) {
    return null;
  }
  const paid = order.state === 'paid';
  const takenBack = digitalPaymentTakenBack(order);
  const canShowEmail =
    delivery.channels.includes('email') &&
    order.receiptId !== null &&
    !isDigitalOrderEnded(order.state) &&
    takenBack === null;

  return (
    <section
      className={`${SETTINGS_SECTION_CONTENT_CLASSNAME} mt-3`}
      aria-label={ui('delivery')}
      data-surface="order-seller-digital-panel"
    >
      <Heading level={3} size="sm" className="text-base font-semibold">
        {ui('delivery')}
      </Heading>
      {evidenceLines.map((line) => (
        <Typography key={line} as="p" className="text-sm text-muted-foreground" data-testid="seller-digital-evidence">
          {line}
        </Typography>
      ))}
      {evidence.status === 'failed' && (
        <div className="flex flex-wrap items-center gap-2" data-testid="seller-digital-evidence-failed">
          <Typography as="p" role="alert" className="text-sm text-muted-foreground">
            {productText('theDeliveryRecordCouldnTBeLoaded')}
          </Typography>
          <Button size="sm" variant="secondary" className="rounded-full" onClick={delivery.retryEvidence}>
            {productText('retry')}
          </Button>
        </div>
      )}
      {takenBack && delivery.channels.includes('email') && (
        <Typography
          as="p"
          role="status"
          className="text-sm text-muted-foreground"
          data-testid="seller-digital-withheld"
        >
          {takenBack === 'payment_reversed'
            ? productText('thePaymentWasReversedSoTheBuyerSEmail')
            : productText('paypalRefundedThisPaymentSoTheBuyerSEmail')}
        </Typography>
      )}
      {delivery.awaitsRelease && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="seller-digital-release-pending">
          {takenBack === null
            ? productText('theBuyerCanOpenThisPurchaseOnceYouRelease')
            : DIGITAL_RELEASE_REFUSAL_COPY.taken_back}
        </Typography>
      )}
      {email.status === 'loading' && <Skeleton className="h-5 w-64" aria-label={ui('loadingTheBuyerSEmail')} />}
      {email.status === 'shown' && (
        <div className="grid gap-2">
          <Typography
            as="p"
            className="text-sm font-medium break-all"
            data-sentry-mask
            data-testid="seller-delivery-email"
          >
            {email.email.deliveryEmail}
          </Typography>
          <Typography as="p" className="text-xs text-muted-foreground">
            {productText('useThisAddressOnlyToDeliverThisOrderKeep')}
          </Typography>
        </div>
      )}
      {email.status === 'refused' && (
        <Typography as="p" role="alert" className="text-sm text-muted-foreground">
          {email.message}
        </Typography>
      )}
      <div className="flex flex-wrap gap-2">
        {delivery.awaitsRelease && takenBack === null && (
          <Button size="sm" className="rounded-full" disabled={delivery.acting} onClick={() => void delivery.release()}>
            {productText('releaseToBuyer')}
          </Button>
        )}
        {canShowEmail &&
          (email.status === 'shown' ? (
            <Button size="sm" variant="secondary" className="rounded-full" onClick={delivery.hideEmail}>
              {productText('hideEmail')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="rounded-full"
              disabled={email.status === 'loading'}
              onClick={() => void delivery.showEmail()}
            >
              {productText('showEmail')}
            </Button>
          ))}
        {paid && delivery.channels.includes('email') && (
          <Button
            size="sm"
            className="rounded-full"
            disabled={delivery.acting}
            onClick={() => void delivery.mark('email')}
          >
            {productText('markEmailed')}
          </Button>
        )}
        {paid && delivery.channels.includes('message') && (
          <Button
            size="sm"
            className="rounded-full"
            disabled={delivery.acting}
            onClick={() => void delivery.mark('message')}
          >
            {productText('markDelivered')}
          </Button>
        )}
      </div>
      {delivery.message && (
        <Typography as="p" role="status" className="text-sm text-muted-foreground">
          {delivery.message}
        </Typography>
      )}
    </section>
  );
}
