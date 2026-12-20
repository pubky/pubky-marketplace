import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import type { ToastOptions } from '@/molecules/Toaster/toast';
import { useMarketplaceCart } from './useMarketplaceCart';

const state = vi.hoisted(() => ({
  pubky: 'buyer',
  items: [] as unknown[],
  toast: vi.fn<(options: ToastOptions) => void>(),
  routerPush: vi.fn(),
  getCartItems: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  restoreAward: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.routerPush }) }));
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => state.items }));
vi.mock('@/hooks/useRequireAuth/useRequireAuth', () => ({
  useRequireAuth: () => ({ requireAuth: (action: () => unknown) => action() }),
}));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: state.toast }));
vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign((selector: (value: unknown) => unknown) => selector({ currentUserPubky: state.pubky }), {
    getState: () => ({ currentUserPubky: state.pubky }),
  }),
}));
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    commitDeleteCartItem: state.remove,
    getCartItems: state.getCartItems,
    commitUpsertCartItem: state.restore,
    commitUpsertAwardCartItem: state.restoreAward,
  },
}));

const item = {
  id: 'seller:boots:large',
  listingId: 'seller:boots',
  variantId: 'large',
  quantity: 3,
  listing: {
    record: {
      title: 'Boots',
      ownerPubky: 'seller',
      variants: [{ id: 'large', options: { size: 'L' }, enabled: true, quantity: 4 }],
      sale: { format: 'fixed_price', unitPrice: { amountMinor: 1000, currency: 'USD', exponent: 2 } },
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  state.pubky = 'buyer';
  state.items = [item];
  state.getCartItems.mockResolvedValue([]);
  state.remove.mockResolvedValue(undefined);
});

async function removeItem(awardId?: string, showUndo = true) {
  const { result } = renderHook(() => useMarketplaceCart());
  await act(() => result.current.remove(item.listingId, item.variantId, awardId, showUndo));
  const action = state.toast.mock.calls.at(-1)?.[0].action;
  if (showUndo) expect(action).toBeDefined();
  return action?.onClick;
}

describe('cart removal undo', () => {
  it('offers five seconds to restore the removed item with its accessible description', async () => {
    await removeItem();
    expect(state.toast).toHaveBeenCalledExactlyOnceWith({
      title: 'Item removed',
      durationMs: 5_000,
      action: {
        label: 'Undo',
        altText: 'Restore Boots to cart',
        onClick: expect.any(Function),
      },
    });
    expect(state.restore).not.toHaveBeenCalled();
  });

  it('opens the cart only when the added-item action is selected', async () => {
    const { result } = renderHook(() => useMarketplaceCart());
    await act(() => result.current.add(item.listingId, item.variantId, 2));
    expect(state.restore).toHaveBeenCalledExactlyOnceWith(item.listingId, item.variantId, 2);
    expect(state.toast).toHaveBeenCalledExactlyOnceWith({
      title: 'Added to cart',
      action: { label: 'View cart', altText: 'View cart', onClick: expect.any(Function) },
    });
    expect(state.routerPush).not.toHaveBeenCalled();
    await act(() => state.toast.mock.calls[0]?.[0].action?.onClick());
    expect(state.routerPush).toHaveBeenCalledExactlyOnceWith('/marketplace/cart');
  });

  it('restores the original quantity only once', async () => {
    const undo = await removeItem();
    await act(() => undo?.());
    await act(() => undo?.());
    expect(state.restore).toHaveBeenCalledExactlyOnceWith(
      item.listingId,
      item.variantId,
      3,
      variantIdentityKey(item.listing.record.variants[0]),
    );
  });

  it('does not offer undo when a legacy id could be reused after removal', async () => {
    const small = { id: 'small', options: { size: 'S' }, enabled: true, quantity: 4 };
    state.items = [
      { ...item, pricingSource: 'listing', listing: { record: { ...item.listing.record, variants: [small] } } },
    ];
    const { result } = renderHook(() => useMarketplaceCart());
    await act(() => result.current.remove(item.listingId, item.variantId));
    expect(state.remove).toHaveBeenCalledWith(item.listingId, item.variantId, undefined);
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('preserves accepted offer metadata even without a matching listing variant', async () => {
    state.items = [
      {
        ...item,
        pricingSource: 'offer',
        awardId: 'award',
        awardOfferRevision: 7,
        listing: { record: { ...item.listing.record, variants: [] } },
      },
    ];
    const undo = await removeItem('award');
    await act(() => undo?.());
    expect(state.restoreAward).toHaveBeenCalledExactlyOnceWith(item.listingId, item.variantId, 3, 'award', 7);
    expect(state.restore).not.toHaveBeenCalled();
  });

  it('does not overwrite an item already added again', async () => {
    const undo = await removeItem();
    state.getCartItems.mockResolvedValue([{ id: item.id }]);
    await act(() => undo?.());
    expect(state.restore).not.toHaveBeenCalled();
  });

  it('does not restore into a different account', async () => {
    const undo = await removeItem();
    state.pubky = 'other-buyer';
    await act(() => undo?.());
    expect(state.restore).not.toHaveBeenCalled();
  });

  it('keeps automatic checkout cleanup silent', async () => {
    await removeItem(undefined, false);
    expect(state.remove).toHaveBeenCalled();
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('shows an error without offering undo when deletion fails', async () => {
    state.remove.mockRejectedValueOnce('unavailable');
    const { result } = renderHook(() => useMarketplaceCart());
    await act(() => result.current.remove(item.listingId, item.variantId));
    expect(state.toast).toHaveBeenCalledWith({ variant: 'error', description: 'Could not remove this item.' });
    expect(state.restore).not.toHaveBeenCalled();
  });

  it('suppresses undo when removing a line flagged for variant reselection', async () => {
    state.items = [
      {
        ...item,
        variantId: 'variant_1',
        variantIdentity: variantIdentityKey({ id: 'variant_1', sku: 'TEE-S', options: { size: 'S' } }),
        listing: {
          record: {
            ...item.listing.record,
            variants: [{ id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, enabled: true }],
          },
        },
      },
    ];
    const { result } = renderHook(() => useMarketplaceCart());
    await act(() => result.current.remove(item.listingId, 'variant_1'));
    expect(state.remove).toHaveBeenCalledWith(item.listingId, 'variant_1', undefined);
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('passes expectedVariantIdentity on undo for both new and legacy rows and surfaces restore refusal on mismatch', async () => {
    const smallVariant = { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, enabled: true };
    const smallIdentity = variantIdentityKey(smallVariant);

    // Legacy row (variantIdentity omitted): derives S's identity from the removed item's listing variants.
    state.items = [
      {
        ...item,
        id: 'seller:boots:variant_1',
        variantId: 'variant_1',
        listing: {
          record: {
            ...item.listing.record,
            variants: [smallVariant],
          },
        },
      },
    ];
    state.restore.mockRejectedValueOnce(new Error('Selected option changed'));

    const { result } = renderHook(() => useMarketplaceCart());
    await act(() => result.current.remove(item.listingId, 'variant_1'));
    const undoLegacy = state.toast.mock.calls.at(-1)?.[0].action?.onClick;
    expect(undoLegacy).toBeDefined();

    state.toast.mockClear();
    await act(() => undoLegacy?.());
    expect(state.restore).toHaveBeenCalledExactlyOnceWith(item.listingId, 'variant_1', 3, smallIdentity);
    expect(state.toast).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Could not restore this item. Please add it again.',
    });

    // New row (variantIdentity present): also forwards its stored identity to commitUpsertCartItem.
    state.restore.mockClear();
    state.toast.mockClear();
    state.items = [
      {
        ...item,
        id: 'seller:boots:variant_1',
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        listing: {
          record: {
            ...item.listing.record,
            variants: [smallVariant],
          },
        },
      },
    ];
    await act(() => result.current.remove(item.listingId, 'variant_1'));
    const undoNew = state.toast.mock.calls.at(-1)?.[0].action?.onClick;
    await act(() => undoNew?.());
    expect(state.restore).toHaveBeenCalledExactlyOnceWith(item.listingId, 'variant_1', 3, smallIdentity);
  });
});
