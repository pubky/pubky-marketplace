import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { COMMERCE_TAXONOMY_TREE, COMMERCE_VOCABULARIES, type CommerceTaxonomyNode } from '@/config/taxonomy/taxonomy';
import turkish from '../../messages/tr.json';
import { useMarketplaceTaxonomy } from './useMarketplaceTaxonomy';

vi.unmock('next-intl');

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="tr" messages={turkish} timeZone="UTC">
      {children}
    </NextIntlClientProvider>
  );
}

describe('marketplace taxonomy display', () => {
  it('localizes recognized categories and controlled values and preserves seller-entered text', () => {
    const { result } = renderHook(useMarketplaceTaxonomy, { wrapper });
    expect(result.current.category('fashion')).toBe('Moda');
    expect(result.current.attribute('color')).toBe('Renk');
    expect(result.current.value('color', 'brown')).toBe('Kahverengi');
    expect(result.current.value('size', 'One size')).toBe('Standart beden');
    expect(result.current.value('brand', 'brown')).toBe('brown');
    expect(result.current.value('color', 'My.custom swatch')).toBe('My.custom swatch');
    expect(result.current.category('unknown-category')).toBe('Unknown category');
  });

  it('has display names for every category and controlled vocabulary entry', () => {
    const { result } = renderHook(useMarketplaceTaxonomy, { wrapper });
    function check(nodes: CommerceTaxonomyNode[]) {
      for (const node of nodes) {
        expect(result.current.category(node.id)).not.toContain('MarketplaceCategoryNames.');
        if (node.children) check(node.children);
      }
    }
    check(COMMERCE_TAXONOMY_TREE);
    for (const [key, entries] of Object.entries({
      color: COMMERCE_VOCABULARIES.colors,
      source: COMMERCE_VOCABULARIES.sources,
      age: COMMERCE_VOCABULARIES.ages,
      style: COMMERCE_VOCABULARIES.styles,
    })) {
      for (const { value } of entries) expect(turkish.MarketplaceTaxonomyAttributes).toHaveProperty(`${key}_${value}`);
    }
  });
});
