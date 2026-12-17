import { describe, expect, it } from 'vitest';
import { formatMoney } from '@/pipes/money/money.format';
import { parseMajorAmountToMinor } from '@/pipes/money/money.parse';
import { catalogLocales } from '@/test-utils/catalog-locales';
import { decimalMark, displayDecimal, readDecimal } from './decimal-input';

describe('localized price entry', () => {
  it.each(catalogLocales)('preserves minor units and currency in %s', (locale) => {
    const separator = decimalMark(locale);
    const entered = displayDecimal('1024.03', separator);
    expect(parseMajorAmountToMinor(readDecimal(entered, separator), 2)).toBe(102403);
    expect(parseMajorAmountToMinor(readDecimal('1' + separator + '999', separator), 2)).toBeNull();
    const money = { currency: 'EUR', exponent: 2, amountMinor: 102403 };
    expect(formatMoney(money, locale)).toBe(
      new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(1024.03),
    );
    expect(formatMoney({ currency: 'BTC', exponent: 8, amountMinor: 102403 }, locale)).toBe(
      '₿' + (102403).toLocaleString(locale),
    );
  });
});

describe('grouped and incomplete inputs', () => {
  it.each([
    ['pt-BR', '12.5', '12,5'],
    ['en-US', '12,5', '12.5'],
  ])('requires the selected separator and preserves typed punctuation in %s', (locale, other, local) => {
    const separator = decimalMark(locale);
    const invalid = readDecimal(other, separator);
    expect(displayDecimal(invalid, separator)).toBe(other);
    expect(parseMajorAmountToMinor(invalid, 2)).toBeNull();
    expect(parseMajorAmountToMinor(readDecimal(local, separator), 2)).toBe(1250);
  });

  it.each(['1.500', '1.234,56', '1.234.567,89', '4.,25', '1,,2'])(
    'keeps the editable value %s untouched and prevents ambiguous amounts in comma locales',
    (typed) => {
      const value = readDecimal(typed, ',');
      expect(displayDecimal(value, ',')).toBe(typed);
      expect(parseMajorAmountToMinor(value, 8)).toBeNull();
    },
  );
});
