import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStoreStateForTests, STORE_STATE_WINDOW_KEY } from '@/config/store-mode';
import { resetRuntimeConfigForTests, RUNTIME_CONFIG_WINDOW_KEY } from '@/libs/runtime-config/runtime-config';
import { NETWORK_RUNTIME_DEFAULTS, PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import { buildStoreClaimCodeIntakeScript, STORE_CLAIM_CODE_SESSION_KEY } from '@/libs/store-claim/store-claim-code';

const sentryState = vi.hoisted(() => ({
  enabled: false,
  init: vi.fn(),
  replayIntegration: vi.fn((options?: unknown) => ({ name: 'Replay', options })),
}));

vi.mock('@sentry/nextjs', () => ({
  captureRouterTransitionStart: vi.fn(),
  init: sentryState.init,
  replayIntegration: sentryState.replayIntegration,
}));

vi.mock('@/libs/observability/sentry', () => ({
  getSentryInitBase: vi.fn(() => ({ dsn: 'https://public@example.com/1' })),
  shouldEnableSentry: vi.fn(() => sentryState.enabled),
}));

describe('instrumentation-client', () => {
  beforeEach(() => {
    vi.resetModules();
    resetRuntimeConfigForTests();
    setStoreStateForTests(undefined);
    sentryState.enabled = false;
    sentryState.init.mockReset();
    sentryState.replayIntegration.mockClear();
    delete window[RUNTIME_CONFIG_WINDOW_KEY];
    delete window[STORE_STATE_WINDOW_KEY];
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    delete process.env[PUBKY_RUNTIME_ENV_NAMES.deployEnv];
    delete window[RUNTIME_CONFIG_WINDOW_KEY];
    delete window[STORE_STATE_WINDOW_KEY];
    setStoreStateForTests(undefined);
    resetRuntimeConfigForTests();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports the fallback deploy defaults when runtime config is missing', async () => {
    process.env[PUBKY_RUNTIME_ENV_NAMES.deployEnv] = 'production';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('./instrumentation-client');

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('resolves to production defaults and client Sentry stays disabled'),
    );
  });

  it('disables Sentry Replay on an already open unclaimed /setup page before a #claim= hashchange arrives', async () => {
    vi.stubGlobal('isSecureContext', true);
    sentryState.enabled = true;
    window[RUNTIME_CONFIG_WINDOW_KEY] = {
      ...NETWORK_RUNTIME_DEFAULTS,
      storeMode: 'single_seller',
      sentryDsn: 'https://public@example.com/1',
      sentryReplaysSessionSampleRate: 0.25,
      sentryReplaysOnErrorSampleRate: 1,
    };
    window[STORE_STATE_WINDOW_KEY] = { kind: 'unclaimed', seller: null, source: null, claimMode: true };
    window.history.replaceState(null, '', '/setup');

    const added: EventListenerOrEventListenerObject[] = [];
    const originalAdd = window.addEventListener.bind(window);
    const record = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === 'hashchange') added.push(listener);
      originalAdd(type, listener, options);
    };
    vi.spyOn(window, 'addEventListener').mockImplementation(record as typeof window.addEventListener);

    try {
      new Function(buildStoreClaimCodeIntakeScript())();
      await import('./instrumentation-client');

      expect(sentryState.replayIntegration).not.toHaveBeenCalled();
      expect(sentryState.init).toHaveBeenCalledTimes(1);
      expect(sentryState.init).toHaveBeenCalledWith({
        dsn: 'https://public@example.com/1',
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
      });

      window.history.replaceState(null, '', '/setup#claim=0123456789ABCDEFGHJKMNPQRSTVWXYZ');
      window.dispatchEvent(new HashChangeEvent('hashchange'));

      expect(window.location.hash).toBe('');
      expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
      expect(sentryState.replayIntegration).not.toHaveBeenCalled();
    } finally {
      for (const listener of added) window.removeEventListener('hashchange', listener);
    }
  });

  it('disables Sentry Replay on other pages in claim mode and on /setup even outside claim mode', async () => {
    sentryState.enabled = true;
    window[RUNTIME_CONFIG_WINDOW_KEY] = {
      ...NETWORK_RUNTIME_DEFAULTS,
      storeMode: 'single_seller',
      sentryDsn: 'https://public@example.com/1',
      sentryReplaysSessionSampleRate: 0.5,
      sentryReplaysOnErrorSampleRate: 1,
    };
    window[STORE_STATE_WINDOW_KEY] = {
      kind: 'claimed',
      seller: 'y'.repeat(52),
      source: 'claim',
      claimMode: true,
    };
    window.history.replaceState(null, '', '/');

    await import('./instrumentation-client');

    expect(sentryState.replayIntegration).not.toHaveBeenCalled();
    expect(sentryState.init).toHaveBeenCalledWith({
      dsn: 'https://public@example.com/1',
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
    });

    vi.resetModules();
    resetRuntimeConfigForTests();
    sentryState.init.mockReset();
    sentryState.replayIntegration.mockClear();
    window[RUNTIME_CONFIG_WINDOW_KEY] = {
      ...NETWORK_RUNTIME_DEFAULTS,
      sentryDsn: 'https://public@example.com/1',
      sentryReplaysSessionSampleRate: 0.5,
      sentryReplaysOnErrorSampleRate: 1,
    };
    delete window[STORE_STATE_WINDOW_KEY];
    window.history.replaceState(null, '', '/setup');

    await import('./instrumentation-client');

    expect(sentryState.replayIntegration).not.toHaveBeenCalled();
    expect(sentryState.init).toHaveBeenCalledWith({
      dsn: 'https://public@example.com/1',
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
    });
  });

  it('keeps Sentry Replay enabled outside claim mode and outside /setup', async () => {
    sentryState.enabled = true;
    window[RUNTIME_CONFIG_WINDOW_KEY] = {
      ...NETWORK_RUNTIME_DEFAULTS,
      sentryDsn: 'https://public@example.com/1',
      sentryReplaysSessionSampleRate: 0.25,
      sentryReplaysOnErrorSampleRate: 0.75,
    };
    window.history.replaceState(null, '', '/marketplace');

    await import('./instrumentation-client');

    expect(sentryState.replayIntegration).toHaveBeenCalledTimes(1);
    expect(sentryState.init).toHaveBeenCalledWith({
      dsn: 'https://public@example.com/1',
      replaysSessionSampleRate: 0.25,
      replaysOnErrorSampleRate: 0.75,
      integrations: [
        {
          name: 'Replay',
          options: {
            maskAllText: true,
            blockAllMedia: true,
            maskAllInputs: true,
            networkCaptureBodies: false,
          },
        },
      ],
    });
  });
});
