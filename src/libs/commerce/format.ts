import { formatMoney } from '@/pipes/money/money.format';
import type { CommerceMoney } from './transaction-contracts';

/** A price in its own currency; see `formatMoney` for the per-currency rules. */
export function formatCommerceMoney(money: CommerceMoney, locale?: string): string {
  return formatMoney(money, locale);
}

const conditionMessages = {
  new: 'new',
  like_new: 'likeNewBadge',
  excellent: 'excellent',
  good: 'good',
  fair: 'fair',
  for_parts: 'forPartsBadge',
} as const;

export function formatCommerceCondition(
  condition: string,
  translate?: (key: (typeof conditionMessages)[keyof typeof conditionMessages]) => string,
): string {
  if (translate && Object.hasOwn(conditionMessages, condition)) {
    return translate(conditionMessages[condition as keyof typeof conditionMessages]);
  }
  return condition
    .split('_')
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}
