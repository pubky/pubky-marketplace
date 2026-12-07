import { CURRENCY_FORMAT_LOCALE, resolveListingCurrency } from '@/config/currencies';
import type { Money } from './money.types';

const currencyFormats = new Map<string, Intl.NumberFormat>();

function currencyFormat(currency: string, exponent: number, locale: string): Intl.NumberFormat {
  const key = `${locale}:${currency}:${exponent}`;
  let format = currencyFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    });
    currencyFormats.set(key, format);
  }
  return format;
}

/** BIP-177 display: the bitcoin symbol followed by grouped integer base units, e.g. `₿15,000`. */
export function formatBitcoinBaseUnits(baseUnits: number, locale: string = CURRENCY_FORMAT_LOCALE): string {
  return `₿${Math.round(baseUnits).toLocaleString(locale)}`;
}

/**
 * A price as the buyer reads it, in its own currency and never rounded to
 * another: bitcoin as `₿15,000` (its minor unit, stated exactly), fiat through
 * `Intl` with exactly the currency's exponent (`$125.00`, `€12.50`, `¥1,500`,
 * `CA$9.99`). An asset outside the registry falls back to `1,234.50 CODE`.
 */
export function formatMoney(money: Money, locale: string = CURRENCY_FORMAT_LOCALE): string {
  if (resolveListingCurrency(money)?.kind === 'bitcoin') {
    return formatBitcoinBaseUnits(money.amountMinor, locale);
  }
  const value = money.amountMinor / 10 ** money.exponent;
  if (/^[A-Z]{3}$/.test(money.currency)) {
    try {
      return currencyFormat(money.currency, money.exponent, locale).format(value);
    } catch {
      // An unknown ISO code falls through to the deterministic asset-code form.
    }
  }
  return `${value.toLocaleString(locale, {
    minimumFractionDigits: money.exponent,
    maximumFractionDigits: money.exponent,
  })} ${money.currency}`;
}
