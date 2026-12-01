// Intentional import order — browser-mode mock factories rely on stable aliases.
/* eslint-disable simple-import-sort/imports */
import { createMarketplaceVrtAuthStore } from '@/test/mocks/marketplace-vrt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectVrtSurface, renderForVRT } from '@/test-utils/vrt';
import { VRT_VIEWPORT_DESKTOP, VRT_VIEWPORT_MOBILE } from '@/test-utils/vrt.viewports';
import { MarketplaceFinishSetupPanel } from '@/organisms/Marketplace/MarketplaceFinishSetupPanel';
import { useStoreSetupStore } from '@/stores/storeSetup/storeSetup.store';

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: createMarketplaceVrtAuthStore({
    currentUserPubky: '68rkfi1d78baobycj6w4b7dga43o8qtnuhubban5at6qywrieb5y',
  }),
}));

vi.mock('@/config/store-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/store-mode')>()),
  getStoreState: () => ({
    kind: 'claimed',
    seller: '68rkfi1d78baobycj6w4b7dga43o8qtnuhubban5at6qywrieb5y',
    source: 'claim',
    claimMode: true,
  }),
}));

vi.mock('@/config/base-path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/base-path')>()),
  getShopBaseUrl: () => 'https://shop.example',
}));

describe('Marketplace finish-setup panel — visual regression', () => {
  beforeEach(() => {
    useStoreSetupStore.getState().reset();
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the Seller Studio finish-setup panel at $name viewport', async ({ name, viewport }) => {
    const screen = await renderForVRT(
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
        <MarketplaceFinishSetupPanel catalogEmpty />
      </main>,
      { viewport, disableHover: true },
    );
    await expect(screen.getByRole('heading', { name: 'Finish setting up your shop' })).toBeVisible();
    await expect(await expectVrtSurface('marketplace-finish-setup-panel')).toMatchScreenshot(
      `finish-setup-panel-${name}`,
    );
  });
});
