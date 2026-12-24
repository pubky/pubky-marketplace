import { describe, expect, it } from 'vitest';
import {
  APP_RUNTIME_DEFAULTS,
  NETWORK_RUNTIME_DEFAULTS,
  readSentryEnvironment,
  runtimeConfigValueSchema,
  runtimeEnvInputSchema,
  runtimeEnvInputSchemaWithDefaults,
  SENTRY_RUNTIME_DEFAULTS,
} from './runtime-config.schema';

const VALID_MODERATION_ID = 'euwmq57zefw5ynnkhh37b3gcmhs7g3cptdbw1doaxj1pbmzp3wro';

const VALID_ENV_INPUT = {
  nexusUrl: 'https://nexus.example.com',
  cdnUrl: 'https://nexus.example.com/static',
  homeserver: 'some-homeserver-key',
  homeserverUrl: 'https://homeserver.example.com',
  homegateUrl: 'https://homegate.example.com',
  defaultHttpRelay: 'https://relay.example.com/inbox',
  pkarrRelays: '["https://pkarr.example.com"]',
  testnet: 'true',
  deployEnv: 'production',
};

const STAGING_ENDPOINTS = {
  defaultHttpRelay: 'https://httprelay.staging.example.com/inbox',
  exchangeRateApi: 'https://rates.staging.example.com/btc',
};

const SENTRY_ENV_INPUT = {
  sentryDsn: 'https://abc123@o123.ingest.example.com/456',
  sentryEnvironment: 'staging',
  sentryTracesSampleRate: '0.5',
  sentryReplaysSessionSampleRate: '0.25',
  sentryReplaysOnErrorSampleRate: '1',
};

const APP_ENV_INPUT = {
  notificationPollIntervalMs: '1234',
  notificationPollOnStart: 'false',
  ttlPostMs: '45000',
  moderationId: VALID_MODERATION_ID,
  moderatedTags: '["spam","nudity"]',
  exchangeRateApi: 'https://rates.example.com/btc',
  marketplaceUrl: 'https://marketplace.example.com',
  locksUrl: 'https://locks.example.com',
  paykitSetupUrl: 'https://paykit.example.com/setup',
  commerceAdapterMode: 'locks-paykit',
  commercePollIntervalMs: '1500',
  plausibleDomain: 'example.com',
  plausibleScriptUrl: 'https://analytics.example.com/script.js',
  siteName: 'Example App',
  defaultUrl: 'https://app.example.com',
  pubkyRingUrl: 'https://ring.example.com',
};

describe('runtimeEnvInputSchema', () => {
  it('parses string PKARR_RELAYS and TESTNET into parsed shapes', () => {
    const parsed = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);

    expect(parsed.pkarrRelays).toEqual(['https://pkarr.example.com']);
    expect(parsed.testnet).toBe(true);
    // Output must satisfy the parsed value schema.
    expect(() => runtimeConfigValueSchema.parse(parsed)).not.toThrow();
  });

  it('throws on partial config (missing a required value)', () => {
    const { testnet: _testnet, ...partial } = VALID_ENV_INPUT;
    expect(() => runtimeEnvInputSchema.parse(partial)).toThrow();
  });

  it('throws when PUBKY_RUNTIME_ENV is missing (deploy identity is required)', () => {
    const { deployEnv: _deployEnv, ...partial } = VALID_ENV_INPUT;
    expect(() => runtimeEnvInputSchema.parse(partial)).toThrow();
  });

  it('throws on an invalid PUBKY_RUNTIME_ENV value', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, deployEnv: 'prod' })).toThrow();
  });

  it('parses both deploy identities', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).deployEnv).toBe('production');
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...STAGING_ENDPOINTS, deployEnv: 'staging' }).deployEnv,
    ).toBe('staging');
  });

  describe('staging endpoints', () => {
    const STAGING_ENV_INPUT = { ...VALID_ENV_INPUT, ...STAGING_ENDPOINTS, deployEnv: 'staging' };

    it('refuses a staging deploy without an explicit FX source instead of defaulting to production', () => {
      const { exchangeRateApi: _fx, ...withoutFx } = STAGING_ENV_INPUT;
      expect(() => runtimeEnvInputSchema.parse(withoutFx)).toThrow(
        /PUBKY_RUNTIME_ENV=staging requires PUBKY_RUNTIME_EXCHANGE_RATE_API/,
      );
      expect(() => runtimeEnvInputSchema.parse({ ...withoutFx, exchangeRateApi: '  ' })).toThrow(
        /PUBKY_RUNTIME_EXCHANGE_RATE_API/,
      );
    });

    it('refuses the production HTTP relay on a staging deploy', () => {
      for (const relay of ['https://httprelay.pubky.app/inbox', 'https://httprelay.pubky.app/link/']) {
        expect(() => runtimeEnvInputSchema.parse({ ...STAGING_ENV_INPUT, defaultHttpRelay: relay })).toThrow(
          /must not use the production HTTP relay \(httprelay\.pubky\.app\) in PUBKY_RUNTIME_DEFAULT_HTTP_RELAY/,
        );
      }
    });

    it('accepts a staging deploy that names its relay and FX source', () => {
      const parsed = runtimeEnvInputSchema.parse(STAGING_ENV_INPUT);
      expect(parsed.defaultHttpRelay).toBe(STAGING_ENDPOINTS.defaultHttpRelay);
      expect(parsed.exchangeRateApi).toBe(STAGING_ENDPOINTS.exchangeRateApi);
    });

    it('keeps the production defaults for a production deploy and the lenient dev parse', () => {
      expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).exchangeRateApi).toBe(APP_RUNTIME_DEFAULTS.exchangeRateApi);
      expect(
        runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, defaultHttpRelay: 'https://httprelay.pubky.app/inbox' })
          .defaultHttpRelay,
      ).toBe('https://httprelay.pubky.app/inbox');
      expect(runtimeEnvInputSchemaWithDefaults.parse({}).exchangeRateApi).toBe(APP_RUNTIME_DEFAULTS.exchangeRateApi);
    });
  });

  it('throws on malformed PKARR_RELAYS JSON', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, pkarrRelays: 'not-json' })).toThrow();
  });

  it('throws on invalid TESTNET value', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, testnet: 'tru' })).toThrow();
  });

  it('parses WITHOUT the optional Sentry tier (disabled DSN, defaulted rates)', () => {
    const parsed = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);

    expect(parsed.sentryDsn).toBeUndefined();
    expect(parsed.sentryEnvironment).toBeUndefined();
    expect(parsed.sentryTracesSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryTracesSampleRate);
    expect(parsed.sentryReplaysSessionSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysSessionSampleRate);
    expect(parsed.sentryReplaysOnErrorSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryReplaysOnErrorSampleRate);
    expect(parsed.moderationId).toBeUndefined();
  });

  it('parses the Sentry tier when provided (string rates become numbers)', () => {
    const parsed = runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...SENTRY_ENV_INPUT });

    expect(parsed.sentryDsn).toBe('https://abc123@o123.ingest.example.com/456');
    expect(parsed.sentryEnvironment).toBe('staging');
    expect(parsed.sentryTracesSampleRate).toBe(0.5);
    expect(parsed.sentryReplaysSessionSampleRate).toBe(0.25);
    expect(parsed.sentryReplaysOnErrorSampleRate).toBe(1);
  });

  it('keeps the marketplace Nexus override genuinely optional in the strict deployed parse', () => {
    // A deployed container that sets every REQUIRED network value but no
    // override must parse — the var is optional, not silently required.
    const parsed = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(parsed.marketplaceNexusUrl).toBeUndefined();

    const withOverride = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      marketplaceNexusUrl: 'https://marketplace-nexus.example.com',
    });
    expect(withOverride.marketplaceNexusUrl).toBe('https://marketplace-nexus.example.com');

    // Blank means unset; a malformed URL still fails loudly.
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, marketplaceNexusUrl: '  ' }).marketplaceNexusUrl,
    ).toBeUndefined();
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, marketplaceNexusUrl: 'not-a-url' })).toThrow();
  });

  it('treats an empty/whitespace DSN as unset (Sentry disabled)', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryDsn: '' }).sentryDsn).toBeUndefined();
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryDsn: '   ' }).sentryDsn).toBeUndefined();
  });

  it('throws on a malformed DSN (fail loud instead of silently disabling)', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryDsn: 'not-a-url' })).toThrow();
  });

  it('throws on out-of-range sample rates', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '1.5' })).toThrow();
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: 'abc' })).toThrow();
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '0.5abc' })).toThrow();
  });

  it('accepts valid sample-rate boundaries', () => {
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '0' }).sentryTracesSampleRate,
    ).toBe(0);
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '0.5' }).sentryTracesSampleRate,
    ).toBe(0.5);
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '1' }).sentryTracesSampleRate,
    ).toBe(1);
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, sentryTracesSampleRate: '1.0' }).sentryTracesSampleRate,
    ).toBe(1);
  });

  it('parses defaulted app/deployer values when provided', () => {
    const parsed = runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...APP_ENV_INPUT });

    expect(parsed.notificationPollIntervalMs).toBe(1234);
    expect(parsed.notificationPollOnStart).toBe(false);
    expect(parsed.moderationId).toBe(VALID_MODERATION_ID);
    expect(parsed.moderatedTags).toEqual(['spam', 'nudity']);
    expect(parsed.exchangeRateApi).toBe('https://rates.example.com/btc');
    expect(parsed.marketplaceUrl).toBe('https://marketplace.example.com');
    expect(parsed.locksUrl).toBe('https://locks.example.com');
    expect(parsed.paykitSetupUrl).toBe('https://paykit.example.com/setup');
    expect(parsed.commerceAdapterMode).toBe('locks-paykit');
    expect(parsed.commercePollIntervalMs).toBe(1_500);
    expect(parsed.siteName).toBe('Example App');
    expect(parsed.defaultUrl).toBe('https://app.example.com');
  });

  it('accepts an empty MODERATED_TAGS JSON array as no moderated tags', () => {
    const parsed = runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, moderatedTags: '[]' });

    expect(parsed.moderatedTags).toEqual([]);
  });

  it('falls back to default moderatedTags when unset or blank', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).moderatedTags).toEqual(APP_RUNTIME_DEFAULTS.moderatedTags);
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, moderatedTags: '' }).moderatedTags).toEqual(
      APP_RUNTIME_DEFAULTS.moderatedTags,
    );
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, moderatedTags: '   ' }).moderatedTags).toEqual(
      APP_RUNTIME_DEFAULTS.moderatedTags,
    );
  });

  it('offers only the 7-day auction when AUCTION_DURATIONS_MINUTES is unset', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).auctionDurationsMinutes).toEqual([7 * 24 * 60]);
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).auctionDurationsMinutes).toEqual([7 * 24 * 60]);
  });

  it('parses staging auction lengths in minutes', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      ...STAGING_ENDPOINTS,
      deployEnv: 'staging',
      auctionDurationsMinutes: '[15, 60, 10080]',
    });

    expect(parsed.auctionDurationsMinutes).toEqual([15, 60, 10080]);
  });

  it('refuses auctions shorter than a day on a multi-seller production deploy, but allows them in single-seller store mode', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, auctionDurationsMinutes: '[15, 10080]' })).toThrow(
      /PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES/,
    );
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, auctionDurationsMinutes: '[1440, 10080]' })
        .auctionDurationsMinutes,
    ).toEqual([1440, 10080]);
    expect(
      runtimeEnvInputSchema.parse({
        ...VALID_ENV_INPUT,
        storeSeller: 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u',
        auctionDurationsMinutes: '[15, 60, 1440]',
      }).auctionDurationsMinutes,
    ).toEqual([15, 60, 1440]);
    expect(
      runtimeEnvInputSchema.parse({
        ...VALID_ENV_INPUT,
        storeMode: 'single_seller',
        marketplaceGrantSessionEnabled: 'true',
        marketplaceUrl: 'https://marketplace.pubky.app',
        auctionDurationsMinutes: '[15, 60, 1440]',
      }).auctionDurationsMinutes,
    ).toEqual([15, 60, 1440]);
    expect(
      runtimeEnvInputSchemaWithDefaults.parse({
        deployEnv: 'production',
        storeMode: 'single_seller',
        marketplaceGrantSessionEnabled: 'true',
        marketplaceUrl: 'https://marketplace.pubky.app',
        auctionDurationsMinutes: '[15, 60, 1440]',
      }).auctionDurationsMinutes,
    ).toEqual([15, 60, 1440]);
  });

  it('rejects malformed auction lengths', () => {
    for (const value of ['[]', '[0]', '[1.5]', '["15"]', '15', 'not json']) {
      expect(() =>
        runtimeEnvInputSchemaWithDefaults.parse({ deployEnv: 'staging', auctionDurationsMinutes: value }),
      ).toThrow();
    }
  });

  it('refuses duplicate auction lengths', () => {
    expect(() =>
      runtimeEnvInputSchemaWithDefaults.parse({ deployEnv: 'staging', auctionDurationsMinutes: '[15, 15]' }),
    ).toThrow(/PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES value: duplicate lengths are not allowed/);
    expect(() =>
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, auctionDurationsMinutes: '[10080, 1440, 10080]' }),
    ).toThrow(/PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES value: duplicate lengths are not allowed/);
  });

  it('keeps the fork Paykit setup creator parameter unless explicitly turned off', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).paykitSetupCreatorParam).toBe(true);
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).paykitSetupCreatorParam).toBe(true);
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, paykitSetupCreatorParam: '' }).paykitSetupCreatorParam,
    ).toBe(true);
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, paykitSetupCreatorParam: 'no' })).toThrow();
  });

  it('refuses the creator parameter off unless the Paykit Server API is upstream', () => {
    for (const paykitServerApi of [undefined, 'fork']) {
      expect(() =>
        runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, paykitServerApi, paykitSetupCreatorParam: 'false' }),
      ).toThrow(/PUBKY_RUNTIME_PAYKIT_SETUP_CREATOR_PARAM=false requires PUBKY_RUNTIME_PAYKIT_SERVER_API=upstream/);
      expect(() =>
        runtimeEnvInputSchemaWithDefaults.parse({ paykitServerApi, paykitSetupCreatorParam: 'false' }),
      ).toThrow(/PUBKY_RUNTIME_PAYKIT_SERVER_API=upstream/);
    }
  });

  it('defaults to the fork Paykit Server API and takes upstream only with the creator parameter off', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).paykitServerApi).toBe('fork');
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).paykitServerApi).toBe('fork');
    const upstream = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      paykitServerApi: 'upstream',
      paykitSetupCreatorParam: 'false',
    });
    expect(upstream.paykitServerApi).toBe('upstream');
    expect(upstream.paykitSetupCreatorParam).toBe(false);
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, paykitServerApi: 'upstream' })).toThrow(
      /PUBKY_RUNTIME_PAYKIT_SETUP_CREATOR_PARAM=false/,
    );
    expect(() =>
      runtimeEnvInputSchemaWithDefaults.parse({ paykitServerApi: 'upstream', paykitSetupCreatorParam: 'true' }),
    ).toThrow(/PUBKY_RUNTIME_PAYKIT_SETUP_CREATOR_PARAM=false/);
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, paykitServerApi: 'rc11' })).toThrow();
  });

  it('throws on invalid optional boolean values', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, notificationPollOnStart: 'tru' })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ notificationPollOnStart: 'yes' })).toThrow();
  });

  it('throws on invalid optional integer values', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ttlPostMs: '123abc' })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ ttlUserMs: '0' })).toThrow();
  });

  it('fails closed on unsupported commerce adapter modes', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, commerceAdapterMode: 'live' })).toThrow();
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).commerceAdapterMode).toBe('unavailable');
  });

  it('refuses to activate locks-paykit mode unless required payment-rail URLs are explicitly set', () => {
    const rails = {
      marketplaceUrl: 'https://marketplace.example.com',
      locksUrl: 'https://locks.example.com',
      paykitSetupUrl: 'https://paykit.example.com/setup',
    };
    const embeddedEnv = { ...VALID_ENV_INPUT, embedded: 'true' };

    // Fully configured: activates.
    expect(
      runtimeEnvInputSchema.parse({ ...embeddedEnv, ...rails, commerceAdapterMode: 'locks-paykit' })
        .commerceAdapterMode,
    ).toBe('locks-paykit');

    // Embedded deployments require all three rail URLs.
    for (const key of ['marketplaceUrl', 'locksUrl', 'paykitSetupUrl'] as const) {
      const withoutKey: Record<string, string> = { ...embeddedEnv, ...rails, commerceAdapterMode: 'locks-paykit' };
      delete withoutKey[key];
      expect(() => runtimeEnvInputSchema.parse(withoutKey)).toThrow(/locks-paykit requires/);
      expect(() => runtimeEnvInputSchema.parse({ ...withoutKey, [key]: '   ' })).toThrow(/locks-paykit requires/);
      expect(() =>
        runtimeEnvInputSchemaWithDefaults.parse({
          ...rails,
          embedded: 'true',
          [key]: '',
          commerceAdapterMode: 'locks-paykit',
        }),
      ).toThrow(/locks-paykit requires/);
    }

    // Standalone and single-seller deployments may omit PUBKY_RUNTIME_LOCKS_URL when Locks is not configured,
    // while still requiring marketplaceUrl and paykitSetupUrl. Omitted locksUrl stays undefined (never localhost).
    const { locksUrl: _omitted, ...coreRails } = rails;
    const standalone = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      ...coreRails,
      commerceAdapterMode: 'locks-paykit',
    });
    expect(standalone.commerceAdapterMode).toBe('locks-paykit');
    expect(standalone.locksUrl).toBeUndefined();
    const singleSeller = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      ...coreRails,
      storeSeller: 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u',
      commerceAdapterMode: 'locks-paykit',
    });
    expect(singleSeller.commerceAdapterMode).toBe('locks-paykit');
    expect(singleSeller.locksUrl).toBeUndefined();
    for (const key of ['marketplaceUrl', 'paykitSetupUrl'] as const) {
      const withoutCoreKey: Record<string, string> = {
        ...VALID_ENV_INPUT,
        ...coreRails,
        commerceAdapterMode: 'locks-paykit',
      };
      delete withoutCoreKey[key];
      expect(() => runtimeEnvInputSchema.parse(withoutCoreKey)).toThrow(/locks-paykit requires/);
    }

    // The other modes never require the rail URLs.
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).commerceAdapterMode).toBe('unavailable');
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, commerceAdapterMode: 'transaction-service' })
        .commerceAdapterMode,
    ).toBe('transaction-service');
  });

  it('rejects an invalid configured moderation Pubky', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, moderationId: 'moderation-key' })).toThrow(
      'Expected a 52-character z-base-32 Pubky',
    );
  });

  it('trims a padded valid moderation Pubky before validation', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      moderationId: `  ${VALID_MODERATION_ID}\n`,
    });

    expect(parsed.moderationId).toBe(VALID_MODERATION_ID);
  });
});

describe('runtimeConfigValueSchema', () => {
  it('accepts an already-parsed config object (Sentry tier optional, rates defaulted)', () => {
    const parsed = runtimeConfigValueSchema.parse(NETWORK_RUNTIME_DEFAULTS);
    expect(parsed.sentryDsn).toBeUndefined();
    expect(parsed.sentryTracesSampleRate).toBe(SENTRY_RUNTIME_DEFAULTS.sentryTracesSampleRate);
    expect(parsed.notificationPollIntervalMs).toBe(APP_RUNTIME_DEFAULTS.notificationPollIntervalMs);
    expect(parsed.moderatedTags).toEqual(APP_RUNTIME_DEFAULTS.moderatedTags);
    expect(parsed.moderationId).toBeUndefined();
  });

  it('accepts an empty moderatedTags array (no moderated tags)', () => {
    const parsed = runtimeConfigValueSchema.parse({
      ...NETWORK_RUNTIME_DEFAULTS,
      moderatedTags: [],
    });

    expect(parsed.moderatedTags).toEqual([]);
  });

  it('accepts a valid non-default moderation Pubky', () => {
    const moderationId = 'yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy';
    const parsed = runtimeConfigValueSchema.parse({
      ...NETWORK_RUNTIME_DEFAULTS,
      moderationId,
    });

    expect(parsed.moderationId).toBe(moderationId);
  });

  it('trims a padded valid moderation Pubky in parsed runtime values', () => {
    const parsed = runtimeConfigValueSchema.parse({
      ...NETWORK_RUNTIME_DEFAULTS,
      moderationId: `\t${VALID_MODERATION_ID} `,
    });

    expect(parsed.moderationId).toBe(VALID_MODERATION_ID);
  });

  it('rejects invalid moderation Pubkys', () => {
    expect(() =>
      runtimeConfigValueSchema.parse({ ...NETWORK_RUNTIME_DEFAULTS, moderationId: 'moderation-key' }),
    ).toThrow('Expected a 52-character z-base-32 Pubky');
    expect(() =>
      runtimeConfigValueSchema.parse({ ...NETWORK_RUNTIME_DEFAULTS, moderationId: `${VALID_MODERATION_ID}a` }),
    ).toThrow('Expected a 52-character z-base-32 Pubky');
  });

  it('accepts an already-parsed config object with the Sentry tier present', () => {
    const parsed = runtimeConfigValueSchema.parse({
      ...NETWORK_RUNTIME_DEFAULTS,
      sentryDsn: 'https://abc123@o123.ingest.example.com/456',
      sentryEnvironment: 'production',
      sentryTracesSampleRate: 0.2,
    });
    expect(parsed.sentryDsn).toBe('https://abc123@o123.ingest.example.com/456');
    expect(parsed.sentryEnvironment).toBe('production');
    expect(parsed.sentryTracesSampleRate).toBe(0.2);
  });

  it('rejects raw string inputs (proves the env/value schema split is necessary)', () => {
    // testnet as a string and pkarrRelays as a JSON string must NOT validate here.
    expect(() => runtimeConfigValueSchema.parse(VALID_ENV_INPUT)).toThrow();
  });
});

describe('runtimeEnvInputSchemaWithDefaults', () => {
  it('produces parsed defaults from fully undefined input', () => {
    const parsed = runtimeEnvInputSchemaWithDefaults.parse({});

    // Defaults must come out PARSED, not as strings.
    expect(parsed).toEqual({ ...NETWORK_RUNTIME_DEFAULTS, ...SENTRY_RUNTIME_DEFAULTS, ...APP_RUNTIME_DEFAULTS });
    expect(Array.isArray(parsed.pkarrRelays)).toBe(true);
    expect(typeof parsed.testnet).toBe('boolean');
    expect(parsed.moderationId).toBe(APP_RUNTIME_DEFAULTS.moderationId);
  });

  it('honors provided values over defaults', () => {
    const parsed = runtimeEnvInputSchemaWithDefaults.parse({
      nexusUrl: 'https://override.example.com',
      pkarrRelays: '["https://relay.override.com"]',
      testnet: 'true',
    });

    expect(parsed.nexusUrl).toBe('https://override.example.com');
    expect(parsed.pkarrRelays).toEqual(['https://relay.override.com']);
    expect(parsed.testnet).toBe(true);
    // Unset fields fall back to defaults.
    expect(parsed.cdnUrl).toBe(NETWORK_RUNTIME_DEFAULTS.cdnUrl);
  });

  it('defaults the deploy identity to staging and honors an explicit production override', () => {
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).deployEnv).toBe('staging');
    expect(runtimeEnvInputSchemaWithDefaults.parse({ deployEnv: 'production' }).deployEnv).toBe('production');
  });

  it('uses the validated staging moderation identity when the lenient input is blank', () => {
    const parsed = runtimeEnvInputSchemaWithDefaults.parse({ moderationId: '   ' });

    expect(parsed.moderationId).toBe(APP_RUNTIME_DEFAULTS.moderationId);
  });

  it('rejects an invalid moderation identity provided to the lenient parser', () => {
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ moderationId: 'moderation-key' })).toThrow(
      'Expected a 52-character z-base-32 Pubky',
    );
  });
});

describe('embedding runtime values', () => {
  it('defaults to denying framing, a non-forced embedded mode and an unset legacy-storage choice', () => {
    const strict = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(strict.frameAncestors).toEqual([]);
    expect(strict.embedded).toBe(false);
    expect(strict.storageAdoptLegacy).toBeUndefined();

    const lenient = runtimeEnvInputSchemaWithDefaults.parse({});
    expect(lenient.frameAncestors).toEqual([]);
    expect(lenient.embedded).toBe(false);
    expect(lenient.storageAdoptLegacy).toBeUndefined();
  });

  it('treats blank frame ancestors as unset', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, frameAncestors: '  ' }).frameAncestors).toEqual([]);
  });

  it('parses a space- or comma-separated frame-ancestor list into exact sources', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      frameAncestors: "self, https://pubky.app  https://staging.pubky.app,'self'",
    });
    expect(parsed.frameAncestors).toEqual(["'self'", 'https://pubky.app', 'https://staging.pubky.app']);
  });

  it.each([
    ['a wildcard', 'https://*.pubky.app'],
    ['a bare star', '*'],
    ['a path', 'https://pubky.app/shop'],
    ['a trailing slash', 'https://pubky.app/'],
    ['a bare host', 'pubky.app'],
    ['plain http', 'http://pubky.app'],
    ['the none keyword', "'none'"],
    ['a scheme source', 'https:'],
  ])('rejects %s as a frame ancestor', (_label, value) => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, frameAncestors: value })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ frameAncestors: value })).toThrow();
  });

  it('accepts a localhost http ancestor only in the lenient dev parse', () => {
    expect(runtimeEnvInputSchemaWithDefaults.parse({ frameAncestors: 'http://localhost:3000' }).frameAncestors).toEqual(
      ['http://localhost:3000'],
    );
    expect(() =>
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, frameAncestors: 'http://localhost:3000' }),
    ).toThrow();
  });

  it('parses the embedded and storage-adoption booleans', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      embedded: 'true',
      storageAdoptLegacy: 'false',
    });
    expect(parsed.embedded).toBe(true);
    expect(parsed.storageAdoptLegacy).toBe(false);
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, embedded: 'yes' })).toThrow();
  });

  it('validates frame ancestors in the parsed value schema too', () => {
    const base = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(runtimeConfigValueSchema.parse({ ...base, frameAncestors: ['https://pubky.app'] }).frameAncestors).toEqual([
      'https://pubky.app',
    ]);
    expect(() => runtimeConfigValueSchema.parse({ ...base, frameAncestors: ['https://*.pubky.app'] })).toThrow();
  });
});

describe('shop public path runtime value', () => {
  it('is unset by default, so the mount path serves people too', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).shopPublicPath).toBeUndefined();
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).shopPublicPath).toBeUndefined();
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopPublicPath: '  ' }).shopPublicPath).toBeUndefined();
  });

  it('parses a path the host app serves the Shop at', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopPublicPath: '/shop' }).shopPublicPath).toBe('/shop');
    expect(runtimeEnvInputSchemaWithDefaults.parse({ shopPublicPath: '/shop' }).shopPublicPath).toBe('/shop');
  });

  it.each([
    ['no leading slash', 'shop'],
    ['a trailing slash', '/shop/'],
    ['a dot segment', '/shop/../x'],
    ['an origin', 'https://pubky.app/shop'],
    ['a query', '/shop?x=1'],
  ])('rejects %s', (_label, value) => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopPublicPath: value })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ shopPublicPath: value })).toThrow();
  });

  it('validates the parsed value schema too', () => {
    const base = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(runtimeConfigValueSchema.parse({ ...base, shopPublicPath: '/shop' }).shopPublicPath).toBe('/shop');
    expect(() => runtimeConfigValueSchema.parse({ ...base, shopPublicPath: '' })).toThrow();
    expect(() => runtimeConfigValueSchema.parse({ ...base, shopPublicPath: '/shop/' })).toThrow();
  });
});

describe('shop grant client id runtime value', () => {
  it('is unset by default, so the built-in client id applies', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).shopGrantClientId).toBeUndefined();
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).shopGrantClientId).toBeUndefined();
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopGrantClientId: '  ' }).shopGrantClientId,
    ).toBeUndefined();
  });

  it.each(['pubky.app', 'staging.pubky.app', 'shop.pubky.app'])('accepts the host name %s', (value) => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopGrantClientId: value }).shopGrantClientId).toBe(value);
    expect(runtimeEnvInputSchemaWithDefaults.parse({ shopGrantClientId: value }).shopGrantClientId).toBe(value);
  });

  it.each([
    ['a scheme', 'https://pubky.app'],
    ['a path', 'pubky.app/shop'],
    ['a port', 'pubky.app:443'],
    ['upper case', 'Pubky.app'],
    ['no dot', 'pubky'],
    ['a leading dot', '.pubky.app'],
    ['a trailing dot', 'pubky.app.'],
  ])('rejects %s', (_label, value) => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, shopGrantClientId: value })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ shopGrantClientId: value })).toThrow();
  });

  it('validates the parsed value schema too', () => {
    const base = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(runtimeConfigValueSchema.parse({ ...base, shopGrantClientId: 'pubky.app' }).shopGrantClientId).toBe(
      'pubky.app',
    );
    expect(() => runtimeConfigValueSchema.parse({ ...base, shopGrantClientId: 'https://pubky.app' })).toThrow();
  });
});

describe('store seller runtime value', () => {
  const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';

  it('is unset by default, so the full Market runs', () => {
    expect(runtimeEnvInputSchema.parse(VALID_ENV_INPUT).storeSeller).toBeUndefined();
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).storeSeller).toBeUndefined();
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeSeller: '  ' }).storeSeller).toBeUndefined();
  });

  it('parses a z-base-32 pubky, trimmed', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeSeller: ` ${STORE_SELLER} ` }).storeSeller).toBe(
      STORE_SELLER,
    );
    expect(runtimeEnvInputSchemaWithDefaults.parse({ storeSeller: STORE_SELLER }).storeSeller).toBe(STORE_SELLER);
  });

  it.each([
    ['a pubky: URI', `pubky:${STORE_SELLER}`],
    ['upper case', STORE_SELLER.toUpperCase()],
    ['a short key', STORE_SELLER.slice(1)],
    ['a long key', `${STORE_SELLER}y`],
    ['a character outside z-base-32', `${STORE_SELLER.slice(1)}l`],
  ])('rejects %s', (_label, value) => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeSeller: value })).toThrow();
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ storeSeller: value })).toThrow();
  });

  it('rejects store mode in the embedded build', () => {
    const strict = runtimeEnvInputSchema.safeParse({ ...VALID_ENV_INPUT, storeSeller: STORE_SELLER, embedded: 'true' });
    expect(strict.success).toBe(false);
    expect(strict.error?.issues).toEqual([
      expect.objectContaining({
        path: ['storeSeller'],
        message: expect.stringContaining('cannot be combined with PUBKY_RUNTIME_EMBEDDED=true'),
      }),
    ]);
    expect(() => runtimeEnvInputSchemaWithDefaults.parse({ storeSeller: STORE_SELLER, embedded: 'true' })).toThrow(
      'PUBKY_RUNTIME_STORE_SELLER',
    );
  });

  it('rejects store mode with framing allowed', () => {
    const strict = runtimeEnvInputSchema.safeParse({
      ...VALID_ENV_INPUT,
      storeSeller: STORE_SELLER,
      frameAncestors: 'https://seller.example',
    });
    expect(strict.success).toBe(false);
    expect(strict.error?.issues).toEqual([
      expect.objectContaining({
        path: ['storeSeller'],
        message: expect.stringContaining('cannot be combined with PUBKY_RUNTIME_FRAME_ANCESTORS'),
      }),
    ]);
    expect(() =>
      runtimeEnvInputSchemaWithDefaults.parse({ storeSeller: STORE_SELLER, frameAncestors: 'self' }),
    ).toThrow('PUBKY_RUNTIME_FRAME_ANCESTORS');
  });

  it('allows store mode with embedded mode off', () => {
    expect(
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeSeller: STORE_SELLER, embedded: 'false' }).storeSeller,
    ).toBe(STORE_SELLER);
  });

  it('validates the parsed value schema too', () => {
    const base = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    expect(runtimeConfigValueSchema.parse({ ...base, storeSeller: STORE_SELLER }).storeSeller).toBe(STORE_SELLER);
    expect(() => runtimeConfigValueSchema.parse({ ...base, storeSeller: '' })).toThrow();
    expect(() => runtimeConfigValueSchema.parse({ ...base, storeSeller: `pubky:${STORE_SELLER}` })).toThrow();
  });
});

describe('store claim runtime values', () => {
  const CLAIM_INPUT = {
    storeMode: 'single_seller',
    marketplaceGrantSessionEnabled: 'true',
    marketplaceUrl: 'https://marketplace.example.com',
  };

  it('treats an empty mode as unset and rejects every other mode', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeMode: ' ' }).storeMode).toBeUndefined();
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, storeMode: 'marketplace' })).toThrow(
      'single_seller',
    );
  });

  it('accepts claim mode with grant sessions and an HTTPS marketplace origin', () => {
    expect(runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...CLAIM_INPUT }).storeMode).toBe('single_seller');
    expect(runtimeEnvInputSchemaWithDefaults.parse(CLAIM_INPUT).storeMode).toBe('single_seller');
  });

  it('keeps a seller pin independent of the claim prerequisites', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      storeMode: 'single_seller',
      storeSeller: 'o'.repeat(52),
    });
    expect(parsed.storeSeller).toBe('o'.repeat(52));
    expect(parsed.storeMode).toBe('single_seller');
  });

  it('refuses claim mode with embedding', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...CLAIM_INPUT, embedded: 'true' })).toThrow(
      'PUBKY_RUNTIME_EMBEDDED',
    );
  });

  it('refuses claim mode with frame ancestors', () => {
    expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...CLAIM_INPUT, frameAncestors: "'self'" })).toThrow(
      'PUBKY_RUNTIME_FRAME_ANCESTORS',
    );
  });

  it('refuses claim mode without grant sessions', () => {
    expect(() =>
      runtimeEnvInputSchema.parse({
        ...VALID_ENV_INPUT,
        storeMode: 'single_seller',
        marketplaceUrl: 'https://marketplace.example.com',
      }),
    ).toThrow('PUBKY_RUNTIME_MARKETPLACE_GRANT_SESSION_ENABLED=true');
  });

  it('refuses a non-HTTPS or non-origin marketplace URL in the strict schema', () => {
    for (const marketplaceUrl of [
      'http://marketplace.example.com',
      'https://marketplace.example.com/',
      'https://marketplace.example.com/v1',
    ]) {
      expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...CLAIM_INPUT, marketplaceUrl })).toThrow(
        'exact https:// origin',
      );
    }
  });

  it.each(['http://127.0.0.1:3100', 'http://localhost:3100', 'http://[::1]:3100'])(
    'allows loopback %s only in the lenient local schema',
    (marketplaceUrl) => {
      expect(runtimeEnvInputSchemaWithDefaults.parse({ ...CLAIM_INPUT, marketplaceUrl }).marketplaceUrl).toBe(
        marketplaceUrl,
      );
      expect(() => runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...CLAIM_INPUT, marketplaceUrl })).toThrow(
        'exact https:// origin',
      );
    },
  );
});

describe('index URLs and store mode', () => {
  const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';
  const CLAIM_INPUT = {
    storeMode: 'single_seller',
    marketplaceGrantSessionEnabled: 'true',
    marketplaceUrl: 'https://marketplace.example.com',
  };
  const { nexusUrl: _nexusUrl, cdnUrl: _cdnUrl, ...WITHOUT_INDEX } = VALID_ENV_INPUT;

  it.each([
    ['nexusUrl', 'PUBKY_RUNTIME_NEXUS_URL'],
    ['cdnUrl', 'PUBKY_RUNTIME_CDN_URL'],
  ] as const)('requires %s outside store mode', (key, envName) => {
    const { [key]: _omitted, ...partial } = VALID_ENV_INPUT;
    const result = runtimeEnvInputSchema.safeParse(partial);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: [key], message: expect.stringContaining(envName) }),
    ]);
    expect(() => runtimeEnvInputSchema.parse({ ...partial, [key]: '' })).toThrow(envName);
  });

  it('accepts a pinned store with no index URL set', () => {
    const parsed = runtimeEnvInputSchema.parse({ ...WITHOUT_INDEX, storeSeller: STORE_SELLER });
    expect(parsed.storeSeller).toBe(STORE_SELLER);
    expect('nexusUrl' in parsed || 'cdnUrl' in parsed || 'marketplaceNexusUrl' in parsed).toBe(false);
  });

  it('accepts a claim-mode single_seller store with no index URL set', () => {
    const parsed = runtimeEnvInputSchema.parse({ ...WITHOUT_INDEX, ...CLAIM_INPUT });
    expect(parsed.storeMode).toBe('single_seller');
    expect(parsed.storeSeller).toBeUndefined();
    expect('nexusUrl' in parsed || 'cdnUrl' in parsed || 'marketplaceNexusUrl' in parsed).toBe(false);
  });

  it('ignores the index URLs a pinned or claim-mode store sets, in the strict, lenient and value parses', () => {
    const indexUrls = { marketplaceNexusUrl: 'https://marketplace-nexus.example.com' };
    const configs = [
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...indexUrls, storeSeller: STORE_SELLER }),
      runtimeEnvInputSchemaWithDefaults.parse({ ...indexUrls, storeSeller: STORE_SELLER }),
      runtimeConfigValueSchema.parse({
        ...runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...indexUrls }),
        storeSeller: STORE_SELLER,
      }),
      runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...indexUrls, ...CLAIM_INPUT }),
      runtimeEnvInputSchemaWithDefaults.parse({ ...indexUrls, ...CLAIM_INPUT }),
      runtimeConfigValueSchema.parse({
        ...runtimeEnvInputSchema.parse({ ...VALID_ENV_INPUT, ...indexUrls }),
        storeMode: 'single_seller',
      }),
    ];
    for (const config of configs) {
      expect(config).not.toHaveProperty('nexusUrl');
      expect(config).not.toHaveProperty('cdnUrl');
      expect(config).not.toHaveProperty('marketplaceNexusUrl');
      expect(JSON.stringify(config)).not.toMatch(/nexus\.example\.com|marketplace-nexus|nexus\.staging\.pubky\.app/);
    }
  });

  it('accepts empty-string index URLs in the lenient schema in store mode and strips them', () => {
    const blankIndex = { nexusUrl: '', cdnUrl: '' };
    for (const parsed of [
      runtimeEnvInputSchemaWithDefaults.parse({ ...blankIndex, storeSeller: STORE_SELLER }),
      runtimeEnvInputSchemaWithDefaults.parse({ ...blankIndex, ...CLAIM_INPUT }),
    ]) {
      expect(parsed).not.toHaveProperty('nexusUrl');
      expect(parsed).not.toHaveProperty('cdnUrl');
    }
  });

  it('keeps the index URLs outside store mode', () => {
    const parsed = runtimeEnvInputSchema.parse({
      ...VALID_ENV_INPUT,
      marketplaceNexusUrl: 'https://marketplace-nexus.example.com',
    });
    expect(parsed.nexusUrl).toBe(VALID_ENV_INPUT.nexusUrl);
    expect(parsed.cdnUrl).toBe(VALID_ENV_INPUT.cdnUrl);
    expect(parsed.marketplaceNexusUrl).toBe('https://marketplace-nexus.example.com');
    expect(runtimeEnvInputSchemaWithDefaults.parse({}).nexusUrl).toBe(NETWORK_RUNTIME_DEFAULTS.nexusUrl);
  });

  it('rejects an injected full-Market config without its index URLs', () => {
    const base = runtimeEnvInputSchema.parse(VALID_ENV_INPUT);
    const { nexusUrl: _omitted, ...withoutNexus } = base;
    expect(() => runtimeConfigValueSchema.parse(withoutNexus)).toThrow('PUBKY_RUNTIME_NEXUS_URL');
  });
});

describe('readSentryEnvironment', () => {
  it('reads PUBKY_RUNTIME_SENTRY_ENVIRONMENT as the runtime resolver parses it', () => {
    const env = { PUBKY_RUNTIME_SENTRY_ENVIRONMENT: 'staging' };
    expect(readSentryEnvironment(env)).toBe('staging');
    expect(readSentryEnvironment(env)).toBe(
      runtimeEnvInputSchemaWithDefaults.parse({ sentryEnvironment: 'staging' }).sentryEnvironment,
    );
  });

  it.each([undefined, '', '   '])('treats %j as unset', (value) => {
    expect(readSentryEnvironment({ PUBKY_RUNTIME_SENTRY_ENVIRONMENT: value })).toBeUndefined();
  });
});
