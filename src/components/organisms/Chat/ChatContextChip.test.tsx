import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { setStoreSeller, setStoreState } from '@/test-utils/store-mode';
import { ChatContextChip } from './ChatContextChip';

const STORE_SELLER = 's'.repeat(52);
const OTHER_PEER = 'o'.repeat(52);
const commerce = vi.hoisted(() => ({ mode: 'transaction-service' }));
const liveQuery = vi.hoisted(() => ({
  result: { owner: 's'.repeat(52), title: 'Leather boots' } as { owner: string; title: string } | null | undefined,
  lastFn: null as (() => Promise<unknown>) | null,
}));
vi.mock('@/config/commerce', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/commerce')>()),
  getCommerceAdapterMode: () => commerce.mode,
}));
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (fn: () => Promise<unknown>) => {
    liveQuery.lastFn = fn;
    return liveQuery.result;
  },
}));
vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: 'b'.repeat(52) }),
}));

const context = { listingId: 'boots-1', orderId: 'ord_8f2c1a9e7b3d' };

describe('ChatContextChip', () => {
  afterEach(() => {
    commerce.mode = 'transaction-service';
    liveQuery.result = { owner: STORE_SELLER, title: 'Leather boots' };
    liveQuery.lastFn = null;
    setStoreSeller(undefined);
    setStoreState(undefined);
    vi.restoreAllMocks();
  });

  it('links the listing and the order when commerce is on', () => {
    render(<ChatContextChip context={context} peerPubky={STORE_SELLER} />);

    expect(screen.getByRole('link', { name: 'Leather boots' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Order ord_8f2c' })).toBeInTheDocument();
  });

  it('keeps the listing and order as plain labels when commerce is unavailable', () => {
    commerce.mode = 'unavailable';
    render(<ChatContextChip context={context} peerPubky={STORE_SELLER} />);

    expect(screen.getByText('Leather boots')).toBeInTheDocument();
    expect(screen.getByText('Order ord_8f2c')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('restricts listing lookup to the claimed store seller in store mode', async () => {
    setStoreSeller(STORE_SELLER);
    const getOrFetchListing = vi.spyOn(CommerceController, 'getOrFetchListing').mockRejectedValue(new Error('missing'));

    render(<ChatContextChip context={context} peerPubky={OTHER_PEER} />);

    await waitFor(() => expect(liveQuery.lastFn).toBeTypeOf('function'));
    await liveQuery.lastFn!();
    expect(getOrFetchListing).toHaveBeenCalledTimes(1);
    expect(getOrFetchListing).toHaveBeenCalledWith(STORE_SELLER, 'boots-1');
    expect(screen.getByRole('link', { name: 'Leather boots' })).toHaveAttribute(
      'href',
      `/marketplace/listing/${STORE_SELLER}/boots-1`,
    );
    expect(screen.getByRole('link', { name: 'Order ord_8f2c' })).toBeInTheDocument();
  });

  it('fails closed on listing lookup and unserved links when claim mode is unclaimed', async () => {
    setStoreState({ kind: 'unclaimed', claimMode: true });
    const getOrFetchListing = vi.spyOn(CommerceController, 'getOrFetchListing').mockRejectedValue(new Error('missing'));

    render(<ChatContextChip context={context} peerPubky={STORE_SELLER} />);

    await waitFor(() => expect(liveQuery.lastFn).toBeTypeOf('function'));
    expect(await liveQuery.lastFn!()).toBeNull();
    expect(getOrFetchListing).not.toHaveBeenCalled();
    expect(screen.getByText('Leather boots')).toBeInTheDocument();
    expect(screen.getByText('Order ord_8f2c')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
