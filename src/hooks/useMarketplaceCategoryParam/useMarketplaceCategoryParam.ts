'use client';

import { useEffect, useLayoutEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { resolveCommerceCategory } from '@/config/taxonomy/taxonomy';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/** The query parameter that carries the catalog's category filter, e.g. `/marketplace?category=electronics`. */
export const MARKETPLACE_CATEGORY_PARAM = 'category';

/**
 * The category a parameter value asks for: a known taxonomy id, `null` for an
 * unknown or empty one (all categories), or `undefined` when the URL names none.
 */
export function resolveMarketplaceCategoryParam(value: string | null): string | null | undefined {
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
 * Keeps the catalog's category filter and the URL's `category` parameter in step.
 *
 * A URL that names a category (a link, a reload, Back/Forward) sets the filter;
 * an unknown id shows all categories. A URL without one keeps the category
 * already chosen in this session (a listing's specifics, a saved search) and
 * gets it written in. Changing the filter replaces the URL, so it can be shared.
 */
export function useMarketplaceCategoryParam(): void {
  const param = useSearchParams().get(MARKETPLACE_CATEGORY_PARAM);
  const categoryId = useCommerceStore((state) => state.categoryId);

  // On a client-side visit this runs before paint. A cold load first paints the
  // server-rendered, unfiltered catalog and applies the category on hydration.
  useLayoutEffect(() => {
    const linked = resolveMarketplaceCategoryParam(param);
    if (linked !== undefined && linked !== useCommerceStore.getState().categoryId) {
      useCommerceStore.getState().setCategoryId(linked);
    }
  }, [param]);

  useEffect(() => {
    // The store, not the render's value: the layout effect above may have just
    // applied the URL's category in this same commit.
    const selected = useCommerceStore.getState().categoryId;
    if ((param ?? null) === selected) return;
    // The pathname already carries the mount path. Inside pubky.app the App
    // mirrors this replace onto its own `/shop` URL.
    window.history.replaceState(null, '', withMarketplaceCategoryParam(window.location.href, selected));
  }, [param, categoryId]);
}
