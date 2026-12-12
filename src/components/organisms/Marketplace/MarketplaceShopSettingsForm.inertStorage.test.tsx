import type { Session } from '@synonymdev/pubky';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { buildShop } from 'pubky-market-specs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarketplaceShopSettings } from '@/hooks/useMarketplaceShopSettings/useMarketplaceShopSettings';
import { type CommerceShopRecord, commerceShopRecordSchema } from '@/libs/commerce/marketplace-records';
import * as stripImageModule from '@/libs/image/stripImageMetadata';
import { CommerceShopModel, CommerceSyncJobModel } from '@/models/commerce/commerce.models';
import { useAuthStore } from '@/stores/auth/auth.store';
import { setStoreSeller } from '@/test-utils/store-mode';
import { asOpaque } from '@/test-utils/type-assertions';
import { MarketplaceShopSettingsFormView } from './MarketplaceShopSettingsForm';

vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', async () => {
  return await import('@/test/mocks/marketplace-media-hooks');
});

const OWNER = 'y'.repeat(52);
const OTHER_OWNER = 'b'.repeat(52);
const SHOP_STORAGE_PATH = '/pub/pubky.app/marketplace/v1/shop.json';

interface InertStorageHarness {
  session: Session;
  jsonStore: Map<string, Record<string, unknown>>;
  bytesStore: Map<string, Uint8Array>;
  putJsonCalls: Array<{ path: string; body: Record<string, unknown> }>;
  putBytesCalls: Array<{ path: string; bytes: Uint8Array }>;
}

function createInertSession(ownerPubky: string, initialShop?: Record<string, unknown>): InertStorageHarness {
  const jsonStore = new Map<string, Record<string, unknown>>();
  const bytesStore = new Map<string, Uint8Array>();
  const putJsonCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const putBytesCalls: Array<{ path: string; bytes: Uint8Array }> = [];

  if (initialShop) {
    jsonStore.set(SHOP_STORAGE_PATH, JSON.parse(JSON.stringify(initialShop)) as Record<string, unknown>);
  }

  const session = asOpaque<Session>({
    info: {
      publicKey: { z32: () => ownerPubky },
      capabilities: ['/pub/pubky.app/:rw'],
    },
    storage: {
      get: vi.fn(async (path: string) => {
        const record = jsonStore.get(path);
        if (!record) return new Response(null, { status: 404 });
        return new Response(JSON.stringify(record), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
      putJson: vi.fn(async (path: string, body: Record<string, unknown>) => {
        const wire = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
        jsonStore.set(path, wire);
        putJsonCalls.push({ path, body: wire });
      }),
      putBytes: vi.fn(async (path: string, bytes: Uint8Array) => {
        const copy = new Uint8Array(bytes);
        bytesStore.set(path, copy);
        putBytesCalls.push({ path, bytes: copy });
      }),
    },
  });

  return { session, jsonStore, bytesStore, putJsonCalls, putBytesCalls };
}

function createShopFixture(overrides: Partial<CommerceShopRecord> = {}): CommerceShopRecord {
  return {
    schemaVersion: 1,
    recordType: 'shop',
    ownerPubky: OWNER,
    revision: 3,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-10T10:00:00.000Z',
    name: 'Synthetic Fixture Shop',
    bio: 'Synthetic fixture bio.',
    location: { countryCode: 'US', region: 'NY' },
    shippingPolicy: 'Ships in 3 days.',
    returnPolicy: 'Returns within 14 days.',
    vacationMode: false,
    sellerStatus: 'private',
    sellerStatusConfirmedAt: '2026-08-10T10:00:00.000Z',
    ...overrides,
  };
}

function RealShopSettingsForm({ onSaved }: { onSaved?: () => void }) {
  const settings = useMarketplaceShopSettings();
  return <MarketplaceShopSettingsFormView settings={settings} onSaved={onSaved} />;
}

describe('MarketplaceShopSettingsForm real submission via inert storage', () => {
  const fetchSpy = vi.fn(() => {
    throw new Error('Unexpected real network request during inert storage verification');
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
        revokeObjectURL: vi.fn(),
      }),
    );
    setStoreSeller(undefined);
    useAuthStore.getState().reset();
    await CommerceShopModel.table.clear();
    await CommerceSyncJobModel.table.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setStoreSeller(undefined);
    useAuthStore.getState().reset();
    await CommerceShopModel.table.clear();
    await CommerceSyncJobModel.table.clear();
  });

  it.each(['private', 'trader'] as const)(
    'submits real Solo form clearing %s seller declaration and omits sellerStatus and sellerStatusConfirmedAt on wire',
    async (initialStatus) => {
      setStoreSeller(OWNER);
      const fixture = createShopFixture({
        sellerStatus: initialStatus,
        sellerStatusConfirmedAt: initialStatus === 'private' ? '2026-08-10T10:00:00.000Z' : undefined,
      });
      const inert = createInertSession(OWNER, fixture);
      useAuthStore.getState().init({ currentUserPubky: OWNER, session: inert.session, hasProfile: true });

      const user = userEvent.setup();
      const onSaved = vi.fn();
      const { unmount } = render(<RealShopSettingsForm onSaved={onSaved} />);

      const initialRadio = await screen.findByRole('radio', {
        name: initialStatus === 'private' ? /private individual/i : /as a business/i,
      });
      expect(initialRadio).toBeChecked();

      await user.click(screen.getByRole('radio', { name: /Not specified/ }));
      expect(screen.getByRole('radio', { name: /Not specified/ })).toBeChecked();

      await user.click(screen.getByRole('button', { name: 'Save storefront' }));

      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(inert.putJsonCalls).toHaveLength(1);
      expect(inert.putJsonCalls[0]?.path).toBe(SHOP_STORAGE_PATH);

      const clearedWire = inert.putJsonCalls[0]!.body;
      expect(Object.hasOwn(clearedWire, 'sellerStatus')).toBe(false);
      expect(Object.hasOwn(clearedWire, 'sellerStatusConfirmedAt')).toBe(false);
      expect(clearedWire.revision).toBe(4);
      expect(commerceShopRecordSchema.safeParse(clearedWire).success).toBe(true);
      expect(() => buildShop(OWNER, clearedWire)).not.toThrow();

      // Reload from inert storage (after clearing local Dexie cache so read comes from stored wire JSON).
      unmount();
      await CommerceShopModel.table.clear();
      render(<RealShopSettingsForm onSaved={onSaved} />);

      const notSpecifiedAfterReload = await screen.findByRole('radio', { name: /Not specified/ });
      expect(notSpecifiedAfterReload).toBeChecked();

      // Re-declare private via the real form and verify fresh confirmation stamp on wire.
      await user.click(screen.getByRole('radio', { name: /private individual/i }));
      await user.click(screen.getByRole('button', { name: 'Save storefront' }));

      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
      expect(inert.putJsonCalls).toHaveLength(2);
      const redeclaredWire = inert.putJsonCalls[1]!.body;
      expect(redeclaredWire.sellerStatus).toBe('private');
      expect(typeof redeclaredWire.sellerStatusConfirmedAt).toBe('string');
      expect(redeclaredWire.sellerStatusConfirmedAt).not.toBe('2026-08-10T10:00:00.000Z');
      expect(commerceShopRecordSchema.safeParse(redeclaredWire).success).toBe(true);
      expect(() => buildShop(OWNER, redeclaredWire)).not.toThrow();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('rejects saving an existing undeclared shop with blank policies in Market mode without writing to inert storage', async () => {
    setStoreSeller(undefined);
    const fixture = createShopFixture({
      shippingPolicy: '',
      returnPolicy: '',
      sellerStatus: undefined,
      sellerStatusConfirmedAt: undefined,
    });
    const inert = createInertSession(OWNER, fixture);
    useAuthStore.getState().init({ currentUserPubky: OWNER, session: inert.session, hasProfile: true });

    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<RealShopSettingsForm onSaved={onSaved} />);

    const saveButton = await screen.findByRole('button', { name: 'Save storefront' });
    expect(screen.queryByRole('radio', { name: /Not specified/ })).not.toBeInTheDocument();

    await user.click(saveButton);

    expect(await screen.findByText('Shipping policy is required.')).toBeInTheDocument();
    expect(screen.getByText('Return policy is required.')).toBeInTheDocument();
    expect(screen.getByText(/Choose whether you sell as a private individual/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(inert.putJsonCalls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('aborts pending media and shop writes to inert storage when the active account switches during image sanitization', async () => {
    setStoreSeller(undefined);
    const inertA = createInertSession(OWNER, createShopFixture());
    const inertB = createInertSession(OTHER_OWNER);
    useAuthStore.getState().init({ currentUserPubky: OWNER, session: inertA.session, hasProfile: true });

    let resolveSanitize!: (file: File) => void;
    vi.spyOn(stripImageModule, 'stripImageMetadata').mockImplementationOnce(
      () =>
        new Promise<File>((resolve) => {
          resolveSanitize = resolve;
        }),
    );

    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<RealShopSettingsForm onSaved={onSaved} />);

    const avatarInput = (await screen.findByLabelText(/choose avatar image/i)) as HTMLInputElement;
    const avatarFile = new File([new Uint8Array([1, 2, 3, 4])], 'avatar.png', { type: 'image/png' });
    Object.defineProperty(avatarFile, 'arrayBuffer', {
      value: vi.fn(async () => new Uint8Array([1, 2, 3, 4]).buffer),
    });

    await user.upload(avatarInput, avatarFile);
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));
    await waitFor(() => expect(stripImageModule.stripImageMetadata).toHaveBeenCalledTimes(1));

    // Account switches to OTHER_OWNER while stripImageMetadata is still pending.
    act(() => {
      useAuthStore.getState().init({ currentUserPubky: OTHER_OWNER, session: inertB.session, hasProfile: true });
    });

    await act(async () => {
      resolveSanitize(avatarFile);
      await Promise.resolve();
    });

    expect(inertA.putBytesCalls).toHaveLength(0);
    expect(inertB.putBytesCalls).toHaveLength(0);
    expect(inertA.putJsonCalls).toHaveLength(0);
    expect(inertB.putJsonCalls).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('aborts same-owner canceled media upload to inert storage in claimed Solo mode when the form unmounts during sanitization', async () => {
    setStoreSeller(OWNER);
    const inert = createInertSession(OWNER, createShopFixture());
    useAuthStore.getState().init({ currentUserPubky: OWNER, session: inert.session, hasProfile: true });

    let resolveSanitize!: (file: File) => void;
    vi.spyOn(stripImageModule, 'stripImageMetadata').mockImplementationOnce(
      () =>
        new Promise<File>((resolve) => {
          resolveSanitize = resolve;
        }),
    );

    const user = userEvent.setup();
    const onSaved = vi.fn();
    const { unmount } = render(<RealShopSettingsForm onSaved={onSaved} />);

    const avatarInput = (await screen.findByLabelText(/choose avatar image/i)) as HTMLInputElement;
    const avatarFile = new File([new Uint8Array([7, 8, 9])], 'canceled.png', { type: 'image/png' });
    Object.defineProperty(avatarFile, 'arrayBuffer', {
      value: vi.fn(async () => new Uint8Array([7, 8, 9]).buffer),
    });

    await user.upload(avatarInput, avatarFile);
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));
    await waitFor(() => expect(stripImageModule.stripImageMetadata).toHaveBeenCalledTimes(1));

    // User navigates away / discards before sanitization finishes.
    unmount();

    await act(async () => {
      resolveSanitize(avatarFile);
      await Promise.resolve();
    });

    expect(inert.putBytesCalls).toHaveLength(0);
    expect(inert.putJsonCalls).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('publishes picked avatar bytes and omits cleared sellerStatus to inert storage when authority stays intact', async () => {
    setStoreSeller(OWNER);
    const inert = createInertSession(OWNER, createShopFixture());
    useAuthStore.getState().init({ currentUserPubky: OWNER, session: inert.session, hasProfile: true });
    vi.spyOn(stripImageModule, 'stripImageMetadata').mockImplementationOnce(async (file) => file);

    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<RealShopSettingsForm onSaved={onSaved} />);

    const avatarInput = (await screen.findByLabelText(/choose avatar image/i)) as HTMLInputElement;
    const avatarFile = new File([new Uint8Array([10, 20, 30, 40])], 'avatar.png', { type: 'image/png' });
    Object.defineProperty(avatarFile, 'arrayBuffer', {
      value: vi.fn(async () => new Uint8Array([10, 20, 30, 40]).buffer),
    });

    await user.upload(avatarInput, avatarFile);
    await user.click(screen.getByRole('radio', { name: /Not specified/ }));
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(inert.putBytesCalls).toHaveLength(1);
    expect(inert.putBytesCalls[0]?.path).toMatch(/^\/pub\/pubky\.app\/marketplace\/v1\/media\/[0-9a-f]{32}$/);
    expect(Array.from(inert.putBytesCalls[0]!.bytes)).toEqual([10, 20, 30, 40]);
    expect(inert.putJsonCalls).toHaveLength(1);
    const wire = inert.putJsonCalls[0]!.body;
    expect(wire.avatarUrl).toBe(`pubky://${OWNER}${inert.putBytesCalls[0]!.path}`);
    expect(Object.hasOwn(wire, 'sellerStatus')).toBe(false);
    expect(Object.hasOwn(wire, 'sellerStatusConfirmedAt')).toBe(false);
    expect(commerceShopRecordSchema.safeParse(wire).success).toBe(true);
    expect(() => buildShop(OWNER, wire)).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
