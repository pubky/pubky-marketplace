'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { ConnectorShareChoice } from '@/application/commerce/commerce';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Label } from '@/atoms/Label/Label';
import { Typography } from '@/atoms/Typography/Typography';
import { CONNECTOR_SHARE_CONSENT_COPY } from '@/config/commerce-copy';

type MarketplaceCheckoutStoreShareProps = {
  stores: ReadonlyMap<string, ConnectorShareChoice>;
  chosen: ReadonlySet<string>;
  onChange: (sellerPubky: string, share: boolean) => void;
};

/**
 * Under the delivery address: for each shipped seller with a connected store, an
 * unticked checkbox to also seal the address to that store, so the order arrives
 * there with it. Off by default; without it the order reaches the store with no
 * address and the seller copies it from Pubky.
 */
export function MarketplaceCheckoutStoreShare({ stores, chosen, onChange }: MarketplaceCheckoutStoreShareProps) {
  const locale = useLocale();
  const t = useTranslations('ProductCopy');
  if (stores.size === 0) return null;
  return (
    <div className="grid gap-3" data-testid="checkout-store-share">
      {locale !== 'en-US' && (
        <Typography as="p" role="note" lang={locale} className="text-sm text-muted-foreground">
          {t('storeConsentLanguageNote')}
        </Typography>
      )}
      {[...stores.values()].map((store) => {
        const id = `checkout-store-share-${store.sellerPubky}`;
        return (
          <div key={store.sellerPubky} lang="en-US" className="grid gap-1">
            <Label htmlFor={id} className="items-start gap-3">
              <Checkbox
                id={id}
                aria-describedby={id + '-details'}
                checked={chosen.has(store.sellerPubky)}
                onCheckedChange={(checked) => onChange(store.sellerPubky, checked === true)}
              />
              <span>{CONNECTOR_SHARE_CONSENT_COPY.label(store.shopDomain)}</span>
            </Label>
            <Typography as="p" id={id + '-details'} className="pl-7 text-sm text-muted-foreground">
              {CONNECTOR_SHARE_CONSENT_COPY.helper}
            </Typography>
          </div>
        );
      })}
    </div>
  );
}
