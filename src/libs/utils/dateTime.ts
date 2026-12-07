/** Local date and time; bids and exact-time tooltips can retain seconds. */
export function formatDateTime(
  date: Date,
  { includeSeconds = false, locale }: { includeSeconds?: boolean; locale: string | undefined },
): string {
  return date.toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: includeSeconds ? 'medium' : 'short',
  });
}
