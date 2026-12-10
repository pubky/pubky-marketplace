import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  resolveMarketplaceCategoryParam,
  useMarketplaceCategoryParam,
  withMarketplaceCategoryParam,
} from './useMarketplaceCategoryParam';

// Next's useSearchParams follows the URL, history.replaceState included.
// Here it reads the URL on each render; `rerender` stands in for Next's update.
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const currentPath = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  const replaceState = vi.spyOn(window.history, 'replaceState');
  const hook = renderHook(() => useMarketplaceCategoryParam());
  // The hook's own replace re-renders through Next; repeat that here.
  hook.rerender();
  return { ...hook, replaceState };
}

describe('resolveMarketplaceCategoryParam', () => {
  it('returns a known top-level or child taxonomy id', () => {
    expect(resolveMarketplaceCategoryParam('electronics')).toBe('electronics');
    expect(resolveMarketplaceCategoryParam('music-vinyl')).toBe('music-vinyl');
  });

  it('falls back to all categories for an unknown or empty id', () => {
    expect(resolveMarketplaceCategoryParam('not-a-category')).toBeNull();
    expect(resolveMarketplaceCategoryParam('')).toBeNull();
  });

  it('reports a URL without the parameter', () => {
    expect(resolveMarketplaceCategoryParam(null)).toBeUndefined();
  });
});

describe('withMarketplaceCategoryParam', () => {
  it('sets and removes the parameter and keeps the rest of the URL', () => {
    expect(withMarketplaceCategoryParam('https://shop.test/marketplace?q=lamp#top', 'home')).toBe(
      '/marketplace?q=lamp&category=home#top',
    );
    expect(withMarketplaceCategoryParam('https://shop.test/marketplace?category=home&q=lamp', null)).toBe(
      '/marketplace?q=lamp',
    );
  });
});

describe('useMarketplaceCategoryParam', () => {
  beforeEach(() => {
    useCommerceStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('opens the catalog filtered to the linked category without touching the URL', () => {
    const { replaceState } = renderAt('/marketplace?category=electronics&utm_source=bitkit%20shop');

    expect(useCommerceStore.getState().categoryId).toBe('electronics');
    expect(replaceState).not.toHaveBeenCalled();
    expect(currentPath()).toBe('/marketplace?category=electronics&utm_source=bitkit%20shop');
  });

  it('keeps the mount path when it writes the URL', () => {
    useCommerceStore.getState().setCategoryId('art');
    renderAt('/shop-embed/marketplace');

    expect(currentPath()).toBe('/shop-embed/marketplace?category=art');
  });

  it('shows all categories and drops an unknown id from the URL', () => {
    useCommerceStore.getState().setCategoryId('books-media');
    renderAt('/marketplace?category=not-a-category');

    expect(useCommerceStore.getState().categoryId).toBeNull();
    expect(currentPath()).toBe('/marketplace');
  });

  it('leaves a URL without a category alone when none is selected', () => {
    const { replaceState } = renderAt('/marketplace?q=a%20b&flag');

    expect(replaceState).not.toHaveBeenCalled();
  });

  it('keeps a category chosen earlier in the session and writes it to the URL', () => {
    useCommerceStore.getState().setCategoryId('art');
    renderAt('/marketplace');

    expect(useCommerceStore.getState().categoryId).toBe('art');
    expect(currentPath()).toBe('/marketplace?category=art');
  });

  it('updates the URL when the user changes the category', () => {
    const { rerender } = renderAt('/marketplace?q=lamp&category=home');

    act(() => useCommerceStore.getState().setCategoryId('music-vinyl'));
    rerender();
    expect(currentPath()).toBe('/marketplace?q=lamp&category=music-vinyl');
    expect(useCommerceStore.getState().categoryId).toBe('music-vinyl');

    act(() => useCommerceStore.getState().setCategoryId(null));
    rerender();
    expect(currentPath()).toBe('/marketplace?q=lamp');
    expect(useCommerceStore.getState().categoryId).toBeNull();
  });

  it('follows a URL change while the catalog stays mounted', () => {
    const { rerender } = renderAt('/marketplace?category=music');

    // Back/Forward or a link to another category: Next keeps the page mounted.
    act(() => {
      window.history.replaceState(null, '', '/marketplace?category=art');
      rerender();
    });
    expect(useCommerceStore.getState().categoryId).toBe('art');

    // A link to the bare catalog keeps the selected category and puts it back in the URL.
    act(() => {
      window.history.replaceState(null, '', '/marketplace');
      rerender();
    });
    expect(useCommerceStore.getState().categoryId).toBe('art');
    expect(currentPath()).toBe('/marketplace?category=art');
  });
});
