// Intentional import order — vi.hoisted + vi.mock factories rely on stable
// Vitest `__vi_import_N__` aliases; reordering causes a TDZ crash in
// @vitest/browser. Do not let `eslint --fix` reorder these imports.
/* eslint-disable simple-import-sort/imports */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import english from '../../../../messages/en-US.json';
import spanish from '../../../../messages/es.json';
import { expectVrtSurface, preloadImages, renderForVRT, VRT_ROOT_TESTID } from '@/test-utils/vrt';
import { VRT_VIEWPORT_DESKTOP, VRT_VIEWPORT_MOBILE } from '@/test-utils/vrt.viewports';
import { createZustandLikeHook } from '@/test-utils/stores';
import { STORE_CLAIM_CODE_SESSION_KEY } from '@/libs/store-claim/store-claim-code';
import { renderStoreUnavailableHtml } from '@/libs/store-claim/store-unavailable-document';
import { StoreClaimedView } from '@/molecules/StoreClaim/StoreClaimedView';
import { StoreClaimFlow } from '@/organisms/StoreClaim/StoreClaimFlow';
import { StoreHolding } from '@/templates/Store/StoreHolding/StoreHolding';

const SELLER_PUBKY = '68rkfi1d78baobycj6w4b7dga43o8qtnuhubban5at6qywrieb5y';
const SETUP_CODE = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SIGN_IN_IMAGE_URLS = ['/images/keyring.webp'];

const authState = vi.hoisted(() => ({
  pubky: null as string | null,
  session: null as object | null,
  hasProfile: null as boolean | null,
}));

vi.mock('@/hooks/useMobileAuth/useMobileAuth', () => ({
  useMobileAuth: () => ({
    url: 'pubkyauth://signin_grant?caps=%2Fpub%2Fpubky.app%2F%3Arw&relay=https%3A%2F%2Fvrt.example%2Finbox&secret=vrt-fixed-secret&cid=shop.pubky.app&cpk=vrtfixedclientkey',
    isLoading: false,
    isExpired: false,
    fetchUrl: vi.fn(),
    copyAuthUrl: vi.fn(),
    isOpeningRing: false,
    openingSigner: null,
    onAuthorizeClick: vi.fn(),
    authorizeWith: vi.fn(),
  }),
}));

vi.mock('@/hooks/useGrantSignInAvailable/useGrantSignInAvailable', () => ({
  useGrantSignInAvailable: () => true,
}));

vi.mock('@/hooks/usePassportSignIn/usePassportSignIn', () => ({
  usePassportSignIn: () => ({ isAvailable: true, isPending: false, start: vi.fn() }),
}));

vi.mock('@/config/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/app')>()),
  isPrivKeysRequested: () => false,
}));

vi.mock('@/config/store-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/store-mode')>()),
  isStoreModeInsecureContext: () => false,
}));

vi.mock('@/stores/signIn/signIn.store', () => ({
  useSignInStore: createZustandLikeHook({
    authUrlResolved: false,
    profileChecked: false,
    marketReady: false,
    error: null,
  }),
}));

vi.mock('@/stores/auth/auth.store', () => {
  const getState = () => ({
    currentUserPubky: authState.pubky,
    session: authState.session,
    hasProfile: authState.hasProfile,
  });
  const useAuthStore = Object.assign(
    (selector: (state: ReturnType<typeof getState>) => unknown) => selector(getState()),
    {
      getState,
      subscribe: () => () => undefined,
    },
  );
  return { useAuthStore };
});

vi.mock('@/hooks/useUserDetails/useUserDetails', () => ({
  useUserDetails: () => ({ userDetails: { name: 'Example Merchant', image: null }, isLoading: false }),
}));

vi.mock('@/controllers/auth/auth', () => ({
  AuthController: { logout: vi.fn(async () => undefined) },
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    ensureMarketplaceSessionFromGrant: vi.fn(async () => ({ token: 'vrt-bearer' })),
    clearMarketplaceSession: vi.fn(),
    clearMarketplaceSessionIfRef: vi.fn(() => true),
    adoptNewerMarketplaceSession: vi.fn(() => false),
  },
}));

vi.mock('@/controllers/store-claim/store-claim', () => ({
  StoreClaimController: {
    claim: vi.fn(async () => ({ kind: 'success' })),
    fetchStoreState: vi.fn(async () => ({ kind: 'unclaimed', seller: null, source: null })),
  },
}));

describe('Solo store claim setup — visual regression', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    authState.pubky = null;
    authState.session = null;
    authState.hasProfile = null;
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the unclaimed holding page at $name viewport', async ({ name, viewport }) => {
    const screen = await renderForVRT(<StoreHolding />, { viewport, disableHover: true });
    await expect(screen.getByRole('heading', { name: 'This shop is being set up' })).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(`store-holding-${name}`);
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the /setup code-entry screen at $name viewport', async ({ name, viewport }) => {
    await preloadImages(SIGN_IN_IMAGE_URLS);
    const screen = await renderForVRT(<StoreClaimFlow />, { viewport, disableHover: true });
    await expect(screen.getByRole('heading', { name: 'Claim this shop' })).toBeVisible();
    await expect(screen.getByLabelText('Setup code')).toBeVisible();
    await expect(await expectVrtSurface('store-claim-flow')).toMatchScreenshot(`store-claim-code-entry-${name}`);
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the /setup identity confirmation screen at $name viewport', async ({ name, viewport }) => {
    authState.pubky = SELLER_PUBKY;
    authState.session = {};
    authState.hasProfile = true;
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, SETUP_CODE);

    const screen = await renderForVRT(<StoreClaimFlow />, { viewport, disableHover: true });
    await expect(screen.getByRole('button', { name: 'Claim this shop' })).toBeEnabled();
    await expect(await expectVrtSurface('store-claim-flow')).toMatchScreenshot(`store-claim-confirm-${name}`);
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the /setup already-claimed summary at $name viewport', async ({ name, viewport }) => {
    const screen = await renderForVRT(<StoreClaimedView seller={SELLER_PUBKY} />, { viewport, disableHover: true });
    await expect(screen.getByRole('link', { name: 'Open the shop' })).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(`store-claimed-view-${name}`);
  });

  it('fits the translated account switch on a narrow screen', async () => {
    authState.pubky = 'o'.repeat(52);
    authState.session = {};
    const viewport = { width: 320, height: 800 };
    const screen = await renderForVRT(
      <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
        <StoreClaimedView seller={SELLER_PUBKY} />
      </NextIntlClientProvider>,
      { viewport },
    );
    const button = screen.getByRole('button', { name: spanish.StoreClaim.switchStudio }).element();
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(viewport.width);
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1);
    expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight + 1);
  });

  it.each([
    { name: 'desktop', viewport: VRT_VIEWPORT_DESKTOP },
    { name: 'mobile', viewport: VRT_VIEWPORT_MOBILE },
  ])('renders the proxy 503 unavailable document at $name viewport', async ({ name, viewport }) => {
    const unavailableTitle = english.StoreClaim.unavailableTitle;
    const unavailableMessage = english.StoreClaim.unavailableMessage;
    const screen = await renderForVRT(
      <iframe
        title={unavailableTitle}
        srcDoc={renderStoreUnavailableHtml('en-US')}
        style={{ display: 'block', width: `${viewport.width}px`, height: `${viewport.height}px`, border: 0 }}
      />,
      { viewport, disableHover: true },
    );
    const frame = screen.getByTitle(unavailableTitle);
    await expect(frame).toBeVisible();
    await vi.waitFor(async () => {
      const iframe = frame.element() as HTMLIFrameElement;
      const doc = iframe.contentDocument;
      expect(doc?.querySelector('h1')?.textContent).toBe(unavailableTitle);
      expect(doc?.querySelector('p')?.textContent).toBe(unavailableMessage);
      await doc?.fonts.ready;
    });
    await expect(frame).toMatchScreenshot(`store-unavailable-${name}`);
  });
});
