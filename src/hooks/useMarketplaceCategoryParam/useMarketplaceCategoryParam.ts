'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { resolveCommerceCategory } from '@/config/taxonomy/taxonomy';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/** The query parameter that carries the catalog's category filter, e.g. `/marketplace?category=electronics`. */
export const MARKETPLACE_CATEGORY_PARAM = 'category';

/**
 * The category a URL asks for: a known taxonomy id, `null` for an unknown or
 * empty one (all categories), or `undefined` when the URL names none.
 */
export function readMarketplaceCategoryParam(search: string): string | null | undefined {
  const value = new URLSearchParams(search).get(MARKETPLACE_CATEGORY_PARAM);
  if (value === null) return undefined;
  return resolveCommerceCategory(value) ? value : null;
}

/** The URL with its category parameter set to `categoryId`, or removed for all categories. */
export function withMarketplaceCategoryParam(href: string, categoryId: string | null): string {
  const url = new URL(href);
  if (categoryId) url.searchParams.set(MARKETPLACE_CATEGORY_PARAM, categoryId);
  else url.searchParams.delete(MARKETPLACE_CATEGORY_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Opens the catalog filtered to the URL's `category` and keeps the URL in step
 * with the selected category, so a link or reload shows the same filter.
 *
 * Without the parameter, a category already chosen in this session (from a
 * listing's specifics or a saved search) is kept and written to the URL.
 */
export function useMarketplaceCategoryParam(): void {
  const categoryId = useCommerceStore((state) => state.categoryId);
  const [applied, setApplied] = useState(false);

  // Before paint, so a linked category never shows the unfiltered list first.
  useLayoutEffect(() => {
    const linked = readMarketplaceCategoryParam(window.location.search);
    if (linked !== undefined && linked !== useCommerceStore.getState().categoryId) {
      useCommerceStore.getState().setCategoryId(linked);
    }
    setApplied(true);
  }, []);

  useEffect(() => {
    if (!applied) return;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = withMarketplaceCategoryParam(window.location.href, categoryId);
    // The pathname already carries the mount path. Inside pubky.app the App
    // mirrors this replace onto its own `/shop` URL.
    if (next !== current) window.history.replaceState(null, '', next);
  }, [applied, categoryId]);
}
