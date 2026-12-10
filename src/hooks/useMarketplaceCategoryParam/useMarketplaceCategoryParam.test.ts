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

// The URL write waits for a microtask, after the commit's effects.
async function settle(rerender: () => void) {
  await act(async () => {});
  // The hook's own replace re-renders through Next; repeat that here.
  rerender();
  await act(async () => {});
}

async function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  const replaceState = vi.spyOn(window.history, 'replaceState');
  const hook = renderHook(() => useMarketplaceCategoryParam());
  await settle(hook.rerender);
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

  it('keeps the encoding of the other parameters', () => {
    expect(withMarketplaceCategoryParam('https://shop.test/marketplace?utm=x%20y&flag&category=nope', null)).toBe(
      '/marketplace?utm=x%20y&flag',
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

  it('opens the catalog filtered to the linked category without touching the URL', async () => {
    const { replaceState } = await renderAt('/marketplace?category=electronics&utm_source=bitkit%20shop');

    expect(useCommerceStore.getState().categoryId).toBe('electronics');
    expect(replaceState).not.toHaveBeenCalled();
    expect(currentPath()).toBe('/marketplace?category=electronics&utm_source=bitkit%20shop');
  });

  it('writes the URL after the commit, once the router has patched history', async () => {
    window.history.replaceState(null, '', '/marketplace?category=not-a-category');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    renderHook(() => useMarketplaceCategoryParam());
    expect(replaceState).not.toHaveBeenCalled();

    await act(async () => {});
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(currentPath()).toBe('/marketplace');
  });

  it('keeps the mount path when it writes the URL', async () => {
    useCommerceStore.getState().setCategoryId('art');
    await renderAt('/shop-embed/marketplace');

    expect(currentPath()).toBe('/shop-embed/marketplace?category=art');
  });

  it('shows all categories and drops an unknown id from the URL', async () => {
    useCommerceStore.getState().setCategoryId('books-media');
    await renderAt('/marketplace?category=not-a-category');

    expect(useCommerceStore.getState().categoryId).toBeNull();
    expect(currentPath()).toBe('/marketplace');
  });

  it('leaves a URL without a category alone when none is selected', async () => {
    const { replaceState } = await renderAt('/marketplace?q=a%20b&flag');

    expect(replaceState).not.toHaveBeenCalled();
  });

  it('keeps a category chosen earlier in the session and writes it to the URL', async () => {
    useCommerceStore.getState().setCategoryId('art');
    await renderAt('/marketplace');

    expect(useCommerceStore.getState().categoryId).toBe('art');
    expect(currentPath()).toBe('/marketplace?category=art');
  });

  it('updates the URL when the user changes the category', async () => {
    const { rerender } = await renderAt('/marketplace?q=lamp&category=home');

    act(() => useCommerceStore.getState().setCategoryId('music-vinyl'));
    await settle(rerender);
    expect(currentPath()).toBe('/marketplace?q=lamp&category=music-vinyl');
    expect(useCommerceStore.getState().categoryId).toBe('music-vinyl');

    act(() => useCommerceStore.getState().setCategoryId(null));
    await settle(rerender);
    expect(currentPath()).toBe('/marketplace?q=lamp');
    expect(useCommerceStore.getState().categoryId).toBeNull();
  });

  it('follows a URL change while the catalog stays mounted', async () => {
    const { rerender } = await renderAt('/marketplace?category=music');

    // Back/Forward or a link to another category: Next keeps the page mounted.
    window.history.replaceState(null, '', '/marketplace?category=art');
    await settle(rerender);
    expect(useCommerceStore.getState().categoryId).toBe('art');

    // A link to the bare catalog keeps the selected category and puts it back in the URL.
    window.history.replaceState(null, '', '/marketplace');
    await settle(rerender);
    expect(useCommerceStore.getState().categoryId).toBe('art');
    expect(currentPath()).toBe('/marketplace?category=art');
  });
});
