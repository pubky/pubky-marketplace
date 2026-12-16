import { formatCommerceMoney } from '@/libs/commerce/format';
import type { ChangeConflict, FieldChange } from './connector-change-apply';

const PREVIEW_CHARS = 80;

function preview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= PREVIEW_CHARS ? flat : `${flat.slice(0, PREVIEW_CHARS - 1).trimEnd()}…`;
}

type TranslateChange = (key: string, values?: Record<string, string | number>) => string;

/** Format a store change for the review screen, preserving the seller's own text and variant names. */
export function formatStoreChanges(t: TranslateChange, locale: string) {
  const options = (values: Readonly<Record<string, string>>) =>
    Object.entries(values)
      .map(([name, value]) => `${name} ${value}`)
      .join(', ') || t('noOptions');
  const field = (key: 'priceLabel' | 'optionsLabel' | 'skuLabel', variant: string) =>
    t(key, { variant: variant ? ` (${variant})` : '' });

  function describeFieldChange(change: FieldChange, variantName: (id: string) => string): string {
    switch (change.kind) {
      case 'text':
        return t(change.field === 'title' ? 'titleChange' : 'descriptionChange', {
          from: preview(change.from),
          to: preview(change.to),
        });
      case 'photos': {
        const changes = [
          change.added > 0 && t('added', { count: change.added }),
          change.removed > 0 && t('removed', { count: change.removed }),
          change.notAdded > 0 && t('notAdded', { count: change.notAdded }),
        ]
          .filter(Boolean)
          .join(', ');
        return t('photos', { changes });
      }
      case 'price':
        return t('fieldChange', {
          field: field('priceLabel', variantName(change.variantId)),
          from: formatCommerceMoney(change.from, locale),
          to: formatCommerceMoney(change.to, locale),
        });
      case 'status':
        return t(change.to === 'paused' ? 'pauseChange' : 'activateChange');
      case 'variant_off': {
        const variant = variantName(change.variantId);
        return variant ? t('turnOffVariant', { variant }) : t('turnOffUnnamed');
      }
      case 'variant_options':
        return t('fieldChange', {
          field: field('optionsLabel', variantName(change.variantId)),
          from: options(change.from),
          to: options(change.to),
        });
      case 'variant_sku':
        return t('fieldChange', {
          field: field('skuLabel', variantName(change.variantId)),
          from: change.from || t('none'),
          to: change.to || t('none'),
        });
    }
  }

  function describeConflict(conflict: ChangeConflict, variantName: (id: string) => string) {
    switch (conflict.kind) {
      case 'text':
        return { label: t(conflict.field), yours: preview(conflict.yours), store: preview(conflict.store) };
      case 'price':
        return {
          label: field('priceLabel', variantName(conflict.variantId)),
          yours: formatCommerceMoney(conflict.yours, locale),
          store: formatCommerceMoney(conflict.store, locale),
        };
      case 'variant_options':
        return {
          label: field('optionsLabel', variantName(conflict.variantId)),
          yours: options(conflict.yours),
          store: options(conflict.store),
        };
      case 'variant_sku':
        return {
          label: field('skuLabel', variantName(conflict.variantId)),
          yours: conflict.yours || t('none'),
          store: conflict.store || t('none'),
        };
    }
  }

  return { describeFieldChange, describeConflict };
}

/** The new store variants, as "Large, Medium". */
export function newVariantsCopy(
  variants: readonly { readonly providerVariantId: string; readonly title: string | null }[],
): string {
  return variants.map(({ title, providerVariantId }) => title?.trim() || providerVariantId).join(', ');
}
