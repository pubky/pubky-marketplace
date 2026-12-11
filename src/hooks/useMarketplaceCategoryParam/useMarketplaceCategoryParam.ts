'use client';

import { useEffect, useLayoutEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { resolveCommerceCategory } from '@/config/taxonomy/taxonomy';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/** The query parameter that carries the catalog's category filter, e.g. `/marketplace?category=electronics`. */
const MARKETPLACE_CATEGORY_PARAM = 'category';

/**
 * The category a parameter value asks for: a known taxonomy id, `null` for an
 * unknown or empty one (all categories), or `undefined` when the URL names none.
 */
export function resolveMarketplaceCategoryParam(value: string | null): string | null | undefined {
  if (value === null) return undefined;
  return resolveCommerceCategory(value) ? value : null;
}

/**
 * The URL's path, query and hash with its category parameter set to `categoryId`,
 * or removed for all categories. Other parameters keep their original encoding.
 */
export function withMarketplaceCategoryParam(href: string, categoryId: string | null): string {
  const url = new URL(href);
  const kept = url.search
    .slice(1)
    .split('&')
    .filter((part) => part !== '' && !new URLSearchParams(part).has(MARKETPLACE_CATEGORY_PARAM));
  if (categoryId) kept.push(`${MARKETPLACE_CATEGORY_PARAM}=${encodeURIComponent(categoryId)}`);
  return `${url.pathname}${kept.length > 0 ? `?${kept.join('&')}` : ''}${url.hash}`;
}

/**
 * Keeps the catalog's category filter and the URL's `category` parameter in step.
 *
 * A URL that names a category (a link, a reload, Back/Forward) sets the filter;
 * an unknown id shows all categories. A URL without one keeps the category
 * already chosen in this session (a listing's specifics, a saved search) and
 * gets it written in when the taxonomy knows it. Changing the filter replaces
 * the URL, so it can be shared.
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
    let cancelled = false;
    const pathname = window.location.pathname;
    // After this commit's effects: on hydration the router installs its
    // history.replaceState patch in a parent effect, which runs after this one.
    // An unpatched replace would drop Next's history state for this entry, and
    // Back to it would no longer render the catalog.
    queueMicrotask(() => {
      // Not on a page that has left the catalog in the meantime.
      if (cancelled || window.location.pathname !== pathname) return;
      // The selection as it stands when the write runs, not as it was rendered.
      const { categoryId: selected } = useCommerceStore.getState();
      // A category the taxonomy does not know (a listing from another client) stays
      // out of the URL: read back, it would reset the filter to all categories.
      const linkable = selected && resolveCommerceCategory(selected) ? selected : null;
      if (new URLSearchParams(window.location.search).get(MARKETPLACE_CATEGORY_PARAM) === linkable) return;
      // The pathname already carries the mount path. Inside pubky.app the App
      // mirrors this replace onto its own `/shop` URL.
      window.history.replaceState(null, '', withMarketplaceCategoryParam(window.location.href, linkable));
    });
    return () => {
      cancelled = true;
    };
  }, [param, categoryId]);
}
