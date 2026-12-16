import { useTranslations } from 'next-intl';
import { commerceAttributeLabel, commerceCategoryLabel, resolveCommerceCategory } from '@/config/taxonomy/taxonomy';

export function useMarketplaceTaxonomy() {
  const categories = useTranslations('MarketplaceCategoryNames');
  const attributes = useTranslations('MarketplaceTaxonomyAttributes');

  function category(id: string) {
    const node = resolveCommerceCategory(id)?.node;
    if (!node) return commerceCategoryLabel(id);
    const key = node.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return categories(key);
  }

  function attribute(key: string) {
    if (!/^[a-z]+$/.test(key) || !attributes.has(key)) return commerceAttributeLabel(key);
    return attributes(key);
  }

  function value(key: string, raw: string) {
    if (key === 'size' && raw === 'One size') return attributes('sizeOne');
    if (key === 'size' && raw === 'Other') return attributes('sizeOther');
    if (!['color', 'source', 'age', 'style'].includes(key) || !/^[a-z0-9_]+$/.test(raw)) return raw;
    const message = `${key}_${raw}`;
    return attributes.has(message) ? attributes(message) : raw;
  }

  return { category, attribute, value };
}
