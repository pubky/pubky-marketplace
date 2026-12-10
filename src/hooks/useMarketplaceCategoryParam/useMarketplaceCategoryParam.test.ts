import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  readMarketplaceCategoryParam,
  useMarketplaceCategoryParam,
  withMarketplaceCategoryParam,
} from './useMarketplaceCategoryParam';

const currentPath = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

describe('readMarketplaceCategoryParam', () => {
  it('returns a known taxonomy id', () => {
    expect(readMarketplaceCategoryParam('?category=electronics')).toBe('electronics');
  });

  it('falls back to all categories for an unknown or empty id', () => {
    expect(readMarketplaceCategoryParam('?category=not-a-category')).toBeNull();
    expect(readMarketplaceCategoryParam('?category=')).toBeNull();
  });

  it('reports a URL without the parameter', () => {
    expect(readMarketplaceCategoryParam('?q=lamp')).toBeUndefined();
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
    window.history.replaceState(null, '', '/');
  });

  it('opens the catalog filtered to the linked category', () => {
    window.history.replaceState(null, '', '/marketplace?category=electronics');

    renderHook(() => useMarketplaceCategoryParam());

    expect(useCommerceStore.getState().categoryId).toBe('electronics');
    expect(currentPath()).toBe('/marketplace?category=electronics');
  });

  it('shows all categories and drops an unknown id from the URL', () => {
    useCommerceStore.getState().setCategoryId('books-media');
    window.history.replaceState(null, '', '/marketplace?category=not-a-category');

    renderHook(() => useMarketplaceCategoryParam());

    expect(useCommerceStore.getState().categoryId).toBeNull();
    expect(currentPath()).toBe('/marketplace');
  });

  it('keeps a category chosen earlier in the session and writes it to the URL', () => {
    useCommerceStore.getState().setCategoryId('art');
    window.history.replaceState(null, '', '/marketplace');

    renderHook(() => useMarketplaceCategoryParam());

    expect(useCommerceStore.getState().categoryId).toBe('art');
    expect(currentPath()).toBe('/marketplace?category=art');
  });

  it('updates the URL when the user changes the category', () => {
    window.history.replaceState(null, '', '/marketplace?q=lamp&category=home');
    renderHook(() => useMarketplaceCategoryParam());

    act(() => useCommerceStore.getState().setCategoryId('music'));
    expect(currentPath()).toBe('/marketplace?q=lamp&category=music');

    act(() => useCommerceStore.getState().setCategoryId(null));
    expect(currentPath()).toBe('/marketplace?q=lamp');
  });
});
