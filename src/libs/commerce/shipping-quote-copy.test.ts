import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import messages from '../../../messages/en-US.json';
import { orderQuoteRefusalCopy } from './shipping-quote-copy';
import type { ShippingQuoteErrorCode } from './shipping-zones';

const t = createTranslator({ locale: 'en-US', messages, namespace: 'ShippingQuote' });

const CODES: ShippingQuoteErrorCode[] = [
  'INVALID_DESTINATION',
  'INVALID_QUANTITY',
  'INVALID_SUBTOTAL',
  'SHIPPING_SUBTOTAL_REQUIRED',
  'INVALID_SHIPPING_RATE',
  'SHIPPING_UNAVAILABLE_TO_COUNTRY',
  'UNKNOWN_SHIPPING_RATE',
  'SHIPPING_OVERFLOW',
];

describe('quote refusal copy', () => {
  it('names a country refusal as a country refusal and nothing else', () => {
    expect(t('SHIPPING_UNAVAILABLE_TO_COUNTRY')).toMatch(/does not ship to your country/);
    for (const code of CODES.filter((entry) => entry !== 'SHIPPING_UNAVAILABLE_TO_COUNTRY')) {
      expect(t(code)).not.toMatch(/does not ship to your country/);
      expect(orderQuoteRefusalCopy(code, t)).not.toMatch(/does not ship to that country/);
    }
  });

  it('gives every code its own message', () => {
    expect(new Set(CODES.map((code) => t(code))).size).toBe(CODES.length);
    expect(orderQuoteRefusalCopy('SHIPPING_UNAVAILABLE_TO_COUNTRY', t)).toMatch(/does not ship to that country/);
  });
});
