import { createElement, type ReactNode, useEffect } from 'react';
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

// Next's router patches history.replaceState in a parent effect, which runs after
// the page's effects, and the patch keeps its own state on the entry.
function PatchingRouter({ children }: { children: ReactNode }) {
  useEffect(() => {
    const original = window.history.replaceState;
    window.history.replaceState = function patched(data: unknown, unused: string, url?: string | URL | null) {
      original.call(window.history, data ?? { __NA: true }, unused, url);
    };
    return () => {
      window.history.replaceState = original;
    };
  }, []);
  return createElement('div', null, children);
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

  it('writes the URL after the commit, not during it', async () => {
    window.history.replaceState(null, '', '/marketplace?category=not-a-category');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    renderHook(() => useMarketplaceCategoryParam());
    expect(replaceState).not.toHaveBeenCalled();

    await act(async () => {});
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(currentPath()).toBe('/marketplace');
  });

  it('writes the URL through the history patch a parent router installs', async () => {
    window.history.replaceState(null, '', '/marketplace?category=not-a-category');

    renderHook(() => useMarketplaceCategoryParam(), { wrapper: PatchingRouter });
    await act(async () => {});

    expect(currentPath()).toBe('/marketplace');
    expect(window.history.state).toEqual({ __NA: true });
  });

  it('does not write the URL after the catalog unmounts', async () => {
    window.history.replaceState(null, '', '/marketplace?category=not-a-category');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    const { unmount } = renderHook(() => useMarketplaceCategoryParam());
    unmount();
    await act(async () => {});

    expect(replaceState).not.toHaveBeenCalled();
  });

  it('does not write the URL of a page navigated to before the write ran', async () => {
    useCommerceStore.getState().setCategoryId('art');
    window.history.replaceState(null, '', '/marketplace');

    renderHook(() => useMarketplaceCategoryParam());
    window.history.replaceState(null, '', '/marketplace/orders');
    await act(async () => {});

    expect(currentPath()).toBe('/marketplace/orders');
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

  it('keeps a category the taxonomy does not know and leaves it out of the URL', async () => {
    // A listing from another client links its own category from its specifics.
    useCommerceStore.getState().setCategoryId('foreign-category');
    const { replaceState, rerender } = await renderAt('/marketplace?q=lamp');
    await settle(rerender);

    expect(useCommerceStore.getState().categoryId).toBe('foreign-category');
    expect(currentPath()).toBe('/marketplace?q=lamp');
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('drops a linked category from the URL when the user picks one the taxonomy does not know', async () => {
    const { rerender } = await renderAt('/marketplace?category=art');

    act(() => useCommerceStore.getState().setCategoryId('foreign-category'));
    await settle(rerender);
    expect(currentPath()).toBe('/marketplace');
    expect(useCommerceStore.getState().categoryId).toBe('foreign-category');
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
