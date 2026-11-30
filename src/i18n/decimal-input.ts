/** Form state and payment payloads use a period; only the editable text uses the selected decimal mark. */
export function decimalMark(locale: string): string {
  return new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.';
}

export function displayDecimal(value: string | number, separator: string): string {
  return String(value).replace('.', separator);
}

export function readDecimal(value: string, separator: string): string {
  // Never strip a grouping mark or round excess fraction digits.
  return value.replace(separator, '.');
}
