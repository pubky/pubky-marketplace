'use client';

import { useTranslations } from 'next-intl';

const DAYS_PER_WEEK = 7;
const WEEKS_PER_MONTH = 4;
const DAYS_PER_YEAR = 365;
const MAX_REMAINDER_MONTHS = 11;

/**
 * Hook to format relative time.
 *
 * Uses compact labels for every duration (e.g., "2h", "3w", "6M", "1Y 1M").
 *
 * @returns Object with formatRelativeTime function. Pass `nowMs` (for example from
 * `useNowMs`) when the label must keep up with the clock after the first render.
 *
 * @example
 * const { formatRelativeTime } = useRelativeTime();
 * const timeAgo = formatRelativeTime(new Date(post.indexed_at));
 * // Returns: "4s", "5m", "2h", "3d", "5w", "6M", "1Y 1M", "2Y", etc.
 */
export function useRelativeTime() {
  const t = useTranslations('RelativeTime');
  function formatRelativeTime(date: Date, nowMs: number = Date.now()): string {
    const diffSeconds = Math.max(0, Math.floor((nowMs - date.getTime()) / 1000));
    const diffMins = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    const diffWeeks = Math.floor(diffDays / DAYS_PER_WEEK);
    const diffMonths = Math.floor(diffWeeks / WEEKS_PER_MONTH);

    if (diffSeconds < 60) return t('second', { count: diffSeconds });
    if (diffMins < 60) return t('minute', { count: diffMins });
    if (diffHours < 24) return t('hour', { count: diffHours });
    if (diffDays < 7) return t('day', { count: diffDays });
    if (diffWeeks < 8) return t('week', { count: diffWeeks });
    // Keep years at 365 days while using the same four-week month approximation
    // on both sides of the year boundary.
    if (diffDays < DAYS_PER_YEAR) {
      return t('month', { count: Math.min(diffMonths, MAX_REMAINDER_MONTHS) });
    }

    const diffYears = Math.floor(diffDays / DAYS_PER_YEAR);
    const remainderWeeks = Math.floor((diffDays % DAYS_PER_YEAR) / DAYS_PER_WEEK);
    const remainderMonths = Math.min(Math.floor(remainderWeeks / WEEKS_PER_MONTH), MAX_REMAINDER_MONTHS);
    if (remainderMonths === 0) return t('year', { count: diffYears });
    return [t('year', { count: diffYears }), t('month', { count: remainderMonths })].join(' ');
  }

  return { formatRelativeTime };
}
