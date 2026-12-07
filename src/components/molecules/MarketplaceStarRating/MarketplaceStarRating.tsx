import { Star } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Typography } from '@/atoms/Typography/Typography';
import { cn } from '@/libs/utils/utils';

export interface MarketplaceStarRatingProps {
  /** Star average on the 1–5 scale (callers never pass a fabricated 0). */
  rating: number;
  /**
   * Counted basis (counting rules v2): the rating is a per-buyer mean over N
   * buyers and M orders. Rendered as "N buyers · M orders".
   */
  basis?: { buyers: number; orders: number };
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * The shared star row for cards, rating headers, and review items: five
 * stars with fractional fill, the numeric average, and the optional
 * counted basis. Purely presentational — the truthfulness rules
 * (absence over zeros, "New seller" instead of 0.0) live with the callers,
 * which must simply not render this component without real data.
 */
export function MarketplaceStarRating({ rating, basis, size = 'sm', className }: MarketplaceStarRatingProps) {
  const ui = useTranslations('MarketplaceStarRating');
  const starSize = size === 'sm' ? 'size-3.5' : 'size-4.5';
  const textSize = size === 'sm' ? 'text-[11px]' : 'text-sm';
  const clamped = Math.min(5, Math.max(0, rating));
  const displayRating = Number(clamped.toFixed(1));
  const basisText = basis ? ui('basis', { ...basis, separator: ' · ' }) : null;

  return (
    <div
      className={cn('flex items-center gap-1.5', className)}
      role="img"
      aria-label={
        basis
          ? ui('ratingWithBasis', { rating: displayRating, basis: ui('basis', { ...basis, separator: ', ' }) })
          : ui('rating', { rating: displayRating })
      }
    >
      <div className="relative inline-flex" aria-hidden="true">
        <div className="flex gap-0.5">
          {[0, 1, 2, 3, 4].map((index) => (
            <Star key={index} className={cn(starSize, 'text-muted-foreground/40')} />
          ))}
        </div>
        <div className="absolute inset-0 overflow-hidden" style={{ width: `${(clamped / 5) * 100}%` }}>
          <div className="flex gap-0.5">
            {[0, 1, 2, 3, 4].map((index) => (
              <Star key={index} className={cn(starSize, 'shrink-0 fill-chart-6 text-chart-6')} />
            ))}
          </div>
        </div>
      </div>
      <Typography as="span" className={cn(textSize, 'font-semibold text-foreground')}>
        {ui('ratingNumber', { rating: displayRating })}
      </Typography>
      {basisText !== null && (
        <Typography as="span" className={cn(textSize, 'ml-1 text-muted-foreground')}>
          {basisText}
        </Typography>
      )}
    </div>
  );
}
