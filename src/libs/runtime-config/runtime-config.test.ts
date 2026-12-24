import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  escapeForInlineScript,
  getCdnUrlIfConfigured,
  getClientRegionHeader,
  getCommerceAdapterMode,
  getCommercePollIntervalMs,
  getEuFenceEnabled,
  getLocksUrl,
  getMarketplaceNexusUrlIfConfigured,
  getMarketplaceServiceUrl,
  getMarketplaceUrl,
  getNexusUrlIfConfigured,
  getPassportOrigin,
  getPassportPrivEncryptionKeysEnabled,
  getPassportSignInEnabled,
  getPaykitSetupUrl,
  getPrivEncryptionKeysEnabled,
  getPrivEncryptionKeysHomeservers,
  getRegionPolicy,
  getRuntimeConfig,
  getSentryDsn,
  getSentryEnvironment,
  getSentryReplaysOnErrorSampleRate,
  getSentryReplaysSessionSampleRate,
  getSentrySampleRate,
  getSentryTracesSampleRate,
  getStoreSyncEnabled,
  getUsdtPaymentsEnabled,
  readClientConfig,
  readServerConfig,
  resetRuntimeConfigForTests,
  RUNTIME_CONFIG_WINDOW_KEY,
  serializeRuntimeConfig,
  warnIfModerationDisabled,
} from './runtime-config';
import {
  APP_RUNTIME_DEFAULTS,
  NETWORK_RUNTIME_DEFAULTS,
  PUBKY_RUNTIME_ENV_NAMES,
  type RuntimeConfig,
  SENTRY_RUNTIME_DEFAULTS,
} from './runtime-config.schema';

const RUNTIME_ENV_VALUES: Partial<Record<keyof RuntimeConfig, string>> = {
  nexusUrl: 'https://nexus.runtime.example.com',
  cdnUrl: 'https://nexus.runtime.example.com/static',
  homeserver: 'runtime-homeserver-key',
  homeserverUrl: 'https://homeserver.runtime.example.com',
  homegateUrl: 'https://homegate.runtime.example.com',
  defaultHttpRelay: 'https://relay.runtime.example.com/inbox',
  pkarrRelays: '["https://pkarr.runtime.example.com"]',
  testnet: 'false',
  deployEnv: 'production',
  sentryDsn: 'https://abc123@o123.ingest.runtime.example.com/456',
  sentryEnvironment: 'staging',
  sentrySampleRate: '0.2',
  sentryTracesSampleRate: '0.5',
  sentryReplaysSessionSampleRate: '0.25',
  sentryReplaysOnErrorSampleRate: '1',
  exchangeRateApi: 'https://rates.runtime.example.com/btc',
  marketplaceUrl: 'https://marketplace.runtime.example.com',
  locksUrl: 'https://locks.runtime.example.com',
  paykitSetupUrl: 'https://paykit.runtime.example.com/setup',
  commerceAdapterMode: 'locks-paykit',
  commercePollIntervalMs: '1500',
};

function setAllRuntimeEnv(): void {
  for (const key of Object.keys(RUNTIME_ENV_VALUES) as (keyof RuntimeConfig)[]) {
    process.env[PUBKY_RUNTIME_ENV_NAMES[key]] = RUNTIME_ENV_VALUES[key];
  }
}

/** Set only the REQUIRED network tier, leaving the optional Sentry tier unset. */
function setNetworkRuntimeEnv(): void {
  for (const key of Object.keys(NETWORK_RUNTIME_DEFAULTS) as (keyof RuntimeConfig)[]) {
    process.env[PUBKY_RUNTIME_ENV_NAMES[key]] = RUNTIME_ENV_VALUES[key];
  }
}

function clearAllRuntimeEnv(): void {
  for (const name of Object.values(PUBKY_RUNTIME_ENV_NAMES)) {
    delete process.env[name];
  }
}

describe('escapeForInlineScript', () => {
  it('escapes < (covers </script>) and the JS line separators', () => {
    const input = JSON.stringify({ a: '</script><b>', sep: '\u2028\u2029' });
    const output = escapeForInlineScript(input);

    expect(output).not.toContain('</script>');
    expect(output).not.toContain('<');
    expect(output).toContain('\\u003c');
    expect(output).toContain('\\u2028');
    expect(output).toContain('\\u2029');
  });

  it('preserves quotes, ampersands, and arrays', () => {
    const input = JSON.stringify({ url: 'https://x.example.com/?a=1&b=2', list: ['one', 'two'] });
    const output = escapeForInlineScript(input);

    // No < to escape; & and quotes are left intact and remain valid JSON/JS.
    expect(output).toBe(input);
    expect(JSON.parse(output)).toEqual({ url: 'https://x.example.com/?a=1&b=2', list: ['one', 'two'] });
  });
});

describe('runtime-config resolver', () => {
  beforeEach(() => {
    resetRuntimeConfigForTests();
    clearAllRuntimeEnv();
    delete window[RUNTIME_CONFIG_WINDOW_KEY];
  });

  afterEach(() => {
    resetRuntimeConfigForTests();
    clearAllRuntimeEnv();
    delete window[RUNTIME_CONFIG_WINDOW_KEY];
    vi.unstubAllEnvs();
  });

  /** Simulate a deployed (required) runtime: NODE_ENV=production and not under Vitest. */
  function simulateDeployedEnv(): void {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
  }

  describe('server', () => {
    it.each(['', '/shop'])('refuses forced embedding at the incompatible mount %s', (basePath) => {
      vi.stubEnv('NEXT_PUBLIC_BASE_PATH', basePath);
      vi.stubEnv('PUBKY_RUNTIME_EMBEDDED', 'true');
      expect(() => readServerConfig()).toThrow('NEXT_PUBLIC_BASE_PATH=/shop-embed');
    });
    it('rejects injected embedding config that disagrees with the client build mount', () => {
      vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/shop');
      window[RUNTIME_CONFIG_WINDOW_KEY] = { ...readServerConfig(), embedded: true };
      expect(() => readClientConfig()).toThrow('NEXT_PUBLIC_BASE_PATH=/shop-embed');
    });
    it('accepts the supported forced-embedded mount', () => {
      vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/shop-embed');
      vi.stubEnv('PUBKY_RUNTIME_EMBEDDED', 'true');
      expect(readServerConfig().embedded).toBe(true);
    });

    describe('store mode', () => {
      const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';

      it('reads the store seller', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        vi.stubEnv('PUBKY_RUNTIME_STORE_SELLER', STORE_SELLER);
        expect(readServerConfig().storeSeller).toBe(STORE_SELLER);
      });
      it('refuses a build that links out to the social app', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', 'https://pubky.app');
        vi.stubEnv('PUBKY_RUNTIME_STORE_SELLER', STORE_SELLER);
        expect(() => readServerConfig()).toThrow('requires a build without NEXT_PUBLIC_SOCIAL_HOST');
      });
      it('refuses an injected store seller in a build that links out to the social app', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        const injected = { ...readServerConfig(), storeSeller: STORE_SELLER };
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', 'https://pubky.app');
        window[RUNTIME_CONFIG_WINDOW_KEY] = injected;
        expect(() => readClientConfig()).toThrow('requires a build without NEXT_PUBLIC_SOCIAL_HOST');
      });
      it('refuses store mode in the embedded build', () => {
        vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/shop-embed');
        vi.stubEnv('PUBKY_RUNTIME_EMBEDDED', 'true');
        vi.stubEnv('PUBKY_RUNTIME_STORE_SELLER', STORE_SELLER);
        expect(() => readServerConfig()).toThrow('PUBKY_RUNTIME_STORE_SELLER');
      });
      it('keeps the social host allowed outside store mode', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', 'https://pubky.app');
        expect(readServerConfig().storeSeller).toBeUndefined();
      });
      it('refuses claim mode in a build that links out to the social app', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', 'https://pubky.app');
        vi.stubEnv('PUBKY_RUNTIME_STORE_MODE', 'single_seller');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_GRANT_SESSION_ENABLED', 'true');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_URL', 'https://marketplace.example.com');
        expect(() => readServerConfig()).toThrow('requires a build without NEXT_PUBLIC_SOCIAL_HOST');
      });
      it('refuses claim mode on a Vercel build', () => {
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        vi.stubEnv('VERCEL', '1');
        vi.stubEnv('PUBKY_RUNTIME_STORE_MODE', 'single_seller');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_GRANT_SESSION_ENABLED', 'true');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_URL', 'https://marketplace.example.com');
        expect(() => readServerConfig()).toThrow('cannot run on a Vercel build');
      });
      it('starts a deployed pinned store with no index URL and builds none from its config', () => {
        simulateDeployedEnv();
        setNetworkRuntimeEnv();
        delete process.env.PUBKY_RUNTIME_NEXUS_URL;
        delete process.env.PUBKY_RUNTIME_CDN_URL;
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        vi.stubEnv('PUBKY_RUNTIME_STORE_SELLER', STORE_SELLER);
        window[RUNTIME_CONFIG_WINDOW_KEY] = JSON.parse(JSON.stringify(readServerConfig()));
        expect(getRuntimeConfig().storeSeller).toBe(STORE_SELLER);
        expect(getNexusUrlIfConfigured()).toBeUndefined();
        expect(getCdnUrlIfConfigured()).toBeUndefined();
        expect(getMarketplaceNexusUrlIfConfigured()).toBeUndefined();
      });
      it('starts a deployed claim-mode single_seller store with no index URL in NODE_ENV=production', () => {
        simulateDeployedEnv();
        setNetworkRuntimeEnv();
        delete process.env.PUBKY_RUNTIME_NEXUS_URL;
        delete process.env.PUBKY_RUNTIME_CDN_URL;
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        vi.stubEnv('PUBKY_RUNTIME_STORE_MODE', 'single_seller');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_GRANT_SESSION_ENABLED', 'true');
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_URL', 'https://marketplace.example.com');
        window[RUNTIME_CONFIG_WINDOW_KEY] = JSON.parse(JSON.stringify(readServerConfig()));
        expect(getRuntimeConfig().storeMode).toBe('single_seller');
        expect(getRuntimeConfig().storeSeller).toBeUndefined();
        expect(getNexusUrlIfConfigured()).toBeUndefined();
        expect(getCdnUrlIfConfigured()).toBeUndefined();
        expect(getMarketplaceNexusUrlIfConfigured()).toBeUndefined();
      });
      it('ignores the index URLs a store sets, also in the injected config', () => {
        setAllRuntimeEnv();
        vi.stubEnv('PUBKY_RUNTIME_MARKETPLACE_NEXUS_URL', 'https://marketplace-nexus.runtime.example.com');
        vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
        vi.stubEnv('PUBKY_RUNTIME_STORE_SELLER', STORE_SELLER);
        expect(getNexusUrlIfConfigured()).toBeUndefined();
        expect(getMarketplaceNexusUrlIfConfigured()).toBeUndefined();
        expect(serializeRuntimeConfig()).not.toContain('nexus.runtime.example.com');
      });
      it('refuses a deployed full Market without the Nexus or CDN URL', () => {
        simulateDeployedEnv();
        setNetworkRuntimeEnv();
        delete process.env.PUBKY_RUNTIME_NEXUS_URL;
        expect(() => readServerConfig()).toThrow('Runtime config is incomplete or invalid');

        resetRuntimeConfigForTests();
        setNetworkRuntimeEnv();
        delete process.env.PUBKY_RUNTIME_CDN_URL;
        expect(() => readServerConfig()).toThrow('Runtime config is incomplete or invalid');
      });
    });

    it('parses PUBKY_RUNTIME_* when present', () => {
      setAllRuntimeEnv();
      const config = readServerConfig();
      expect(config.nexusUrl).toBe('https://nexus.runtime.example.com');
      expect(config.pkarrRelays).toEqual(['https://pkarr.runtime.example.com']);
      expect(config.testnet).toBe(false);
      expect(config.sentryDsn).toBe('https://abc123@o123.ingest.runtime.example.com/456');
      expect(config.sentryEnvironment).toBe('staging');
      expect(config.sentrySampleRate).toBe(0.2);
      expect(config.sentryTracesSampleRate).toBe(0.5);
      expect(getMarketplaceUrl()).toBe('https://marketplace.runtime.example.com');
      expect(getLocksUrl()).toBe('https://locks.runtime.example.com');
      expect(getPaykitSetupUrl()).toBe('https://paykit.runtime.example.com/setup');
      expect(getCommerceAdapterMode()).toBe('locks-paykit');
      expect(getCommercePollIntervalMs()).toBe(1_500);
    });

    it('uses the server service URL with the marketplace URL as fallback', () => {
      vi.stubEnv('MARKETPLACE_SERVICE_URL', 'http://marketplace-service:8080');
      expect(getMarketplaceServiceUrl()).toBe('http://marketplace-service:8080');
      vi.stubEnv('MARKETPLACE_SERVICE_URL', '');
      expect(getMarketplaceServiceUrl()).toBe(APP_RUNTIME_DEFAULTS.marketplaceUrl);
    });

    it('parses without the optional Sentry tier (disabled DSN, defaulted rates)', () => {
      setNetworkRuntimeEnv();
      const config = readServerConfig();
      expect(config.sentryDsn).toBeUndefined();
      expect(config.sentryEnvironment).toBeUndefined();
      expect(config.sentrySampleRate).toBeUndefined();
      expect(config.sentryTracesSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryTracesSampleRate);
      expect(config.sentryReplaysSessionSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysSessionSampleRate);
      expect(config.sentryReplaysOnErrorSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysOnErrorSampleRate);
    });

    it('strict-parses PUBKY_RUNTIME_* in deployed/required mode', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      const config = readServerConfig();
      expect(config.nexusUrl).toBe('https://nexus.runtime.example.com');
      expect(config.sentryEnvironment).toBe('staging');
      expect(config.sentrySampleRate).toBe(0.2);
    });

    it.each(['-0.1', '1.1', 'NaN', 'nope'])('rejects an invalid error sample rate: %s', (rate) => {
      setAllRuntimeEnv();
      process.env[PUBKY_RUNTIME_ENV_NAMES.sentrySampleRate] = rate;
      expect(() => readServerConfig()).toThrow();
    });

    it.each(['0', '1'])('preserves the error sample rate boundary %s through server-to-browser injection', (rate) => {
      setAllRuntimeEnv();
      process.env[PUBKY_RUNTIME_ENV_NAMES.sentrySampleRate] = rate;
      const server = readServerConfig();
      window[RUNTIME_CONFIG_WINDOW_KEY] = JSON.parse(JSON.stringify(server));
      expect(getSentrySampleRate()).toBe(Number(rate));
      expect(serializeRuntimeConfig()).toContain(`"sentrySampleRate":${rate}`);
    });

    it('throws on partial PUBKY_RUNTIME_* config in deployed/required mode', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.testnet];
      expect(() => readServerConfig()).toThrow(/Runtime config is incomplete or invalid/);
      expect(() => readServerConfig()).toThrow(/required PUBKY_RUNTIME_\* network variables/);
    });

    it('allows optional runtime tiers without forcing the required network tier in dev/test', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.sentryDsn] = RUNTIME_ENV_VALUES.sentryDsn;
      process.env[PUBKY_RUNTIME_ENV_NAMES.siteName] = 'Runtime Site';
      const config = readServerConfig();

      expect(config.nexusUrl).toBe(NETWORK_RUNTIME_DEFAULTS.nexusUrl);
      expect(config.sentryDsn).toBe(RUNTIME_ENV_VALUES.sentryDsn);
      expect(config.siteName).toBe('Runtime Site');
    });

    it('resolves staging defaults when nothing is set in dev/test', () => {
      // No PUBKY_RUNTIME_* set (cleared in beforeEach); not required under Vitest -> staging defaults.
      const config = readServerConfig();
      expect(config.nexusUrl).toBe(NETWORK_RUNTIME_DEFAULTS.nexusUrl);
      // The staging default, spelled out:
      expect(config.nexusUrl).toBe('https://nexus.staging.pubky.app');
      expect(config.testnet).toBe(NETWORK_RUNTIME_DEFAULTS.testnet);
    });

    it('layers partial PUBKY_RUNTIME_* over staging defaults in dev/test', () => {
      // Partial overrides (e.g. `.env.local` pointing only nexus at localhost) never throw
      // outside deployed/required mode; unset values keep their staging defaults.
      process.env[PUBKY_RUNTIME_ENV_NAMES.nexusUrl] = 'http://localhost:8080';
      const config = readServerConfig();
      expect(config.nexusUrl).toBe('http://localhost:8080');
      expect(config.cdnUrl).toBe(NETWORK_RUNTIME_DEFAULTS.cdnUrl);
      expect(config.testnet).toBe(NETWORK_RUNTIME_DEFAULTS.testnet);
    });

    it('routes marketplace Nexus reads through the override and falls back to nexusUrl when unset', () => {
      setAllRuntimeEnv();
      expect(getMarketplaceNexusUrlIfConfigured()).toBe('https://nexus.runtime.example.com');

      // Set: ONLY the marketplace accessor changes; the main nexusUrl is untouched.
      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceNexusUrl] = 'https://marketplace-nexus.runtime.example.com';
      expect(getMarketplaceNexusUrlIfConfigured()).toBe('https://marketplace-nexus.runtime.example.com');
      expect(getRuntimeConfig().nexusUrl).toBe('https://nexus.runtime.example.com');
    });

    it('points Pubky Passport at the deployment that signs users up on this environment', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.deployEnv] = 'production';
      expect(getPassportOrigin()).toBe('https://passport.pubky.app');

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.deployEnv] = 'staging';
      expect(getPassportOrigin()).toBe('https://passport.staging.pubky.app');
    });

    it('reduces a Passport override to its exact origin', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = 'https://passport.example.com/authorize?x=1';
      expect(getPassportOrigin()).toBe('https://passport.example.com');
    });

    it('offers Passport by default and lets a deploy switch it off at runtime', () => {
      expect(getPassportSignInEnabled()).toBe(true);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportSignIn] = 'false';
      expect(getPassportSignInEnabled()).toBe(false);
    });

    it('offers Passport in a pinned or claim-mode store only when the store names its Passport', () => {
      vi.stubEnv('NEXT_PUBLIC_SOCIAL_HOST', '');
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.storeSeller, 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u');
      expect(getPassportSignInEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.passportUrl, 'https://passport.example.com');
      expect(getPassportSignInEnabled()).toBe(true);

      resetRuntimeConfigForTests();
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.passportSignIn, 'false');
      expect(getPassportSignInEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.storeSeller];
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl];
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.passportSignIn];
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.storeMode, 'single_seller');
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled, 'true');
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl, 'https://marketplace.example.com');
      expect(getPassportSignInEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      vi.stubEnv(PUBKY_RUNTIME_ENV_NAMES.passportUrl, 'https://passport.example.com');
      expect(getPassportSignInEnabled()).toBe(true);
    });

    it('keeps USDT payments off by default and takes the PUBKY_RUNTIME_USDT_PAYMENTS_ENABLED switch', () => {
      expect(PUBKY_RUNTIME_ENV_NAMES.usdtPaymentsEnabled).toBe('PUBKY_RUNTIME_USDT_PAYMENTS_ENABLED');
      expect(getUsdtPaymentsEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.usdtPaymentsEnabled] = 'true';
      expect(getUsdtPaymentsEnabled()).toBe(true);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.usdtPaymentsEnabled] = 'false';
      expect(getUsdtPaymentsEnabled()).toBe(false);
    });

    it('fails loudly on a malformed USDT payments switch', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.usdtPaymentsEnabled] = 'yes please';
      expect(() => readServerConfig()).toThrow();
    });

    it('strict deployed parse succeeds with the USDT switch unset and resolves it off', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      expect(readServerConfig().usdtPaymentsEnabled).toBe(false);
    });

    it('keeps the Shopify product sync off by default and takes the PUBKY_RUNTIME_STORE_SYNC_ENABLED switch', () => {
      expect(PUBKY_RUNTIME_ENV_NAMES.storeSyncEnabled).toBe('PUBKY_RUNTIME_STORE_SYNC_ENABLED');
      expect(getStoreSyncEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.storeSyncEnabled] = 'true';
      expect(getStoreSyncEnabled()).toBe(true);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.storeSyncEnabled] = 'false';
      expect(getStoreSyncEnabled()).toBe(false);
    });

    it('fails loudly on a malformed store sync switch', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.storeSyncEnabled] = 'maybe';
      expect(() => readServerConfig()).toThrow();
    });

    it('strict deployed parse succeeds with the store sync switch unset and resolves it off', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      expect(readServerConfig().storeSyncEnabled).toBe(false);
    });

    it('keeps the EU fence and the digital hold off by default, each on its own switch', () => {
      expect(PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled).toBe('PUBKY_RUNTIME_EU_FENCE_ENABLED');
      expect(PUBKY_RUNTIME_ENV_NAMES.digitalRegionBlockEnabled).toBe('PUBKY_RUNTIME_DIGITAL_REGION_BLOCK_ENABLED');
      expect(getEuFenceEnabled()).toBe(false);
      expect(getRegionPolicy().digitalHoldActive).toBe(false);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.digitalRegionBlockEnabled] = 'true';
      expect(getRegionPolicy().digitalHoldActive).toBe(true);
      expect(getEuFenceEnabled()).toBe(false);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'true';
      expect(getEuFenceEnabled()).toBe(true);
      expect(getRegionPolicy().digitalHoldActive).toBe(true);
    });

    it('fails loudly on a malformed region switch and resolves both off in a strict deployed parse', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'maybe';
      expect(() => readServerConfig()).toThrow();
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled];
      simulateDeployedEnv();
      setAllRuntimeEnv();
      expect(readServerConfig().euFenceEnabled).toBe(false);
      expect(readServerConfig().digitalRegionBlockEnabled).toBe(false);
    });

    describe('region modes', () => {
      const setModes = (value: string | undefined) => {
        resetRuntimeConfigForTests();
        if (value === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.regionModes];
        else process.env[PUBKY_RUNTIME_ENV_NAMES.regionModes] = value;
      };

      it('names the settings after the service ones', () => {
        expect(PUBKY_RUNTIME_ENV_NAMES.regionModes).toBe('PUBKY_RUNTIME_REGION_MODES');
        expect(PUBKY_RUNTIME_ENV_NAMES.clientRegionHeader).toBe('PUBKY_RUNTIME_CLIENT_REGION_HEADER');
      });

      it('leaves every region open while the setting and both flags are unset', () => {
        expect(readServerConfig().regionModes).toBeUndefined();
        const policy = getRegionPolicy();
        expect(policy.allOpen).toBe(true);
        expect(policy.usesClientRegion).toBe(false);
      });

      it('derives the EU and GB as nuanced from the older flags while the setting is unset', () => {
        process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'true';
        const policy = getRegionPolicy();
        expect(policy.modeOf('DE')).toBe('nuanced');
        expect(policy.modeOf('GB')).toBe('nuanced');
        expect(policy.modeOf('US')).toBe('open');
        expect(policy).toMatchObject({ fenceActive: true, digitalHoldActive: false, hasBlocked: false });
      });

      it('lets the setting win over the older flags', () => {
        process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'true';
        process.env[PUBKY_RUNTIME_ENV_NAMES.digitalRegionBlockEnabled] = 'true';
        setModes('EU=blocked,GB=blocked,US=blocked');
        const policy = getRegionPolicy();
        expect(policy.modeOf('DE')).toBe('blocked');
        expect(policy.modeOf('US')).toBe('blocked');
        expect(policy.hasNuanced).toBe(false);
        expect(getEuFenceEnabled()).toBe(false);
        expect(getRegionPolicy().digitalHoldActive).toBe(false);
      });

      it('opens everything with none, even with the older flags on', () => {
        process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'true';
        setModes('none');
        expect(getRegionPolicy().allOpen).toBe(true);
      });

      it('resolves the canonical spelling and treats a blank value as unset', () => {
        setModes(' eu = Blocked ,us=BLOCKED ');
        expect(readServerConfig().regionModes).toBe('EU=blocked,US=blocked');
        setModes('   ');
        expect(readServerConfig().regionModes).toBeUndefined();
      });

      it('memoizes the policy per resolved config', () => {
        setModes('US=blocked');
        const first = getRegionPolicy();
        expect(getRegionPolicy()).toBe(first);
        setModes('US=open');
        expect(getRegionPolicy()).not.toBe(first);
      });

      it.each(['EU', 'EU=closed', 'USA=blocked', 'UK=blocked', 'EU=blocked,', 'none,US=blocked'])(
        'fails loudly on the malformed value %j',
        (value) => {
          setModes(value);
          expect(() => readServerConfig()).toThrow();
        },
      );

      it('fails the strict deployed parse on a malformed value and accepts a good one', () => {
        simulateDeployedEnv();
        setAllRuntimeEnv();
        process.env[PUBKY_RUNTIME_ENV_NAMES.regionModes] = 'EU=blocked';
        expect(readServerConfig().regionModes).toBe('EU=blocked');
        process.env[PUBKY_RUNTIME_ENV_NAMES.regionModes] = 'EU=nope';
        expect(() => readServerConfig()).toThrow();
      });

      it('rejects a malformed injected value in the browser config', () => {
        const injected = { ...JSON.parse(JSON.stringify(readServerConfig())), regionModes: 'EU=nope' };
        window[RUNTIME_CONFIG_WINDOW_KEY] = injected;
        expect(() => readClientConfig()).toThrow();
      });

      it('carries the setting to the browser through the injected config', () => {
        setModes('EU=blocked,US=blocked');
        const script = serializeRuntimeConfig();
        const injected: unknown = JSON.parse(script.slice(script.indexOf('(') + 1, script.lastIndexOf(')')));
        resetRuntimeConfigForTests();
        window[RUNTIME_CONFIG_WINDOW_KEY] = injected;
        expect(getRegionPolicy().modeOf('DE')).toBe('blocked');
      });

      it('reads the visitor country from x-client-region unless the deploy names another header', () => {
        expect(APP_RUNTIME_DEFAULTS.clientRegionHeader).toBe('x-client-region');
        expect(getClientRegionHeader()).toBe('x-client-region');
        resetRuntimeConfigForTests();
        process.env[PUBKY_RUNTIME_ENV_NAMES.clientRegionHeader] = ' X-Vercel-IP-Country ';
        expect(getClientRegionHeader()).toBe('x-vercel-ip-country');
      });

      it.each(['x client region', 'x_client_region', '-x', 'x-', 'x--y', 'x:y'])(
        'rejects the header name %j',
        (value) => {
          resetRuntimeConfigForTests();
          process.env[PUBKY_RUNTIME_ENV_NAMES.clientRegionHeader] = value;
          expect(() => readServerConfig()).toThrow();
        },
      );
    });

    it('does not request scoped encryption keys unless the deploy opts in', () => {
      expect(getPrivEncryptionKeysEnabled()).toBe(false);
      expect(getPassportPrivEncryptionKeysEnabled()).toBe(false);
      expect(getPrivEncryptionKeysHomeservers()).toEqual([]);

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.privEncryptionKeys] = 'true';
      process.env[PUBKY_RUNTIME_ENV_NAMES.privEncryptionKeysHomeservers] = JSON.stringify(['y'.repeat(52)]);
      expect(getPrivEncryptionKeysEnabled()).toBe(true);
      expect(getPassportPrivEncryptionKeysEnabled()).toBe(false);
      expect(getPrivEncryptionKeysHomeservers()).toEqual(['y'.repeat(52)]);

      resetRuntimeConfigForTests();
      delete process.env[PUBKY_RUNTIME_ENV_NAMES.privEncryptionKeys];
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportPrivEncryptionKeys] = 'true';
      expect(getPrivEncryptionKeysEnabled()).toBe(false);
      expect(getPassportPrivEncryptionKeysEnabled()).toBe(true);
    });

    it('rejects a scoped-keys homeserver list that is not a JSON array of non-empty strings', () => {
      for (const value of ['not json', '{"a":1}', '[1]', '[""]']) {
        resetRuntimeConfigForTests();
        process.env[PUBKY_RUNTIME_ENV_NAMES.privEncryptionKeysHomeservers] = value;
        expect(() => readServerConfig(), value).toThrow();
      }
    });

    describe('marketplace trusted attestors', () => {
      const ATTESTOR = 'wj3drgzdpnf54rxf5d8qd3dqne14j8umgczgrdp95w77zuxmxfu9';

      it('defaults to no runtime entries', () => {
        expect(readServerConfig().marketplaceTrustedAttestors).toEqual([]);
        simulateDeployedEnv();
        setAllRuntimeEnv();
        expect(readServerConfig().marketplaceTrustedAttestors).toEqual([]);
      });

      it('parses a JSON array of entries in the strict deployed parse', () => {
        simulateDeployedEnv();
        setAllRuntimeEnv();
        const entries = [
          { pubky: ATTESTOR, label: 'Pubky Market', validFrom: '2026-10-12', validUntil: '2026-12-01T09:30:00+01:00' },
          { pubky: 'y'.repeat(52), label: 'Second operator', validFrom: '2026-08-21T00:00:00Z' },
        ];
        process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors] = JSON.stringify(entries);

        expect(readServerConfig().marketplaceTrustedAttestors).toEqual(entries);
        expect(PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors).toBe('PUBKY_RUNTIME_MARKETPLACE_TRUSTED_ATTESTORS');
      });

      it('treats a blank value as no runtime entries', () => {
        process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors] = '   ';
        expect(readServerConfig().marketplaceTrustedAttestors).toEqual([]);
      });

      it.each([
        ['not JSON', 'not json'],
        ['an object instead of an array', JSON.stringify({ pubky: ATTESTOR, label: 'x', validFrom: '2026-10-12' })],
        ['a bare pubky string', JSON.stringify([ATTESTOR])],
        [
          'a pubky that is not z-base-32',
          JSON.stringify([{ pubky: 'l'.repeat(52), label: 'x', validFrom: '2026-10-12' }]),
        ],
        ['a missing label', JSON.stringify([{ pubky: ATTESTOR, validFrom: '2026-10-12' }])],
        ['a blank label', JSON.stringify([{ pubky: ATTESTOR, label: ' ', validFrom: '2026-10-12' }])],
        ['a missing validFrom', JSON.stringify([{ pubky: ATTESTOR, label: 'x' }])],
        ['a date that is not ISO', JSON.stringify([{ pubky: ATTESTOR, label: 'x', validFrom: '12/10/2026' }])],
        [
          'a datetime without an offset',
          JSON.stringify([{ pubky: ATTESTOR, label: 'x', validFrom: '2026-10-12T00:00:00' }]),
        ],
        [
          'a misspelt window key',
          JSON.stringify([{ pubky: ATTESTOR, label: 'x', validFrom: '2026-10-12', valid_until: '2026-11-01' }]),
        ],
        [
          'validUntil equal to validFrom',
          JSON.stringify([
            { pubky: ATTESTOR, label: 'x', validFrom: '2026-10-12', validUntil: '2026-10-12T00:00:00Z' },
          ]),
        ],
        [
          'validUntil before validFrom',
          JSON.stringify([{ pubky: ATTESTOR, label: 'x', validFrom: '2026-10-12', validUntil: '2026-10-01' }]),
        ],
      ])('fails loudly on %s', (_case, value) => {
        process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors] = value;
        expect(() => readServerConfig()).toThrow();

        resetRuntimeConfigForTests();
        simulateDeployedEnv();
        setAllRuntimeEnv();
        expect(() => readServerConfig()).toThrow(/Runtime config is incomplete or invalid/);
      });

      it('round-trips through the injected browser config', () => {
        const entry = { pubky: ATTESTOR, label: 'Pubky Market', validFrom: '2026-10-12' };
        window[RUNTIME_CONFIG_WINDOW_KEY] = { ...NETWORK_RUNTIME_DEFAULTS, marketplaceTrustedAttestors: [entry] };
        expect(readClientConfig().marketplaceTrustedAttestors).toEqual([entry]);

        window[RUNTIME_CONFIG_WINDOW_KEY] = {
          ...NETWORK_RUNTIME_DEFAULTS,
          marketplaceTrustedAttestors: [{ ...entry, validUntil: '2026-10-01' }],
        };
        expect(() => readClientConfig()).toThrow();
      });
    });

    it('strict deployed parse succeeds with the scoped-keys values unset', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      const config = readServerConfig();
      expect(config.privEncryptionKeys).toBe(false);
      expect(config.passportPrivEncryptionKeys).toBe(false);
      expect(config.privEncryptionKeysHomeservers).toEqual([]);
    });

    it('ships the scoped-keys gate closed: the shipped defaults, dev and every deployed environment', () => {
      expect(APP_RUNTIME_DEFAULTS.privEncryptionKeys).toBe(false);
      expect(APP_RUNTIME_DEFAULTS.passportPrivEncryptionKeys).toBe(false);
      expect(APP_RUNTIME_DEFAULTS.privEncryptionKeysHomeservers).toEqual([]);

      expect(readServerConfig().privEncryptionKeys).toBe(false);
      expect(readServerConfig().passportPrivEncryptionKeys).toBe(false);
      expect(readServerConfig().privEncryptionKeysHomeservers).toEqual([]);
      expect(getPrivEncryptionKeysEnabled()).toBe(false);
      expect(getPrivEncryptionKeysHomeservers()).toEqual([]);

      for (const deployEnv of ['production', 'staging']) {
        resetRuntimeConfigForTests();
        clearAllRuntimeEnv();
        simulateDeployedEnv();
        setAllRuntimeEnv();
        process.env[PUBKY_RUNTIME_ENV_NAMES.deployEnv] = deployEnv;
        const config = readServerConfig();
        expect(config.privEncryptionKeys, deployEnv).toBe(false);
        expect(config.passportPrivEncryptionKeys, deployEnv).toBe(false);
        expect(config.privEncryptionKeysHomeservers, deployEnv).toEqual([]);
      }
    });

    it('a deployed container takes only an https:// Passport override', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      for (const value of ['http://passport.example.com', 'http://localhost:3000', 'ftp://passport.example.com']) {
        resetRuntimeConfigForTests();
        process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = value;
        expect(() => readServerConfig()).toThrow(/Runtime config is incomplete or invalid/);
      }
      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = 'https://passport.example.com';
      expect(readServerConfig().passportUrl).toBe('https://passport.example.com');
    });

    it('local development also takes a plain-HTTP localhost Passport, and nothing else over HTTP', () => {
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = 'http://localhost:3000';
      expect(getPassportOrigin()).toBe('http://localhost:3000');

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = 'http://127.0.0.1:3000';
      expect(getPassportOrigin()).toBe('http://127.0.0.1:3000');

      resetRuntimeConfigForTests();
      process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = 'http://passport.example.com';
      expect(() => readServerConfig()).toThrow();
    });

    it('strict deployed parse succeeds with the Passport values unset', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      const config = readServerConfig();
      expect(config.passportSignIn).toBe(true);
      expect(config.passportUrl).toBeUndefined();
    });

    it('strict deployed parse succeeds with the marketplace Nexus override genuinely unset', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      expect(readServerConfig().marketplaceNexusUrl).toBeUndefined();
    });

    it('throws when required and no PUBKY_RUNTIME_* present', () => {
      simulateDeployedEnv();
      expect(() => readServerConfig()).toThrow(/Runtime config is incomplete or invalid/);
    });

    it('does not throw during the production build phase', () => {
      simulateDeployedEnv();
      vi.stubEnv('NEXT_PHASE', 'phase-production-build');
      expect(() => readServerConfig()).not.toThrow();
    });

    it('fails a Vercel build that is missing PUBKY_RUNTIME_* instead of prerendering staging defaults', () => {
      simulateDeployedEnv();
      vi.stubEnv('NEXT_PHASE', 'phase-production-build');
      vi.stubEnv('VERCEL', '1');
      expect(() => readServerConfig()).toThrow(/Runtime config is incomplete or invalid/);
    });

    it('parses the deployment env strictly during a Vercel build', () => {
      simulateDeployedEnv();
      setAllRuntimeEnv();
      vi.stubEnv('NEXT_PHASE', 'phase-production-build');
      vi.stubEnv('VERCEL', '1');
      expect(readServerConfig().nexusUrl).toBe('https://nexus.runtime.example.com');
    });

    it('warns once when deployed configuration leaves moderation disabled', () => {
      simulateDeployedEnv();
      setNetworkRuntimeEnv();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const config = readServerConfig();

      expect(config.moderationId).toBeUndefined();
      warnIfModerationDisabled(config);
      warnIfModerationDisabled(config);

      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        '[runtime-config] PUBKY_RUNTIME_MODERATION_ID is unset; moderation matching and the default follow are disabled.',
      );
    });

    it('does not warn for a configured deployed moderation identity', () => {
      simulateDeployedEnv();
      setNetworkRuntimeEnv();
      process.env[PUBKY_RUNTIME_ENV_NAMES.moderationId] = 'nto4u7kkagk5hfjk4wgueemzy61nssic811hid1ty9u81uatmqzy';
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      warnIfModerationDisabled(readServerConfig());

      expect(warn).not.toHaveBeenCalled();
    });

    it('does not warn when lenient parsing supplies the staging moderation identity', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      warnIfModerationDisabled(readServerConfig());

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('client', () => {
    it('reads and validates window.__PUBKY_CONFIG__', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = {
        ...NETWORK_RUNTIME_DEFAULTS,
        nexusUrl: 'https://nexus.injected.example.com',
      };
      const config = readClientConfig();
      expect(config.nexusUrl).toBe('https://nexus.injected.example.com');
    });

    it('throws when the injected config is invalid', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = { nexusUrl: 'not-a-url' };
      expect(() => readClientConfig()).toThrow();
    });

    it('resolves staging defaults when not injected (no RootContainer needed)', () => {
      const config = readClientConfig();
      // The staging default, spelled out:
      expect(config.nexusUrl).toBe('https://nexus.staging.pubky.app');
    });

    it('throws when required and not injected', () => {
      simulateDeployedEnv();
      expect(() => readClientConfig()).toThrow(/window.__PUBKY_CONFIG__/);
    });
  });

  describe('getRuntimeConfig + serializeRuntimeConfig', () => {
    it('memoizes and serializes a freeze-wrapped assignment', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = { ...NETWORK_RUNTIME_DEFAULTS };
      const first = getRuntimeConfig();
      const second = getRuntimeConfig();
      expect(first).toBe(second);

      const serialized = serializeRuntimeConfig();
      expect(serialized.startsWith(`window.${RUNTIME_CONFIG_WINDOW_KEY}=Object.freeze(`)).toBe(true);
      expect(serialized).toContain(NETWORK_RUNTIME_DEFAULTS.nexusUrl);
    });

    it('omits unset optional Sentry values from the injected script (JSON drops undefined)', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = { ...NETWORK_RUNTIME_DEFAULTS };
      const serialized = serializeRuntimeConfig();
      expect(serialized).not.toContain('sentryDsn');
      expect(serialized).not.toContain('sentryEnvironment');
      expect(serialized).not.toContain('sentrySampleRate');
      // Defaulted rates are always present so the client never re-derives them.
      expect(serialized).toContain('sentryTracesSampleRate');
    });
  });

  describe('Sentry getters', () => {
    it('expose the injected optional tier', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = {
        ...NETWORK_RUNTIME_DEFAULTS,
        sentryDsn: 'https://abc123@o123.ingest.injected.example.com/456',
        sentryEnvironment: 'preview',
        sentrySampleRate: 0.2,
        sentryTracesSampleRate: 0.5,
        sentryReplaysSessionSampleRate: 0.25,
        sentryReplaysOnErrorSampleRate: 0.75,
      };

      expect(getSentryDsn()).toBe('https://abc123@o123.ingest.injected.example.com/456');
      expect(getSentryEnvironment()).toBe('preview');
      expect(getSentrySampleRate()).toBe(0.2);
      expect(getSentryTracesSampleRate()).toBe(0.5);
      expect(getSentryReplaysSessionSampleRate()).toBe(0.25);
      expect(getSentryReplaysOnErrorSampleRate()).toBe(0.75);
    });

    it('return undefined DSN/environment and defaulted rates when the tier is unset', () => {
      window[RUNTIME_CONFIG_WINDOW_KEY] = { ...NETWORK_RUNTIME_DEFAULTS };

      expect(getSentryDsn()).toBeUndefined();
      expect(getSentryEnvironment()).toBeUndefined();
      expect(getSentrySampleRate()).toBeUndefined();
      expect(getSentryTracesSampleRate()).toBe(SENTRY_RUNTIME_DEFAULTS.sentryTracesSampleRate);
      expect(getSentryReplaysSessionSampleRate()).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysSessionSampleRate);
      expect(getSentryReplaysOnErrorSampleRate()).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysOnErrorSampleRate);
    });
  });
});
