'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import type { ShippingGroupView } from '@/hooks/useMarketplaceShippingGroups/useMarketplaceShippingGroups';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { formatShippingEstimate } from '@/libs/commerce/shipping-quote-copy';

type Props = {
  groups: readonly ShippingGroupView[];
  onChange: (groupKey: string, rateId: string) => void;
  /** True while a checkout is being sent: the picks stay as the buyer saw them. */
  disabled?: boolean;
};

/** One rate choice per shipping group whose price depends on the delivery country. */
export function MarketplaceCheckoutShippingRates({ groups, onChange, disabled = false }: Props) {
  const displayLocale = useLocale();
  const ui = useTranslations('ShippingQuote');
  if (groups.length === 0) return null;
  return (
    <div className="grid gap-4" data-testid="checkout-shipping-rates">
      {groups.map((group) => {
        const { state } = group;
        const selectId = `checkout-shipping-rate-${group.key}`;
        return (
          <div key={group.key} className="grid gap-1.5">
            <label htmlFor={selectId} className="text-sm font-medium">
              {ui('group', { group: group.label })}
            </label>
            {state.status === 'ready' ? (
              <Select
                value={state.selectedRateId}
                disabled={disabled}
                onValueChange={(rateId) => onChange(group.key, rateId)}
              >
                <SelectTrigger theme="secondary" id={selectId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {state.quotes.map((quote) => (
                    <SelectItem key={quote.rateId} value={quote.rateId}>
                      {quote.label} ·{' '}
                      {formatCommerceMoney({ amountMinor: quote.amountMinor, ...group.asset }, displayLocale)} ·{' '}
                      {formatShippingEstimate(quote, ui)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Typography as="p" id={selectId} className="text-sm text-muted-foreground" role="status">
                {/* Keyed so a new message replaces the span: a page translator detaches the text nodes React
                    owns, and swapping only the text would leave the old translated message on screen. */}
                <span key={state.status === 'refused' ? state.code : state.status}>
                  {ui(state.status === 'refused' ? state.code : state.status)}
                </span>
              </Typography>
            )}
          </div>
        );
      })}
    </div>
  );
}
