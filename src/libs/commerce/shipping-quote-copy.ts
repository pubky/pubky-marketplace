import type messages from '../../../messages/en-US.json';
import type { ShippingQuote, ShippingQuoteErrorCode } from './shipping-zones';

export type ShippingText = (
  key: keyof typeof messages.ShippingQuote,
  values?: Record<string, string | number>,
) => string;

export function formatShippingEstimate(quote: ShippingQuote, t: ShippingText): string {
  const { estimatedMinDays: min, estimatedMaxDays: max } = quote;
  return min === max ? t('days', { days: min }) : t('range', { min, max });
}

export function orderQuoteRefusalCopy(code: ShippingQuoteErrorCode, t: ShippingText): string {
  return code === 'SHIPPING_UNAVAILABLE_TO_COUNTRY' ? t('orderCountry') : t('orderRefusal', { reason: t(code) });
}
