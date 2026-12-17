import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceGetPaidSettings } from '@/organisms/Marketplace/MarketplaceGetPaidSettings';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

const runtime = vi.hoisted(() => ({ api: 'upstream' as 'fork' | 'upstream' }));
vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return { ...actual, getPaykitServerApi: () => runtime.api };
});

const PUBKY = 'gy1wnkhfwezwdnawnur1bc3kw1x3jf5ggjj3cm37e31i5ntq3pco';

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getPaykitSetupUrl: vi.fn(),
    getPaykitReconnectUrl: vi.fn(),
    isPaykitCreatorHeld: vi.fn(async () => false),
    fetchUsdtPaymentsAvailable: vi.fn(),
    getMyPaymentConfig: vi.fn(),
    putMyPaymentConfig: vi.fn(),
    hasFullHomeserverGrant: vi.fn(() => false),
  },
}));
vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

const mocked = vi.mocked(CommerceController);
const mockedToast = vi.mocked(toast);

/** The seller's own config with the service's uncached `bitcoin_setup`. */
function ownConfig(
  bitcoinSetup: 'ready' | 'setup_required' | 'unavailable',
  bitcoinSetupAction?: 'setup' | 'reconnect' | null,
) {
  return {
    bitcoinEnabled: false,
    bitcoinSetup,
    ...(bitcoinSetupAction === undefined ? {} : { bitcoinSetupAction }),
    paypalMerchantEmail: null,
    updatedAt: '1970-01-01T00:00:00.000Z',
  };
}

function paykitUrl(path: string) {
  return (returnTo: unknown, state: unknown, creator: unknown) => {
    const url = new URL(`https://paykit.example${path}`);
    url.searchParams.set('return_to', String(returnTo));
    url.searchParams.set('state', String(state));
    url.searchParams.set('creator', String(creator));
    return url.toString();
  };
}

async function renderSettings() {
  render(<MarketplaceGetPaidSettings />);
  await screen.findByLabelText('PayPal merchant email');
}

function paykitFrame(name: string): HTMLIFrameElement {
  return within(screen.getByRole('dialog', { name })).getByTitle(name) as HTMLIFrameElement;
}

function framePath(iframe: HTMLIFrameElement): string {
  const url = new URL(iframe.src);
  return url.origin + url.pathname;
}

function sendCallback(iframe: HTMLIFrameElement, data: Record<string, unknown> = {}) {
  const source = {} as WindowProxy;
  Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: source });
  const state = new URL(iframe.src).searchParams.get('state');
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://paykit.example',
        source,
        data: { type: 'paykit-setup-callback', state, ...data },
      }),
    );
  });
}

beforeEach(() => {
  runtime.api = 'upstream';
  mockedToast.mockReset();
  mocked.getPaykitSetupUrl.mockReset().mockImplementation(paykitUrl('/setup'));
  mocked.getPaykitReconnectUrl.mockReset().mockImplementation(paykitUrl('/setup/reconnect'));
  mocked.isPaykitCreatorHeld.mockReset().mockResolvedValue(false);
  mocked.fetchUsdtPaymentsAvailable.mockReset().mockResolvedValue(false);
  mocked.getMyPaymentConfig.mockReset().mockResolvedValue(ownConfig('setup_required'));
  mocked.putMyPaymentConfig.mockReset();
  useCommerceStore.setState({
    marketplaceSession: {
      pubky: PUBKY,
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-10-09T12:00:00.000Z',
      expiresAt: '2026-11-09T12:00:00.000Z',
    },
  });
  useAuthStore.setState({ currentUserPubky: PUBKY });
});

const EXPIRED_SETUP_COPY =
  'The Bitkit setup request ran out of time, so nothing was set up yet. Connect Bitkit to start again, and approve it in Bitkit within 5 minutes.';
const CREATOR_GONE_COPY =
  'Paykit no longer has a Bitkit setup for this pubky, so there is nothing to reconnect. Connect Bitkit to set it up again.';

describe('MarketplaceGetPaidSettings Bitkit reconnect (upstream Paykit)', () => {
  it('reconnects, never re-runs initial setup, when Paykit already holds the wallet', async () => {
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await renderSettings();
    expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Reconnect Bitkit/ }));

    const iframe = paykitFrame('Reconnect Bitkit');
    expect(framePath(iframe)).toBe('https://paykit.example/setup/reconnect');
    expect(new URL(iframe.src).searchParams.get('creator')).toBe(PUBKY);
    // The Bitcoin reconnect is the full one: no USDT-only asset.
    expect(mocked.getPaykitReconnectUrl).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(String),
      undefined,
    );
    expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
    expect(screen.getByText(/Paykit already has a Bitkit setup for this pubky/)).toBeInTheDocument();
    expect(
      screen.getByText(/new Bitcoin account, which can cancel a buyer's pending Bitcoin request/),
    ).toBeInTheDocument();

    sendCallback(iframe);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reconnect Bitkit' })).not.toBeInTheDocument());
    expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit reconnected' });
  });

  it('makes Connect Bitkit the main action while no wallet is connected', async () => {
    await renderSettings();

    const connect = await screen.findByTestId('get-paid-connect-bitkit');
    expect(connect).toHaveTextContent('Connect Bitkit');
    expect(connect).toHaveAttribute('data-variant', 'default');
  });

  it('offers reconnect after Paykit refuses the initial setup for a seller it holds, and connects through it', async () => {
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
    const setupFrame = paykitFrame('Connect Bitkit');
    expect(framePath(setupFrame)).toBe('https://paykit.example/setup');
    expect(screen.getByText('Tap Continue with Bitkit')).toBeInTheDocument();

    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
    sendCallback(setupFrame, { error: 'setup-failed' });
    expect(await screen.findByText(/reconnect it instead/)).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
    expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();

    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await userEvent.click(within(dialog).getByRole('button', { name: /Reconnect Bitkit/ }));
    const reconnectFrame = paykitFrame('Reconnect Bitkit');
    expect(framePath(reconnectFrame)).toBe('https://paykit.example/setup/reconnect');

    sendCallback(reconnectFrame);
    expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
    expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit reconnected' });
  });

  it('keeps reconnect on the settings card after the failed setup dialog of a held seller is closed', async () => {
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
    sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
    await userEvent.click(
      within(screen.getByRole('dialog', { name: 'Connect Bitkit' })).getByRole('button', { name: 'Cancel' }),
    );

    expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent(/reconnect it instead/);
    await userEvent.click(screen.getByRole('button', { name: /Reconnect Bitkit/ }));
    expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
  });

  it('says reconnecting failed, not setup, when a reconnect fails', async () => {
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
    sendCallback(paykitFrame('Reconnect Bitkit'), { error: 'setup-failed' });

    const dialog = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
    expect(await within(dialog).findByText('Reconnecting Bitkit failed. Try again.')).toBeInTheDocument();
    expect(within(dialog).queryByText(/setup failed/i)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });

  it('starts no Bitkit authorization while the wallet state is unavailable, and offers setup once the service answers', async () => {
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('unavailable'));
    await renderSettings();

    expect(await screen.findByTestId('bitkit-setup-unknown')).toHaveTextContent("We can't check Bitkit right now.");
    expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument();
    expect(screen.queryByText('1. Connect Bitkit')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Connect Bitkit|Reconnect Bitkit|Connect now|Try again/ })).toBeNull();

    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('unavailable'));
    await userEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await waitFor(() => expect(mocked.getMyPaymentConfig).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('bitkit-setup-unknown')).toBeInTheDocument();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.querySelector('iframe')).toBeNull();
    expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
    expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();

    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required'));
    await userEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
    expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
  });
  describe('the service names the flow (bitcoin_setup_action)', () => {
    it('sends a seller Paykit holds to reconnect, not to the initial setup it refuses', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Needs attention');
      expect(screen.queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-toggle-blocker')).toHaveTextContent('Reconnect Bitkit first.');
      expect(screen.getByRole('switch', { name: 'Accept bitcoin' })).toBeDisabled();

      await userEvent.click(screen.getByRole('button', { name: /Reconnect Bitkit/ }));
      const iframe = paykitFrame('Reconnect Bitkit');
      expect(framePath(iframe)).toBe('https://paykit.example/setup/reconnect');
      expect(new URL(iframe.src).searchParams.get('creator')).toBe(PUBKY);
      expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();

      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready', null));
      sendCallback(iframe);
      expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
      expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit reconnected' });
      expect(screen.getByTestId('payment-method-status-bitcoin')).toHaveTextContent('Connected');
      expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
    });

    it('reconnects from the toggle blocker too, with one Reconnect Bitkit button on the step', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findAllByRole('button', { name: /Reconnect Bitkit/ })).toHaveLength(1);
      await userEvent.click(screen.getByRole('button', { name: 'Reconnect now' }));
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
      expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
    });

    it('says reconnecting failed, with one Reconnect Bitkit offer, when that reconnect fails again', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
      sendCallback(paykitFrame('Reconnect Bitkit'), { error: 'setup-failed' });
      await userEvent.click(
        within(screen.getByRole('dialog', { name: 'Reconnect Bitkit' })).getByRole('button', { name: 'Cancel' }),
      );

      expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent('Reconnecting Bitkit failed. Try again.');
      expect(screen.getAllByRole('button', { name: /Reconnect Bitkit/ })).toHaveLength(1);
      expect(screen.queryByRole('button', { name: /Connect Bitkit|Try again/ })).not.toBeInTheDocument();
    });

    it('keeps the reconnect, with no initial setup, when Paykit reports the reconnect failed', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
      sendCallback(paykitFrame('Reconnect Bitkit'), { error: 'setup-failed' });

      // An error callback comes from a reconnect Paykit started, so it still holds the seller and refuses `/setup`.
      const dialog = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
      expect(await within(dialog).findByText('Reconnecting Bitkit failed. Try again.')).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
      expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
    });

    it('falls back to initial setup when that reconnect expires without a callback', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
        await renderSettings();
        await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });

        const dialog = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
        expect(
          await within(dialog).findByText('If Bitkit never showed a request, Connect Bitkit starts the setup again.'),
        ).toBeInTheDocument();
        await userEvent.click(within(dialog).getByRole('button', { name: /Connect Bitkit/ }));
        expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
      } finally {
        vi.useRealTimers();
      }
    });

    it('falls back to initial setup when the USDT card reconnect expires too', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
        mocked.getMyPaymentConfig.mockResolvedValue({
          ...ownConfig('setup_required', 'reconnect'),
          usdtEnabled: false,
          usdtSetup: 'setup_required',
          usdtSetupAction: 'reconnect',
        });
        await renderSettings();
        const panel = await screen.findByTestId('usdt-readiness-reconnect');
        await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });

        const dialog = screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
        await userEvent.click(await within(dialog).findByRole('button', { name: /Connect Bitkit/ }));
        expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the initial setup for a seller Paykit does not hold', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'setup'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Not set up');
      expect(screen.getByTestId('bitcoin-toggle-blocker')).toHaveTextContent('Connect Bitkit first.');
      await userEvent.click(screen.getByRole('button', { name: /Connect Bitkit/ }));
      expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
      expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();
    });

    it('ignores the action on the fork, which has no reconnect route', async () => {
      runtime.api = 'fork';
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Not set up');
      await userEvent.click(screen.getByRole('button', { name: /Connect Bitkit/ }));
      expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
      expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();
    });

    it('offers no flow while the answer is unavailable, whatever the action says', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('unavailable', 'reconnect'));
      await renderSettings();

      expect(await screen.findByTestId('bitkit-setup-unknown')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Connect Bitkit|Reconnect Bitkit|Connect now|Reconnect now/ }),
      ).toBeNull();
    });
  });

  describe('a setup error or expiry is checked against the service first', () => {
    async function openSetup() {
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
      return paykitFrame('Connect Bitkit');
    }

    it('shows success when the flow expired (410) after the setup completed server-side', async () => {
      const setupFrame = await openSetup();
      mocked.getMyPaymentConfig.mockClear().mockResolvedValue(ownConfig('ready', null));

      sendCallback(setupFrame, { error: 'expired' });

      expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
      expect(mocked.getMyPaymentConfig).toHaveBeenCalledTimes(1);
      expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit setup connected' });
      expect(screen.queryByRole('dialog', { name: 'Connect Bitkit' })).not.toBeInTheDocument();
      expect(screen.queryByText(/setup failed/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('paykit-setup-problem')).not.toBeInTheDocument();
      expect(screen.getByTestId('payment-method-status-bitcoin')).toHaveTextContent('Connected');
    });

    it('shows the failure and reconnect copy when the service says Paykit holds the seller', async () => {
      const setupFrame = await openSetup();
      mocked.getMyPaymentConfig.mockClear().mockResolvedValue(ownConfig('setup_required', 'reconnect'));

      sendCallback(setupFrame, { error: 'expired' });

      const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
      expect(await within(dialog).findByText(/Bitkit setup failed\..*reconnect it instead/)).toBeInTheDocument();
      expect(mocked.getMyPaymentConfig).toHaveBeenCalledTimes(1);
      expect(mockedToast).not.toHaveBeenCalled();
      expect(within(dialog).getByRole('button', { name: /Reconnect Bitkit/ })).toBeInTheDocument();
    });

    it('shows neither success nor failure when the service cannot say, and settles on a re-check', async () => {
      const setupFrame = await openSetup();
      mocked.getMyPaymentConfig.mockClear().mockResolvedValue(ownConfig('unavailable'));

      sendCallback(setupFrame, { error: 'expired' });

      const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
      expect(
        await within(dialog).findByText("We couldn't confirm Bitkit's approval just now. Check again in a moment."),
      ).toBeInTheDocument();
      expect(within(dialog).queryByText(/setup failed/i)).not.toBeInTheDocument();
      expect(mockedToast).not.toHaveBeenCalled();

      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready', null));
      await userEvent.click(within(dialog).getByRole('button', { name: /Check again/ }));
      expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
      expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit setup connected' });
    });

    it('does not report a wrong pubky when a re-check after an error reads the account as not set up', async () => {
      const setupFrame = await openSetup();
      mocked.getMyPaymentConfig.mockClear().mockResolvedValue(ownConfig('setup_required', 'setup'));
      sendCallback(setupFrame, { error: 'setup-failed' });
      await screen.findByText('Bitkit setup failed. Try again.');
      expect(screen.queryByText(/different pubky/)).not.toBeInTheDocument();
    });

    it('shows success when the tab resumes after the code timed out but the setup had completed', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await openSetup();
        mocked.getMyPaymentConfig.mockClear().mockResolvedValue(ownConfig('ready', null));
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });

        expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
        expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit setup connected' });
        expect(screen.queryByText(/No approval received/)).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('still says no approval was received when the code timed out and the service shows no setup', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await openSetup();
        mocked.getMyPaymentConfig.mockClear();
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });

        expect(await screen.findByText(/No approval received/)).toBeInTheDocument();
        expect(mocked.getMyPaymentConfig).toHaveBeenCalledTimes(1);
        expect(mockedToast).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes a failed reconnect as failed without a re-read when the account was already connected', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
      mocked.getMyPaymentConfig.mockClear();

      sendCallback(paykitFrame('Reconnect Bitkit'), { error: 'expired' });

      expect(await screen.findByText('Reconnecting Bitkit failed. Try again.')).toBeInTheDocument();
      expect(mocked.getMyPaymentConfig).not.toHaveBeenCalled();
      expect(mockedToast).not.toHaveBeenCalled();
    });
  });

  describe('an expired first setup (reason: expired, or no reason after five minutes) restarts Connect Bitkit', () => {
    async function failFirstSetup(config: ReturnType<typeof ownConfig>, data: Record<string, unknown> = {}) {
      mocked.getMyPaymentConfig.mockResolvedValue(config);
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
      const setupFrame = paykitFrame('Connect Bitkit');
      sendCallback(setupFrame, { error: 'setup-failed', ...data });
      return { setupFrame, dialog: screen.getByRole('dialog', { name: 'Connect Bitkit' }) };
    }

    it('calls a failure with no reason a generic failure, not an expiry, while the flow can still be live', async () => {
      // A Paykit restart loses an unexpired flow (404), and the iframe reports it exactly like an expiry (410).
      const { dialog } = await failFirstSetup(ownConfig('setup_required'));

      expect(await within(dialog).findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
      expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
      expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
      expect(within(dialog).getByTestId('paykit-setup-qr-expired')).not.toHaveTextContent('This code expired.');
      expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent('Bitkit setup failed. Try again.');
    });

    it('calls a failure with no reason an expiry once the five-minute flow has run out by the Shop clock', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await renderSettings();
        await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
        act(() => {
          vi.advanceTimersByTime(5 * 60 * 1_000 + 1_000);
        });
        sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });

        const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
        expect(await within(dialog).findByText(EXPIRED_SETUP_COPY)).toBeInTheDocument();
        expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
        expect(within(dialog).getByTestId('paykit-setup-qr-expired')).toHaveTextContent('This code expired.');
      } finally {
        vi.useRealTimers();
      }
    });

    it('measures the five minutes when the failure arrives, not when the service answers', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await renderSettings();
        await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
        act(() => {
          vi.advanceTimersByTime(5 * 60 * 1_000 - 1_000);
        });
        let answer: (config: ReturnType<typeof ownConfig>) => void = () => {};
        mocked.getMyPaymentConfig.mockImplementation(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
        act(() => {
          vi.advanceTimersByTime(2_000);
        });
        await act(async () => answer(ownConfig('setup_required')));

        const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
        expect(await within(dialog).findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
        expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
        expect(within(dialog).getByTestId('paykit-setup-qr-expired')).not.toHaveTextContent('This code expired.');
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes reason: expired from the callback without asking Paykit', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required'), { reason: 'expired' });

      expect(await within(dialog).findByText(EXPIRED_SETUP_COPY)).toBeInTheDocument();
      expect(mocked.isPaykitCreatorHeld).not.toHaveBeenCalled();
    });

    it.each([
      ['a 422 with no reason for a creator Paykit holds', {}],
      ['reason: creator_held', { reason: 'creator_held' }],
    ])('offers Reconnect Bitkit, never the expiry copy, after %s', async (_name, data) => {
      mocked.isPaykitCreatorHeld.mockResolvedValue(true);
      const { dialog } = await failFirstSetup(ownConfig('setup_required'), data);

      expect(await within(dialog).findByText(/reconnect it instead/)).toBeInTheDocument();
      expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent(/reconnect it instead/);
      await userEvent.click(screen.getByTestId('get-paid-connect-bitkit'));
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
    });

    it('keeps a seller Paykit holds on reconnect across Retry, a canceled reconnect and the card', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required'), { reason: 'creator_held' });
      await within(dialog).findByText(/reconnect it instead/);

      await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
      await userEvent.click(
        within(screen.getByRole('dialog', { name: 'Reconnect Bitkit' })).getByRole('button', { name: 'Cancel' }),
      );

      const step = screen.getByTestId('get-paid-connect-bitkit');
      expect(step).toHaveTextContent('Reconnect Bitkit');
      await userEvent.click(step);
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
      expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(1);
    });

    it('says Reconnect Bitkit on the pill, the step and the toggle blocker once Paykit says it holds a first-time seller', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required'), { reason: 'creator_held' });
      await within(dialog).findByText(/reconnect it instead/);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.getByTestId('payment-method-status-bitcoin')).toHaveTextContent('Needs attention');
      expect(screen.getByTestId('get-paid-connect-bitkit')).toHaveTextContent('Reconnect Bitkit');
      const blocker = screen.getByTestId('bitcoin-toggle-blocker');
      expect(blocker).toHaveTextContent('Reconnect Bitkit first.');
      expect(blocker).not.toHaveTextContent('Connect Bitkit first.');
      await userEvent.click(within(blocker).getByRole('button', { name: 'Reconnect now' }));
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
    });

    describe('a reconnect of a seller Paykit said it holds times out with no callback', () => {
      async function timeOutHeldReconnect(heldNow: () => void) {
        const { dialog } = await failFirstSetup(ownConfig('setup_required'), { reason: 'creator_held' });
        await within(dialog).findByText(/reconnect it instead/);
        await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
        expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
        heldNow();
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });
        return screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
      }

      it('offers a fresh setup, in the dialog and on the card, when Paykit no longer holds the creator', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldReconnect(() => mocked.isPaykitCreatorHeld.mockResolvedValue(false));

          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          expect(within(dialog).queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
          expect(within(dialog).getByRole('button', { name: /Connect Bitkit/ })).toHaveAttribute(
            'data-variant',
            'default',
          );
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

          const step = screen.getByTestId('get-paid-connect-bitkit');
          expect(step).toHaveTextContent('Connect Bitkit');
          await userEvent.click(step);
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
          await userEvent.click(
            within(screen.getByRole('dialog', { name: 'Connect Bitkit' })).getByRole('button', { name: 'Cancel' }),
          );
          await userEvent.click(screen.getByTestId('get-paid-connect-bitkit'));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([
        ['still holds the creator', (): void => void mocked.isPaykitCreatorHeld.mockResolvedValue(true)],
        ['cannot answer (429)', (): void => void mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('429'))],
      ])('keeps the reconnect when Paykit %s', async (_name, heldNow) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldReconnect(heldNow);

          expect(await within(dialog).findByText(/No approval received/)).toBeInTheDocument();
          expect(within(dialog).queryByText(CREATOR_GONE_COPY)).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
          expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe('the recheck outranks the service reconnect history (bitcoin or USDT setup action)', () => {
      const BITCOIN_HISTORY = ownConfig('setup_required', 'reconnect');
      const USDT_HISTORY = {
        ...ownConfig('setup_required'),
        usdtEnabled: false,
        usdtSetup: 'setup_required' as const,
        usdtSetupAction: 'reconnect' as const,
      };

      /** Paykit refuses a first setup as `creator_held`, then the reconnect it pointed to times out with no callback. */
      async function timeOutHeldReconnectWithHistory(
        config: typeof USDT_HISTORY | typeof BITCOIN_HISTORY,
        heldNow: () => void,
      ) {
        mocked.getMyPaymentConfig.mockResolvedValue(config);
        await renderSettings();
        const step = await screen.findByTestId('get-paid-connect-bitkit');
        if (step.textContent?.includes('Reconnect Bitkit')) {
          // The history sends the card to a reconnect first; once it expires, the dialog's Connect Bitkit starts setup.
          await userEvent.click(step);
          act(() => {
            vi.advanceTimersByTime(6 * 60 * 1_000);
          });
          const expired = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
          await userEvent.click(await within(expired).findByRole('button', { name: /Connect Bitkit/ }));
        } else {
          await userEvent.click(step);
        }
        sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed', reason: 'creator_held' });
        const refused = screen.getByRole('dialog', { name: 'Connect Bitkit' });
        await within(refused).findByText(/reconnect it instead/);
        await userEvent.click(within(refused).getByRole('button', { name: /Retry/ }));
        expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
        heldNow();
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });
        return screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
      }

      it('sends the card and the toggle to a fresh setup, with no reconnect instructions, when Paykit lost the creator', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldReconnectWithHistory(BITCOIN_HISTORY, () =>
            mocked.isPaykitCreatorHeld.mockResolvedValue(false),
          );

          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(within(dialog).queryByText(/Paykit already has a Bitkit setup/)).not.toBeInTheDocument();
          expect(within(dialog).queryByText(/Approve it again in Bitkit to reconnect/)).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

          const step = screen.getByTestId('get-paid-connect-bitkit');
          expect(step).toHaveTextContent('Connect Bitkit');
          await userEvent.click(step);
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
          await userEvent.click(
            within(screen.getByRole('dialog', { name: 'Connect Bitkit' })).getByRole('button', { name: 'Cancel' }),
          );

          expect(screen.getByTestId('bitcoin-toggle-blocker')).toHaveTextContent('Connect Bitkit first.');
          await userEvent.click(screen.getByRole('button', { name: 'Connect now' }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([
        ['bitcoin history, Paykit still holds the creator', BITCOIN_HISTORY, true],
        ['bitcoin history, the check is rate limited (429)', BITCOIN_HISTORY, false],
        ['USDT history, Paykit still holds the creator', USDT_HISTORY, true],
        ['USDT history, the check is rate limited (429)', USDT_HISTORY, false],
      ])('offers only the reconnect, never Connect Bitkit, with %s', async (_name, config, answers) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldReconnectWithHistory(config, () =>
            answers
              ? mocked.isPaykitCreatorHeld.mockResolvedValue(true)
              : mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('429')),
          );
          const setupsBefore = mocked.getPaykitSetupUrl.mock.calls.length;

          expect(await within(dialog).findByText(/No approval received/)).toBeInTheDocument();
          expect(within(dialog).queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
          expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          await userEvent.click(
            within(screen.getByRole('dialog', { name: 'Reconnect Bitkit' })).getByRole('button', { name: 'Cancel' }),
          );

          const step = screen.getByTestId('get-paid-connect-bitkit');
          expect(step).toHaveTextContent('Reconnect Bitkit');
          await userEvent.click(step);
          expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(setupsBefore);
        } finally {
          vi.useRealTimers();
        }
      });

      it('sends the USDT card to a fresh setup, not the refused USDT reconnect, when Paykit lost the creator', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          const dialog = await timeOutHeldReconnectWithHistory(USDT_HISTORY, () =>
            mocked.isPaykitCreatorHeld.mockResolvedValue(false),
          );
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
          const reconnectsBefore = mocked.getPaykitReconnectUrl.mock.calls.length;

          const panel = await screen.findByTestId('usdt-readiness-setup');
          expect(screen.queryByRole('button', { name: /Add USDT in Bitkit/ })).not.toBeInTheDocument();
          await userEvent.click(within(panel).getByRole('button', { name: /Set up Bitkit payments/ }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
          expect(mocked.getPaykitReconnectUrl).toHaveBeenCalledTimes(reconnectsBefore);
        } finally {
          vi.useRealTimers();
        }
      });

      it('forgets that Paykit lost the creator once a fresh setup connects, so the USDT card reconnects again', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          const dialog = await timeOutHeldReconnectWithHistory(USDT_HISTORY, () =>
            mocked.isPaykitCreatorHeld.mockResolvedValue(false),
          );
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: /Connect Bitkit/ }));

          // The fresh setup connects Bitcoin but shares no USDT address; Paykit holds the creator again, so the
          // service's `usdt_setup_action: reconnect` is current and `/setup` would be refused (422).
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          sendCallback(paykitFrame('Connect Bitkit'));
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
          const reconnectsBefore = mocked.getPaykitReconnectUrl.mock.calls.length;
          const setupsBefore = mocked.getPaykitSetupUrl.mock.calls.length;

          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          expect(screen.queryByTestId('usdt-readiness-setup')).not.toBeInTheDocument();
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          expect(mocked.getPaykitReconnectUrl).toHaveBeenCalledTimes(reconnectsBefore + 1);
          expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(setupsBefore);
        } finally {
          vi.useRealTimers();
        }
      });

      it('lets a save that reads the wallet connected outrank a remembered held: false on the USDT card', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          const dialog = await timeOutHeldReconnectWithHistory(USDT_HISTORY, () =>
            mocked.isPaykitCreatorHeld.mockResolvedValue(false),
          );
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
          expect(await screen.findByTestId('usdt-readiness-setup')).toBeInTheDocument();

          // A save reads the wallet as connected (set up from another tab or device) with no dialog of this page.
          mocked.putMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();

          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
        } finally {
          vi.useRealTimers();
        }
      });

      it('keeps the USDT reconnect after a connected save, even once a later read cannot say whether Bitcoin is set up', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          const dialog = await timeOutHeldReconnectWithHistory(USDT_HISTORY, () =>
            mocked.isPaykitCreatorHeld.mockResolvedValue(false),
          );
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

          // The save confirms the wallet after the negative lookup, so that lookup is older news.
          mocked.putMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();

          // A Bitcoin reconnect then ends with the service unable to say (`bitcoin_setup: unavailable`).
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'unavailable' as const });
          await userEvent.click(screen.getByTestId('get-paid-connect-bitkit'));
          sendCallback(paykitFrame('Reconnect Bitkit'));
          const reconnect = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
          await waitFor(() => expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument());
          await userEvent.click(within(reconnect).getByRole('button', { name: 'Cancel' }));
          const setupsBefore = mocked.getPaykitSetupUrl.mock.calls.length;

          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          expect(screen.queryByTestId('usdt-readiness-setup')).not.toBeInTheDocument();
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(setupsBefore);
        } finally {
          vi.useRealTimers();
        }
      });

      it('lets a negative lookup after a connected read send the USDT card to a fresh setup', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          // The first read reports the wallet connected; the USDT reconnect then times out and Paykit has lost the
          // creator, while the refresh after it cannot say whether Bitcoin is set up.
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          await renderSettings();
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'unavailable' as const });
          mocked.isPaykitCreatorHeld.mockResolvedValue(false);
          act(() => {
            vi.advanceTimersByTime(6 * 60 * 1_000);
          });

          const dialog = screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
          const reconnectsBefore = mocked.getPaykitReconnectUrl.mock.calls.length;

          const setup = await screen.findByTestId('usdt-readiness-setup');
          await userEvent.click(within(setup).getByRole('button', { name: /Set up Bitkit payments/ }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
          expect(mocked.getPaykitReconnectUrl).toHaveBeenCalledTimes(reconnectsBefore);
        } finally {
          vi.useRealTimers();
        }
      });

      it('remembers a connected save as Paykit holding the seller, so a later USDT timeout still rechecks the creator', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          mocked.isPaykitCreatorHeld.mockResolvedValue(true);
          mocked.getMyPaymentConfig.mockResolvedValue(USDT_HISTORY);
          await renderSettings();
          await userEvent.click(await screen.findByTestId('get-paid-connect-bitkit'));
          sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed', reason: 'creator_held' });
          const refused = screen.getByRole('dialog', { name: 'Connect Bitkit' });
          await within(refused).findByText(/reconnect it instead/);
          await userEvent.click(within(refused).getByRole('button', { name: 'Cancel' }));

          mocked.putMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();

          // A Bitcoin reconnect ends with the service unable to say, so the claim is unknown again.
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'unavailable' as const });
          await userEvent.click(screen.getByTestId('get-paid-connect-bitkit'));
          sendCallback(paykitFrame('Reconnect Bitkit'));
          await waitFor(() => expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument());
          await userEvent.click(
            within(screen.getByRole('dialog', { name: 'Reconnect Bitkit' })).getByRole('button', { name: 'Cancel' }),
          );

          // Paykit then loses the seller: the USDT reconnect only times out.
          mocked.isPaykitCreatorHeld.mockClear().mockResolvedValue(false);
          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          act(() => {
            vi.advanceTimersByTime(6 * 60 * 1_000);
          });

          const dialog = screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          expect(within(dialog).queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([
        ['Paykit still holds the creator', (): void => void mocked.isPaykitCreatorHeld.mockResolvedValue(true)],
        [
          'the check is rate limited (429)',
          (): void => void mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('429')),
        ],
      ])(
        'keeps the USDT reconnect when a connected seller reads as not set up after the timeout and %s',
        async (_name, heldNow) => {
          vi.useFakeTimers({ shouldAdvanceTime: true });
          try {
            mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
            mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
            await renderSettings();
            expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
            const panel = await screen.findByTestId('usdt-readiness-reconnect');
            await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
            mocked.getMyPaymentConfig.mockResolvedValue(USDT_HISTORY);
            heldNow();
            act(() => {
              vi.advanceTimersByTime(6 * 60 * 1_000);
            });

            const dialog = screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
            expect(await within(dialog).findByText(/No approval received/)).toBeInTheDocument();
            expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
            expect(within(dialog).queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
            await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
            expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
            expect(mocked.getPaykitSetupUrl).not.toHaveBeenCalled();
          } finally {
            vi.useRealTimers();
          }
        },
      );

      it('drops the stale connected wallet on Bitcoin too once Paykit says it lost the creator', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'ready' as const });
          await renderSettings();
          expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
          const panel = await screen.findByTestId('usdt-readiness-reconnect');
          await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
          mocked.getMyPaymentConfig.mockResolvedValue({ ...USDT_HISTORY, bitcoinSetup: 'unavailable' as const });
          mocked.isPaykitCreatorHeld.mockResolvedValue(false);
          act(() => {
            vi.advanceTimersByTime(6 * 60 * 1_000);
          });
          const dialog = screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

          expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument();
          const step = screen.getByTestId('get-paid-connect-bitkit');
          expect(step).toHaveTextContent('Connect Bitkit');
          expect(step).not.toHaveTextContent('Reconnect Bitkit');
          await userEvent.click(step);
          const setupFrame = paykitFrame('Connect Bitkit');
          expect(framePath(setupFrame)).toBe('https://paykit.example/setup');

          // That fresh setup expires (a reasonless failure after five minutes): it is an expiry, not a reconnect.
          mocked.getMyPaymentConfig.mockResolvedValue(USDT_HISTORY);
          act(() => {
            vi.advanceTimersByTime(5 * 60 * 1_000 + 1_000);
          });
          sendCallback(setupFrame, { error: 'setup-failed' });
          const expired = screen.getByRole('dialog', { name: 'Connect Bitkit' });
          expect(await within(expired).findByText(EXPIRED_SETUP_COPY)).toBeInTheDocument();
          expect(within(expired).queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
          await userEvent.click(within(expired).getByRole('button', { name: /Connect Bitkit/ }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
        } finally {
          vi.useRealTimers();
        }
      });

      it('rechecks the creator when a connected seller’s Bitcoin reconnect times out, and offers a fresh setup when it is gone', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
          await renderSettings();
          await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
          mocked.isPaykitCreatorHeld.mockResolvedValue(false);
          act(() => {
            vi.advanceTimersByTime(6 * 60 * 1_000);
          });

          const dialog = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          expect(within(dialog).queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
          await userEvent.click(screen.getByTestId('get-paid-connect-bitkit'));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it('sends the USDT card to the reconnect too once Paykit says it holds a seller with no setup history', async () => {
      mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
      mocked.isPaykitCreatorHeld.mockResolvedValue(true);
      mocked.getMyPaymentConfig.mockResolvedValue({
        ...ownConfig('setup_required'),
        usdtEnabled: false,
        usdtSetup: 'setup_required' as const,
        usdtSetupAction: 'setup' as const,
      });
      await renderSettings();
      await userEvent.click(await screen.findByTestId('get-paid-connect-bitkit'));
      sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
      const refused = screen.getByRole('dialog', { name: 'Connect Bitkit' });
      await within(refused).findByText(/reconnect it instead/);
      await userEvent.click(within(refused).getByRole('button', { name: 'Cancel' }));

      const panel = await screen.findByTestId('usdt-readiness-reconnect');
      expect(screen.queryByTestId('usdt-readiness-setup')).not.toBeInTheDocument();
      await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
      expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
      expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(1);
    });

    describe('a USDT reconnect of a seller Paykit said it holds times out with no callback', () => {
      const USDT_HISTORY = {
        ...ownConfig('setup_required'),
        usdtEnabled: false,
        usdtSetup: 'setup_required' as const,
        usdtSetupAction: 'reconnect' as const,
      };

      /** Paykit refuses a first setup as `creator_held`, then the USDT card's reconnect times out with no callback. */
      async function timeOutHeldUsdtReconnect(heldNow: () => void) {
        mocked.fetchUsdtPaymentsAvailable.mockResolvedValue(true);
        mocked.getMyPaymentConfig.mockResolvedValue(USDT_HISTORY);
        await renderSettings();
        await userEvent.click(await screen.findByTestId('get-paid-connect-bitkit'));
        sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed', reason: 'creator_held' });
        const refused = screen.getByRole('dialog', { name: 'Connect Bitkit' });
        await within(refused).findByText(/reconnect it instead/);
        await userEvent.click(within(refused).getByRole('button', { name: 'Cancel' }));

        const panel = await screen.findByTestId('usdt-readiness-reconnect');
        await userEvent.click(within(panel).getByRole('button', { name: /Add USDT in Bitkit/ }));
        expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
        heldNow();
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });
        return screen.getByRole('dialog', { name: 'Add USDT in Bitkit' });
      }

      it('rechecks the creator and offers a fresh setup, in the dialog and on the card, when Paykit lost it', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldUsdtReconnect(() => mocked.isPaykitCreatorHeld.mockResolvedValue(false));

          expect(await within(dialog).findByText(CREATOR_GONE_COPY)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          expect(within(dialog).queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: /Connect Bitkit/ }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
          await userEvent.click(
            within(screen.getByRole('dialog', { name: 'Connect Bitkit' })).getByRole('button', { name: 'Cancel' }),
          );

          const panel = await screen.findByTestId('usdt-readiness-setup');
          await userEvent.click(within(panel).getByRole('button', { name: /Set up Bitkit payments/ }));
          expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([
        ['still holds the creator', (): void => void mocked.isPaykitCreatorHeld.mockResolvedValue(true)],
        ['cannot answer (429)', (): void => void mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('429'))],
      ])('keeps the USDT reconnect when Paykit %s', async (_name, heldNow) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const dialog = await timeOutHeldUsdtReconnect(heldNow);
          const setupsBefore = mocked.getPaykitSetupUrl.mock.calls.length;

          expect(await within(dialog).findByText(/No approval received/)).toBeInTheDocument();
          expect(mocked.isPaykitCreatorHeld).toHaveBeenCalledWith(PUBKY);
          expect(within(dialog).queryByText(CREATOR_GONE_COPY)).not.toBeInTheDocument();
          expect(within(dialog).queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
          await userEvent.click(within(dialog).getByRole('button', { name: /Retry/ }));
          expect(framePath(paykitFrame('Add USDT in Bitkit'))).toBe('https://paykit.example/setup/reconnect');
          expect(mocked.getPaykitSetupUrl).toHaveBeenCalledTimes(setupsBefore);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it.each([
      ['an unknown reason', { reason: 'publish_busy' }, (): void => {}],
      [
        'a creator-held check that is rate limited (429)',
        {},
        (): void => {
          mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('429'));
        },
      ],
      [
        'a creator-held check that is unavailable (503)',
        {},
        (): void => {
          mocked.isPaykitCreatorHeld.mockRejectedValue(new Error('503'));
        },
      ],
    ])('says the setup failed and offers Retry after %s', async (_name, data, arrange) => {
      arrange();
      const { setupFrame, dialog } = await failFirstSetup(ownConfig('setup_required'), data);

      expect(await within(dialog).findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
      expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
      expect(within(dialog).getByTestId('paykit-setup-qr-expired')).not.toHaveTextContent('This code expired.');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent('Bitkit setup failed. Try again.');
      await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
      const retried = paykitFrame('Connect Bitkit');
      expect(framePath(retried)).toBe('https://paykit.example/setup');
      expect(retried.src).not.toBe(setupFrame.src);
    });

    it.each([
      ['no action', ownConfig('setup_required')],
      ['bitcoin_setup_action: setup', ownConfig('setup_required', 'setup')],
      ['bitcoin_setup_action: null', ownConfig('setup_required', null)],
    ])('makes Connect Bitkit the one main action and offers no Reconnect Bitkit (%s)', async (_name, config) => {
      const { setupFrame, dialog } = await failFirstSetup(config, { reason: 'expired' });

      expect(await within(dialog).findByText(EXPIRED_SETUP_COPY)).toBeInTheDocument();
      expect(within(dialog).queryByText(/reconnect it instead/)).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
      const connect = within(dialog).getByRole('button', { name: /Connect Bitkit/ });
      expect(connect).toHaveAttribute('data-variant', 'default');
      expect(within(dialog).getAllByRole('button', { name: /Connect Bitkit/ })).toHaveLength(1);

      await userEvent.click(connect);
      const restarted = paykitFrame('Connect Bitkit');
      expect(framePath(restarted)).toBe('https://paykit.example/setup');
      expect(new URL(restarted.src).searchParams.get('state')).not.toBe(
        new URL(setupFrame.src).searchParams.get('state'),
      );
      expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();
    });

    it('keeps Connect Bitkit as the main action on the card after the dialog is closed', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required', 'setup'), { reason: 'expired' });
      await within(dialog).findByText(EXPIRED_SETUP_COPY);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent(EXPIRED_SETUP_COPY);
      expect(screen.queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      const connect = screen.getByTestId('get-paid-connect-bitkit');
      expect(connect).toHaveTextContent('Connect Bitkit');
      expect(connect).toHaveAttribute('data-variant', 'default');

      await userEvent.click(connect);
      expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
      expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();
    });

    it('keeps Reconnect Bitkit when the service says Paykit holds the seller (bitcoin_setup_action: reconnect)', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required'), { reason: 'expired' });
      await within(dialog).findByText(EXPIRED_SETUP_COPY);
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await userEvent.click(within(dialog).getByRole('button', { name: /Connect Bitkit/ }));
      sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });

      expect(await within(dialog).findByText(/reconnect it instead/)).toBeInTheDocument();
      expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Reconnect Bitkit/ })).toBeInTheDocument();
    });

    it('does not claim an expiry when a timed-out setup was never answered by the service as held', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await renderSettings();
        await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
        act(() => {
          vi.advanceTimersByTime(6 * 60 * 1_000);
        });

        const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
        expect(await within(dialog).findByText(/No approval received/)).toBeInTheDocument();
        expect(within(dialog).queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps the fork Paykit on its initial setup route', async () => {
    runtime.api = 'fork';
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));

    expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
    sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
    expect(await screen.findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
    expect(mocked.getPaykitReconnectUrl).not.toHaveBeenCalled();
  });
});
