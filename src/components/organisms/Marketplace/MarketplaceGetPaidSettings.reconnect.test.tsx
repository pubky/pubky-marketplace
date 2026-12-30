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

describe('MarketplaceGetPaidSettings Bitkit setup and reconnect', () => {
  it('reconnects a connected wallet on the same Paykit page', async () => {
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await renderSettings();
    expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Reconnect Bitkit/ }));

    const iframe = paykitFrame('Reconnect Bitkit');
    expect(framePath(iframe)).toBe('https://paykit.example/setup');
    expect(new URL(iframe.src).searchParams.get('creator')).toBe(PUBKY);
    expect(
      screen.getByText(
        "Approve this shop again in Bitkit. If you choose another account than before, payment requests that buyers haven't accepted yet are canceled.",
      ),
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

    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required'));
    await userEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
    expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
  });

  it('stops saying that the wallet is connected when a save answers that the wallet state is unavailable', async () => {
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready', null));
    mocked.putMyPaymentConfig.mockResolvedValue({ ...ownConfig('unavailable', null), bitcoinEnabled: true });
    await renderSettings();
    expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: 'Accept bitcoin' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);

    expect(await screen.findByTestId('bitkit-setup-unknown')).toHaveTextContent("We can't check Bitkit right now.");
    expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-method-status-bitcoin')).toHaveTextContent('Needs attention');
    expect(screen.queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Check again/ }));
    expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
  });

  describe('the service names the flow (bitcoin_setup_action)', () => {
    it('says Reconnect Bitkit to a seller Paykit knows', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Needs attention');
      expect(screen.queryByRole('button', { name: /Connect Bitkit/ })).not.toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-toggle-blocker')).toHaveTextContent('Reconnect Bitkit first.');
      expect(screen.getByRole('switch', { name: 'Accept bitcoin' })).toBeDisabled();

      await userEvent.click(screen.getByRole('button', { name: /Reconnect Bitkit/ }));
      const iframe = paykitFrame('Reconnect Bitkit');
      expect(framePath(iframe)).toBe('https://paykit.example/setup');
      expect(new URL(iframe.src).searchParams.get('creator')).toBe(PUBKY);

      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready', null));
      sendCallback(iframe);
      expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
      expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit reconnected' });
      expect(screen.getByTestId('payment-method-status-bitcoin')).toHaveTextContent('Connected');
    });

    it('reconnects from the toggle blocker too, with one Reconnect Bitkit button on the step', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findAllByRole('button', { name: /Reconnect Bitkit/ })).toHaveLength(1);
      await userEvent.click(screen.getByRole('button', { name: 'Reconnect now' }));
      expect(framePath(paykitFrame('Reconnect Bitkit'))).toBe('https://paykit.example/setup');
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

    it('names no expired first setup after a failed reconnect, once the service cannot say', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Reconnect Bitkit/ }));
      sendCallback(paykitFrame('Reconnect Bitkit'), { error: 'setup-failed' });
      const dialog = screen.getByRole('dialog', { name: 'Reconnect Bitkit' });
      await within(dialog).findByText('Reconnecting Bitkit failed. Try again.');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('unavailable'));
      const session = useCommerceStore.getState().marketplaceSession!;
      act(() => useCommerceStore.setState({ marketplaceSession: { ...session } }));

      expect(await screen.findByTestId('bitkit-setup-unknown')).toHaveTextContent("We can't check Bitkit right now.");
      expect(screen.queryByText(EXPIRED_SETUP_COPY)).not.toBeInTheDocument();
    });

    it('says Connect Bitkit to a seller who is new to Paykit', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'setup'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Not set up');
      expect(screen.getByTestId('bitcoin-toggle-blocker')).toHaveTextContent('Connect Bitkit first.');
      await userEvent.click(screen.getByRole('button', { name: /Connect Bitkit/ }));
      expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
    });

    it('ignores the action on the fork, which knows only the first setup', async () => {
      runtime.api = 'fork';
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await renderSettings();

      expect(await screen.findByTestId('payment-method-status-bitcoin')).toHaveTextContent('Not set up');
      expect(screen.queryByRole('button', { name: /Reconnect/ })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /Connect Bitkit/ }));
      expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
    });

    it('offers to check again, and no setup, while the service cannot say which one it is', async () => {
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', null));
      await renderSettings();

      expect(await screen.findByTestId('bitkit-setup-unknown')).toHaveTextContent("We can't check Bitkit right now.");
      expect(
        screen.queryByRole('button', { name: /Connect Bitkit|Reconnect Bitkit|Connect now|Reconnect now/ }),
      ).toBeNull();

      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('setup_required', 'reconnect'));
      await userEvent.click(screen.getByRole('button', { name: /Check again/ }));
      expect(await screen.findByRole('button', { name: /Reconnect Bitkit/ })).toBeInTheDocument();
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
      await screen.findByText(EXPIRED_SETUP_COPY);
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

    /** A tab that resumes after the timeout gets the timeout first and then the callback; each reads the service. */
    async function resumeWithTimeoutAndCallback(extra: Record<string, unknown> = {}) {
      const setupFrame = await openSetup();
      const answers: Array<(config: ReturnType<typeof ownConfig>) => void> = [];
      mocked.getMyPaymentConfig.mockClear().mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
      act(() => {
        vi.advanceTimersByTime(6 * 60 * 1_000);
      });
      sendCallback(setupFrame, extra);
      return answers;
    }

    it('stops loading when a resumed tab gets both the timeout and the callback', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const answers = await resumeWithTimeoutAndCallback({ error: 'setup-failed' });
        for (const answer of answers) await act(async () => answer(ownConfig('ready', null)));

        expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
        expect(screen.queryByText('Loading payment settings…')).not.toBeInTheDocument();
        expect(screen.getByLabelText('PayPal merchant email')).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('connects when the check after the timeout says no and the callback then succeeds', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const [afterTimeout, afterCallback] = await resumeWithTimeoutAndCallback();
        await act(async () => afterTimeout(ownConfig('setup_required', 'setup')));
        await act(async () => afterCallback(ownConfig('ready', null)));

        expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
        expect(mockedToast).toHaveBeenCalledWith({ title: 'Bitkit setup connected' });
        expect(screen.queryByText(/No approval received/)).not.toBeInTheDocument();
        expect(screen.queryByText('Loading payment settings…')).not.toBeInTheDocument();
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

  describe('an expired first setup (410) restarts Connect Bitkit', () => {
    async function failFirstSetup(config: ReturnType<typeof ownConfig>) {
      mocked.getMyPaymentConfig.mockResolvedValue(config);
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
      const setupFrame = paykitFrame('Connect Bitkit');
      sendCallback(setupFrame, { error: 'setup-failed' });
      return { setupFrame, dialog: screen.getByRole('dialog', { name: 'Connect Bitkit' }) };
    }

    it.each([
      ['no action', ownConfig('setup_required')],
      ['bitcoin_setup_action: setup', ownConfig('setup_required', 'setup')],
    ])('makes Connect Bitkit the one main action and offers no Reconnect Bitkit (%s)', async (_name, config) => {
      const { setupFrame, dialog } = await failFirstSetup(config);

      expect(await within(dialog).findByText(EXPIRED_SETUP_COPY)).toBeInTheDocument();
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
    });

    it('keeps Connect Bitkit as the main action on the card after the dialog is closed', async () => {
      const { dialog } = await failFirstSetup(ownConfig('setup_required', 'setup'));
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
    });

    it('does not claim an expiry when the code only timed out', async () => {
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

  describe('the session is replaced while an answer for the old one is on its way', () => {
    const session = () => useCommerceStore.getState().marketplaceSession!;

    /** Replaces the session; its own read stays open until the returned function answers it. */
    function replaceSession(pubky: string) {
      let answer!: (config: ReturnType<typeof ownConfig>) => void;
      mocked.getMyPaymentConfig.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      act(() => {
        useAuthStore.setState({ currentUserPubky: pubky });
        useCommerceStore.setState({
          marketplaceSession: { ...session(), pubky, issuedAt: '2026-10-09T13:00:00.000Z' },
        });
      });
      return async (config: ReturnType<typeof ownConfig>) => {
        await act(async () => answer(config));
      };
    }

    function expectBitcoinNeedsCheck() {
      expect(screen.queryByText('Wallet connected.')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Check again/ })).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Accept bitcoin' })).toBeDisabled();
      expect(screen.queryByText('Loading payment settings…')).not.toBeInTheDocument();
    }

    it.each([
      ['the same seller', PUBKY],
      ['another seller', 'o'.repeat(52)],
    ])('offers to check again when the save returns ready first, for %s', async (_, pubky) => {
      let returnSave!: (config: ReturnType<typeof ownConfig>) => void;
      const onSaved = vi.fn();
      mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
      mocked.putMyPaymentConfig.mockReturnValueOnce(new Promise((resolve) => (returnSave = resolve)));
      render(<MarketplaceGetPaidSettings onSaved={onSaved} />);
      expect(await screen.findByText('Wallet connected.')).toBeInTheDocument();
      await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);

      const answerNewSession = replaceSession(pubky);
      await act(async () => returnSave(ownConfig('ready')));
      expect(screen.getByRole('switch', { name: 'Accept bitcoin' })).toBeDisabled();
      await answerNewSession(ownConfig('setup_required', null));

      expectBitcoinNeedsCheck();
      expect(onSaved).not.toHaveBeenCalled();
      expect(mockedToast).not.toHaveBeenCalled();
    });

    it('does not confirm a finished setup with the old answer', async () => {
      await renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
      let returnCheck!: (config: ReturnType<typeof ownConfig>) => void;
      mocked.getMyPaymentConfig.mockReturnValueOnce(new Promise((resolve) => (returnCheck = resolve)));
      sendCallback(paykitFrame('Connect Bitkit'));

      const answerNewSession = replaceSession(PUBKY);
      await act(async () => returnCheck(ownConfig('ready')));
      await answerNewSession(ownConfig('setup_required', null));

      const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
      expect(within(dialog).getByRole('button', { name: /Check again/ })).toBeInTheDocument();
      expect(mockedToast).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expectBitcoinNeedsCheck();
    });
  });

  it('keeps the fork Paykit on its first setup', async () => {
    runtime.api = 'fork';
    mocked.getMyPaymentConfig.mockResolvedValue(ownConfig('ready'));
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));

    expect(framePath(paykitFrame('Connect Bitkit'))).toBe('https://paykit.example/setup');
    sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
    expect(await screen.findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reconnect Bitkit/ })).not.toBeInTheDocument();
  });

  it('says that the setup failed, with one Try again, on the card of a fork seller', async () => {
    runtime.api = 'fork';
    await renderSettings();
    await userEvent.click(await screen.findByRole('button', { name: /Connect Bitkit/ }));
    sendCallback(paykitFrame('Connect Bitkit'), { error: 'setup-failed' });
    const dialog = screen.getByRole('dialog', { name: 'Connect Bitkit' });
    expect(await within(dialog).findByText('Bitkit setup failed. Try again.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Retry/ })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.getByTestId('paykit-setup-problem')).toHaveTextContent('Bitkit setup failed. Try again.');
    expect(screen.getByTestId('get-paid-connect-bitkit')).toHaveTextContent('Try again');
  });
});
