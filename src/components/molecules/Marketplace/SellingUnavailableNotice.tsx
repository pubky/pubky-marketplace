'use client';

import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import type { CommerceAvailability } from '@/libs/commerce/commerce-availability';
import { SELLING_MOVED_ON_SHOP_SETTINGS, SELLING_PAUSED_NOTE } from '@/libs/commerce/region-modes';
import { cn } from '@/libs/utils/utils';
import { InfoHint } from '@/molecules/InfoHint/InfoHint';

/** The shop country field on the storefront settings, which stays open in a blocked region. */
export const SHOP_COUNTRY_FIELD_ROUTE = `${MARKETPLACE_ROUTES.MY_SHOP}#countryCode`;

/**
 * The way out under the selling line. A seller whose shop country is the reason is told to update it,
 * with a link to the field (or, on the storefront settings, where the field is, that it is below). A seller
 * whose own region is the reason can still edit their shop there. Nothing for an unknown region.
 */
export function SellingUnavailableHint({
  selling,
  onShopSettings = false,
  countryLocked = false,
  className,
}: {
  selling: CommerceAvailability;
  onShopSettings?: boolean;
  /** The country field below can't be changed from here, so the hint must not point at it. */
  countryLocked?: boolean;
  className?: string;
}) {
  const productText = useTranslations('ProductCopy');
  let hint: React.ReactNode = null;
  if (selling.source === 'declared') {
    hint = onShopSettings ? (
      countryLocked ? null : (
        SELLING_MOVED_ON_SHOP_SETTINGS
      )
    ) : countryLocked || selling.shopCountryLocked ? null : (
      <>
        {productText('ifThatIsnTWhereYouSellFrom')}
        <Link href={SHOP_COUNTRY_FIELD_ROUTE} overrideDefaults className="font-medium underline underline-offset-2">
          {productText('updateYourShopCountry')}
        </Link>
        .
      </>
    );
  } else if (selling.source === 'ip' && onShopSettings) {
    hint = SELLING_PAUSED_NOTE;
  }
  if (hint === null) return null;
  return (
    <Typography
      as="p"
      className={cn('text-sm text-muted-foreground', className)}
      data-testid="selling-unavailable-hint"
    >
      {hint}
    </Typography>
  );
}

/**
 * Selling is blocked for this seller, shown above a page that stays open read-only (the studio, the
 * storefront settings): the one line with its info icon, and the way out.
 */
export function SellingUnavailableNotice({
  selling,
  testId,
  onShopSettings = false,
  countryLocked = false,
}: {
  selling: CommerceAvailability;
  testId: string;
  onShopSettings?: boolean;
  countryLocked?: boolean;
}) {
  const productText = useTranslations('ProductCopy');
  if (!selling.blocked || !selling.sellingMessage || !selling.info) return null;
  return (
    <div role="status" className="grid gap-1 rounded-md border bg-card/40 px-4 py-3" data-testid={testId}>
      <div className="flex items-center gap-2">
        <Typography as="p" className="text-sm font-medium">
          {selling.sellingMessage}
        </Typography>
        <InfoHint label={productText('aboutThisLimit')}>{selling.info}</InfoHint>
      </div>
      <SellingUnavailableHint selling={selling} onShopSettings={onShopSettings} countryLocked={countryLocked} />
    </div>
  );
}
