/** Form state and payment payloads use a period; only the editable text uses the selected decimal mark. */
export function decimalMark(locale: string): string {
  return new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.';
}

/** Swap the two marks in both directions. An unexpected period stays invalid in
 * form state, but round-trips exactly as typed, including the caret position. */
function swapDecimalMarks(value: string, separator: string): string {
  if (separator === '.') return value;
  return Array.from(value, (mark) => (mark === separator ? '.' : mark === '.' ? separator : mark)).join('');
}

export function displayDecimal(value: string | number, separator: string): string {
  return swapDecimalMarks(String(value), separator);
}

export function readDecimal(value: string, separator: string): string {
  return swapDecimalMarks(value, separator);
}
