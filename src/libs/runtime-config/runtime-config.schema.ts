import { z } from 'zod';
import { isValidBasePath } from '../base-path/base-path';
import { parseRegionModes } from '../commerce/region-modes';

/**
 * Shared, zod-only schema for the environment-specific values that must be configurable at
 * RUNTIME (so a single Docker image works across staging/prod/testnet and can be deployed by
 * third parties against their own infrastructure).
 *
 * The config has multiple tiers:
 *  - REQUIRED network values (nexusUrl, cdnUrl, ...): a deployed container must set all of
 *    them; partial config fails loudly instead of silently resolving to staging defaults.
 *  - OPTIONAL observability values (sentry*): absent means the feature is disabled (DSN) or
 *    a documented default applies (sample rates).
 *  - OPTIONAL/DEFAULTED app/deployer values: public operational, moderation, metadata,
 *    analytics, and external-link values that deployers may override without rebuilding.
 *
 * This module is a leaf (zod only, no `Env`, no logger) so the runtime-config resolver never
 * pulls in the heavy `env -> libs/error -> logger -> env` import cycle.
 *
 * Two schemas are intentionally provided because the two inputs differ in shape:
 *  - env vars arrive as STRINGS (e.g. `PKARR_RELAYS` is a JSON string, `TESTNET` is "true"/"false")
 *  - the injected browser object (`window.__PUBKY_CONFIG__`) is ALREADY PARSED
 * A single transforming schema would reject one of these, so we keep them separate but build
 * both from the same field validators + default constants.
 */

// ---------------------------------------------------------------------------
// Shared field validators (parsed-value shape)
// ---------------------------------------------------------------------------

const urlValue = z.url();
const homeserverValue = z.string().min(1);
/**
 * Declared deploy identity. Drives environment-gated behavior (e.g. the staging
 * homeserver sign-in guard) — declared explicitly instead of inferred from
 * network values, so config drift can never silently flip it (see
 * `isStagingHomeserverDeploy` in `@/config/network`).
 */
const deployEnvValue = z.enum(['production', 'staging']);
export type DeployEnv = z.infer<typeof deployEnvValue>;
const pkarrRelaysValue = z.array(z.url()).min(1);
const testnetValue = z.boolean();
const sampleRateValue = z.number().min(0).max(1);
const positiveIntValue = z.number().int().positive();
const nonEmptyStringValue = z.string().min(1);
/**
 * Commerce transport selection:
 *  - `unavailable`: browse-only, no transactional commands (fails closed).
 *  - `sandbox`: the in-memory prototype service (`services/marketplace/`); simulated outcomes.
 *  - `transaction-service`: the durable Rust Marketplace Transaction Service (Pubky AuthToken
 *    sessions, snake_case wire per ADR-0019); authoritative outcomes plus seller-direct
 *    payment rails (PayPal and Paykit Bitcoin/USDT) without requiring Locks.
 *  - `locks-paykit`: `transaction-service` PLUS Locks-gated digital checkout when
 *    `PUBKY_RUNTIME_LOCKS_URL` is configured. The durable service remains the transactional
 *    authority (its worker independently verifies the Locks lifecycle and confirms payments);
 *    the client additionally submits proof bundles to the Lock Server and registers the
 *    correlation via `payment.register_locks`. Activation is validated: `marketplaceUrl` and
 *    `paykitSetupUrl` must always be explicitly configured, embedded deployments also require
 *    `locksUrl` (see `validateLocksPaykitEnvInput`), and the transaction service itself refuses
 *    `payment.register_locks` unless its own `LOCKS_*` secrets are configured.
 */
const commerceAdapterModeValue = z.enum(['unavailable', 'sandbox', 'transaction-service', 'locks-paykit']);
export type CommerceAdapterMode = z.infer<typeof commerceAdapterModeValue>;
/**
 * Which Paykit Server API the Shop talks to, mirroring the marketplace
 * service's `PAYKIT_SERVER_API`:
 *  - `fork`: the BitcoinErrorLog paykit-server fork (rc55). Buyers pay on
 *    receiver markers and seller readiness is the fork's `GET /v0/accounts/{creator}`.
 *  - `upstream`: pubky/paykit-server (rc11) with pubky/locks (rc10). Buyers pay
 *    only through a Paykit App Registry, and seller readiness is the Lock
 *    Server's `GET /creator/paykit/setup-status`. Requires
 *    `paykitSetupCreatorParam=false` (see `validatePaykitServerApiEnvInput`).
 */
const paykitServerApiValue = z.enum(['fork', 'upstream']);
export type PaykitServerApi = z.infer<typeof paykitServerApiValue>;
const pubkyValue = z
  .string()
  .trim()
  .regex(/^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/, 'Expected a 52-character z-base-32 Pubky');

/** An RFC 3339 instant with an offset, or a `YYYY-MM-DD` date meaning 00:00 UTC that day. */
const trustWindowInstantValue = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

/**
 * One review attestor this deployment trusts for "Verified purchase". An
 * attestation counts only when its issuer is `pubky` and its time falls in
 * `[validFrom, validUntil)`; an absent `validUntil` leaves the window open.
 * `label` names the attestor on the badge ("Verified purchase · Pubky Market").
 * Unknown keys are rejected so a misspelt `validUntil` cannot silently leave a
 * retired key trusted forever.
 */
export const marketplaceTrustedAttestorValue = z
  .object({
    pubky: pubkyValue,
    label: z.string().trim().min(1).max(40),
    validFrom: trustWindowInstantValue,
    validUntil: trustWindowInstantValue.optional(),
  })
  .strict()
  .refine((entry) => entry.validUntil === undefined || Date.parse(entry.validUntil) > Date.parse(entry.validFrom), {
    message: 'validUntil must be later than validFrom',
    path: ['validUntil'],
  });
export type MarketplaceTrustedAttestor = z.infer<typeof marketplaceTrustedAttestorValue>;

/** Parse a JSON-array-of-strings env value into a string[]. Throws on malformed input. */
function parseJsonStringArray(val: string, label = 'value'): string[] {
  const parsed: unknown = JSON.parse(val);
  if (!Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON array`);
  }
  for (const item of parsed) {
    if (typeof item !== 'string') {
      throw new Error(`Each ${label} item must be a string`);
    }
  }
  return parsed as string[];
}

function parsePkarrRelaysString(val: string): string[] {
  return parseJsonStringArray(val, 'PKARR_RELAYS');
}

// String-input transforms (env var -> parsed value)
const pkarrRelaysFromString = z.string().transform((val, ctx) => {
  try {
    return parsePkarrRelaysString(val);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: `Invalid PKARR_RELAYS value: ${(error as Error).message}` });
    return z.NEVER;
  }
});

const booleanString = z.enum(['true', 'false']);

const testnetFromString = booleanString.transform((val) => val === 'true');

const optionalBooleanFromString = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val.trim() === '') return undefined;
    const parsed = booleanString.safeParse(val);
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', message: 'Expected "true" or "false"' });
      return z.NEVER;
    }
    return parsed.data === 'true';
  })
  .pipe(z.boolean().optional());

const optionalPositiveIntFromString = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val.trim() === '') return undefined;
    if (!/^[1-9]\d*$/.test(val)) {
      ctx.addIssue({ code: 'custom', message: 'Expected a positive integer' });
      return z.NEVER;
    }
    return Number(val);
  })
  .pipe(positiveIntValue.optional());

const optionalStringArrayFromString = (label: string) =>
  z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val.trim() === '') return undefined;
      try {
        return parseJsonStringArray(val, label);
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: `Invalid ${label} value: ${(error as Error).message}` });
        return z.NEVER;
      }
    })
    // Empty arrays are intentional (e.g. MODERATED_TAGS=[] means no moderated tags).
    // Unset / blank strings stay `undefined` so the value-schema default still applies.
    .pipe(z.array(nonEmptyStringValue).optional());

const optionalPositiveIntArrayFromString = (label: string) =>
  z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val.trim() === '') return undefined;
      let parsed: unknown;
      try {
        parsed = JSON.parse(val);
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: `Invalid ${label} value: ${(error as Error).message}` });
        return z.NEVER;
      }
      if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((n) => Number.isInteger(n) && n > 0)) {
        ctx.addIssue({ code: 'custom', message: `Invalid ${label} value: expected a JSON array of positive integers` });
        return z.NEVER;
      }
      if (new Set(parsed).size !== parsed.length) {
        ctx.addIssue({ code: 'custom', message: `Invalid ${label} value: duplicate lengths are not allowed` });
        return z.NEVER;
      }
      return parsed as number[];
    })
    .pipe(z.array(positiveIntValue).min(1).optional());

const optionalHomeserverArrayFromString = (label: string) =>
  z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val.trim() === '') return undefined;
      try {
        return parseJsonStringArray(val, label);
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: `Invalid ${label} value: ${(error as Error).message}` });
        return z.NEVER;
      }
    })
    .pipe(z.array(homeserverValue).optional());

/** Env form: a JSON array of trust-list entries. Blank or unset means no runtime entries. */
const optionalTrustedAttestorsFromString = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val.trim() === '') return undefined;
    try {
      return JSON.parse(val) as unknown;
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message: `Invalid MARKETPLACE_TRUSTED_ATTESTORS value: ${(error as Error).message}`,
      });
      return z.NEVER;
    }
  })
  .pipe(z.array(marketplaceTrustedAttestorValue).optional());

/**
 * Optional-tier env strings: a missing OR empty/whitespace value means "unset".
 * The outer `.optional()` keeps the key optional in the OUTPUT type too, so the env-input
 * schemas stay pipe-compatible with `runtimeConfigValueSchema` (which owns the final
 * validation and defaults for the optional tier).
 */
const optionalTrimmedString = z
  .string()
  .transform((val) => (val.trim() !== '' ? val : undefined))
  .optional();

const optionalUrlFromString = optionalTrimmedString.pipe(urlValue.optional());

const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1']);
function isHttpsUrl(value: string): boolean {
  return new URL(value).protocol === 'https:';
}
function isHttpsOrLocalDevUrl(value: string): boolean {
  const url = new URL(value);
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_DEV_HOSTNAMES.has(url.hostname));
}
/**
 * The Pubky Passport origin receives the relay secret in the authorization URL
 * fragment and is the only origin whose outcome messages the Shop accepts, so a
 * deployed container (the strict parse) takes HTTPS only. The lenient dev/test
 * parse also takes a plain-HTTP localhost Passport.
 */
const passportUrlValue = urlValue.refine(isHttpsOrLocalDevUrl, {
  message: 'Expected an https:// Pubky Passport origin (http://localhost only in local development)',
});
const optionalPassportUrlFromString = optionalTrimmedString.pipe(
  urlValue.refine(isHttpsUrl, { message: 'Expected an https:// Pubky Passport origin' }).optional(),
);
const optionalDevPassportUrlFromString = optionalTrimmedString.pipe(passportUrlValue.optional());

/**
 * One `frame-ancestors` source: the `'self'` keyword or an exact origin. Wildcards, paths and
 * `'none'` are rejected so a typo cannot widen who may frame the Shop; an empty list already
 * means "nobody".
 */
export const FRAME_ANCESTOR_SELF = "'self'";
function parseFrameAncestorToken(raw: string, allowLocalHttp: boolean): string | null {
  const token = raw.trim();
  if (token === 'self' || token === FRAME_ANCESTOR_SELF) return FRAME_ANCESTOR_SELF;
  let url: URL;
  try {
    url = new URL(token);
  } catch {
    return null;
  }
  if (url.origin !== token || token.includes('*')) return null;
  if (url.protocol === 'https:') return token;
  return allowLocalHttp && url.protocol === 'http:' && LOCAL_DEV_HOSTNAMES.has(url.hostname) ? token : null;
}

const frameAncestorValue = z.string().refine((value) => parseFrameAncestorToken(value, true) === value, {
  message: "Expected 'self' or an exact https:// origin (http://localhost only in local development)",
});

/** Env form: a space- or comma-separated list. Blank or unset means the default (no ancestors). */
const optionalFrameAncestorsFromString = (allowLocalHttp: boolean) =>
  z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val.trim() === '') return undefined;
      const tokens = val.split(/[\s,]+/).filter((token) => token !== '');
      const parsed: string[] = [];
      for (const token of tokens) {
        const normalized = parseFrameAncestorToken(token, allowLocalHttp);
        if (normalized === null) {
          ctx.addIssue({
            code: 'custom',
            message: `Invalid FRAME_ANCESTORS source ${JSON.stringify(token)}: expected 'self' or an exact https:// origin`,
          });
          return z.NEVER;
        }
        if (!parsed.includes(normalized)) parsed.push(normalized);
      }
      return parsed;
    })
    .pipe(z.array(frameAncestorValue).optional());

/**
 * The path the host app serves the Shop's user-facing pages at (`/shop`), when that differs from the
 * build's mount path (`/shop-embed`). Same shape as a mount path, and never empty: unset means "same
 * as the mount path".
 */
const shopPublicPathValue = z.string().refine((value) => value !== '' && isValidBasePath(value), {
  message: 'Expected a path like /shop: leading slash, no trailing slash, unreserved characters only',
});
const optionalShopPublicPathFromString = optionalTrimmedString.pipe(shopPublicPathValue.optional());

/**
 * The client id signers show on their approval screen for the Shop's grant sign-in: a bare host name
 * (`pubky.app`), no scheme, port or path.
 */
const shopGrantClientIdValue = z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, {
  message: 'Expected a lowercase host name like pubky.app: no scheme, port or path',
});
const optionalShopGrantClientIdFromString = optionalTrimmedString.pipe(shopGrantClientIdValue.optional());

/** The store seller's pubky in z-base-32; set, it turns store mode on. */
const optionalStoreSellerFromString = optionalTrimmedString.pipe(pubkyValue.optional());
const storeModeValue = z.enum(['single_seller']);
export type StoreMode = z.infer<typeof storeModeValue>;
const optionalStoreModeFromString = optionalTrimmedString.pipe(storeModeValue.optional());

/**
 * The per-region commerce modes (`SELECTOR=MODE` list, see `@/libs/commerce/region-modes`). The
 * resolved value is the canonical spelling, so the injected browser config and the env agree.
 */
const regionModesValue = z.string().superRefine((value, ctx) => {
  const parsed = parseRegionModes(value);
  if (!parsed.ok) ctx.addIssue({ code: 'custom', message: `Invalid REGION_MODES value: ${parsed.error}` });
});
const optionalRegionModesFromString = optionalTrimmedString
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    const parsed = parseRegionModes(val);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', message: `Invalid REGION_MODES value: ${parsed.error}` });
      return z.NEVER;
    }
    return parsed.canonical;
  })
  .pipe(regionModesValue.optional());

/** An HTTP header name, kept lowercase so the lookup matches however the edge spells it. */
const clientRegionHeaderValue = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
  message: 'Expected a lowercase HTTP header name like x-client-region',
});
const optionalClientRegionHeaderFromString = optionalTrimmedString
  .transform((val) => val?.trim().toLowerCase())
  .pipe(clientRegionHeaderValue.optional());

/** Rates validate eagerly (bad number/range throws here); the default applies in the value schema. */
const sampleRateFromString = z
  .string()
  .regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/, 'Expected a number between 0 and 1')
  .transform((val) => Number(val))
  .pipe(sampleRateValue)
  .optional();

/**
 * The runtime values `locks-paykit` mode always depends on. The mode may only activate
 * when each required value is EXPLICITLY configured — the localhost defaults exist for
 * local development of the other modes and must never silently become a real payment
 * deployment's endpoints. `locksUrl` is additionally required for embedded full-Market
 * deployments; standalone and single-seller deployments may omit `PUBKY_RUNTIME_LOCKS_URL`
 * when Locks is not configured.
 */
export const LOCKS_PAYKIT_REQUIRED_CONFIG_KEYS = ['marketplaceUrl', 'locksUrl', 'paykitSetupUrl'] as const;
const LOCKS_PAYKIT_CORE_CONFIG_KEYS = ['marketplaceUrl', 'paykitSetupUrl'] as const;

/**
 * Fail-closed activation gate for `locks-paykit` mode, applied to BOTH env-input schemas
 * (strict deployed parse and lenient dev parse) BEFORE defaults are layered, so "explicitly
 * set" is checkable. A partial payment-rail configuration makes the whole config parse fail
 * loudly — the deployment refuses to start rather than pointing real-payment flows at
 * defaulted URLs. `unavailable` remains the schema default when the mode is unset.
 *
 * Secrets are deliberately NOT part of the client config: the Locks verification keys
 * (`LOCKS_BUNDLE_ENCRYPTION_KEY`, `LOCKS_LOOKUP_HMAC_KEY`) belong to the transaction
 * service, which itself fails closed at startup on partial `LOCKS_*` configuration and
 * refuses `payment.register_locks` when verification is not enabled.
 */
function validateLocksPaykitEnvInput(
  input: Partial<Record<(typeof LOCKS_PAYKIT_REQUIRED_CONFIG_KEYS)[number], unknown>> & {
    commerceAdapterMode?: CommerceAdapterMode;
    embedded?: boolean;
    storeSeller?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (input.commerceAdapterMode !== 'locks-paykit') return;
  const requiredKeys = input.embedded === true ? LOCKS_PAYKIT_REQUIRED_CONFIG_KEYS : LOCKS_PAYKIT_CORE_CONFIG_KEYS;
  for (const key of requiredKeys) {
    const value = input[key];
    if (typeof value !== 'string' || value.trim() === '') {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `commerceAdapterMode=locks-paykit requires ${PUBKY_RUNTIME_ENV_NAMES[key]} to be explicitly set; real-payment mode never activates on defaulted URLs.`,
      });
    }
  }
}

/** Auction length the listing studio offers when no override is set: 7 days. */
export const DEFAULT_AUCTION_DURATION_MINUTES = 7 * 24 * 60;
/** Shortest auction a production deploy may offer; shorter ones are a staging test aid. */
export const MIN_PRODUCTION_AUCTION_DURATION_MINUTES = 24 * 60;

/**
 * Short auctions exist so staging can reach the auction close and the winner's
 * payment window within a test run. A multi-seller production deploy refuses
 * them so a staging value copied into production config fails the parse instead
 * of going live; single-seller stores (`PUBKY_RUNTIME_STORE_SELLER` or
 * `PUBKY_RUNTIME_STORE_MODE=single_seller`) may still configure shorter flash
 * auctions explicitly.
 */
function validateAuctionDurationsEnvInput(
  input: { deployEnv?: DeployEnv; auctionDurationsMinutes?: number[]; storeSeller?: string; storeMode?: StoreMode },
  ctx: z.RefinementCtx,
): void {
  if (
    input.deployEnv !== 'production' ||
    !input.auctionDurationsMinutes ||
    input.storeSeller ||
    input.storeMode === 'single_seller'
  ) {
    return;
  }
  if (input.auctionDurationsMinutes.every((minutes) => minutes >= MIN_PRODUCTION_AUCTION_DURATION_MINUTES)) return;
  ctx.addIssue({
    code: 'custom',
    path: ['auctionDurationsMinutes'],
    message: `${PUBKY_RUNTIME_ENV_NAMES.auctionDurationsMinutes} below ${MIN_PRODUCTION_AUCTION_DURATION_MINUTES} minutes is only allowed when ${PUBKY_RUNTIME_ENV_NAMES.deployEnv}=staging.`,
  });
}

/**
 * Upstream pubky/paykit-server rejects every `/setup` query parameter except
 * `return_to` and `state`, so `paykitServerApi=upstream` needs the creator
 * parameter explicitly off. Unset counts as on (the fork default) and fails.
 * The other way round, the creator parameter off only fits upstream: the fork
 * requires it, and a fork-mode Shop reads seller readiness from a route
 * upstream Paykit does not serve, so it would offer initial setup to every
 * seller.
 */
function validatePaykitServerApiEnvInput(
  input: { paykitServerApi?: PaykitServerApi; paykitSetupCreatorParam?: boolean },
  ctx: z.RefinementCtx,
): void {
  if (input.paykitServerApi === 'upstream') {
    if (input.paykitSetupCreatorParam === false) return;
    ctx.addIssue({
      code: 'custom',
      path: ['paykitSetupCreatorParam'],
      message: `paykitServerApi=upstream requires ${PUBKY_RUNTIME_ENV_NAMES.paykitSetupCreatorParam}=false; upstream Paykit rejects the creator parameter.`,
    });
    return;
  }
  if (input.paykitSetupCreatorParam !== false) return;
  ctx.addIssue({
    code: 'custom',
    path: ['paykitServerApi'],
    message: `${PUBKY_RUNTIME_ENV_NAMES.paykitSetupCreatorParam}=false requires ${PUBKY_RUNTIME_ENV_NAMES.paykitServerApi}=upstream; the fork Paykit needs the creator parameter.`,
  });
}

/**
 * Store mode serves one seller's shop, top level, on the seller's own origin. The embedded build
 * runs inside pubky.app's chrome as the whole Market, and allowing framers turns a framed page
 * into an embedded one, so store mode takes neither.
 */
function validateStoreModeEnvInput(
  input: {
    storeSeller?: string;
    storeMode?: StoreMode;
    embedded?: boolean;
    frameAncestors?: string[];
    marketplaceGrantSessionEnabled?: boolean;
    marketplaceUrl?: string;
  },
  ctx: z.RefinementCtx,
  allowLoopbackHttp: boolean,
): void {
  const claimMode = input.storeMode === 'single_seller' && input.storeSeller === undefined;
  if (input.storeSeller === undefined && input.storeMode === undefined) return;
  const modeKey = claimMode ? 'storeMode' : 'storeSeller';
  const modeName = claimMode
    ? `${PUBKY_RUNTIME_ENV_NAMES.storeMode}=single_seller without ${PUBKY_RUNTIME_ENV_NAMES.storeSeller} (claim mode)`
    : `${PUBKY_RUNTIME_ENV_NAMES.storeSeller} (store mode)`;
  if (input.embedded === true) {
    ctx.addIssue({
      code: 'custom',
      path: [modeKey],
      message: `${modeName} cannot be combined with ${PUBKY_RUNTIME_ENV_NAMES.embedded}=true.`,
    });
  }
  if (input.frameAncestors !== undefined && input.frameAncestors.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: [modeKey],
      message: `${modeName} cannot be combined with ${PUBKY_RUNTIME_ENV_NAMES.frameAncestors}; a store is not framed.`,
    });
  }
  if (!claimMode) return;
  if (input.marketplaceGrantSessionEnabled !== true) {
    ctx.addIssue({
      code: 'custom',
      path: ['storeMode'],
      message: `${modeName} requires ${PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled}=true.`,
    });
  }
  const marketplaceUrl = input.marketplaceUrl;
  let validOrigin = false;
  if (marketplaceUrl !== undefined) {
    try {
      const url = new URL(marketplaceUrl);
      const exactOrigin = url.origin === marketplaceUrl;
      const loopback =
        allowLoopbackHttp &&
        url.protocol === 'http:' &&
        (LOCAL_DEV_HOSTNAMES.has(url.hostname) || url.hostname === '[::1]');
      validOrigin = exactOrigin && (url.protocol === 'https:' || loopback);
    } catch {
      validOrigin = false;
    }
  }
  if (!validOrigin) {
    ctx.addIssue({
      code: 'custom',
      path: ['storeMode'],
      message: `${modeName} requires ${PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl} to be an exact https:// origin${allowLoopbackHttp ? ', or a loopback http:// origin in local development and tests' : ''}.`,
    });
  }
}

/** Production Pubky HTTP relay host. A staging deploy never hands it to a signer. */
export const PRODUCTION_HTTP_RELAY_HOST = 'httprelay.pubky.app';

/**
 * A deployed staging container must name its own relay and FX source: the
 * relay must not be production's, and the FX source has no default, because
 * the schema default is Bitkit's production feed. Strict (deployed) parse only;
 * local dev keeps its staging defaults.
 */
function validateStagingEndpointsEnvInput(
  input: { deployEnv?: DeployEnv; defaultHttpRelay?: string; exchangeRateApi?: string },
  ctx: z.RefinementCtx,
): void {
  if (input.deployEnv !== 'staging') return;
  if (input.exchangeRateApi === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['exchangeRateApi'],
      message: `${PUBKY_RUNTIME_ENV_NAMES.deployEnv}=staging requires ${PUBKY_RUNTIME_ENV_NAMES.exchangeRateApi} to be explicitly set; staging never falls back to the production FX source.`,
    });
  }
  if (input.defaultHttpRelay && URL.canParse(input.defaultHttpRelay)) {
    if (new URL(input.defaultHttpRelay).hostname === PRODUCTION_HTTP_RELAY_HOST) {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultHttpRelay'],
        message: `${PUBKY_RUNTIME_ENV_NAMES.deployEnv}=staging must not use the production HTTP relay (${PRODUCTION_HTTP_RELAY_HOST}) in ${PUBKY_RUNTIME_ENV_NAMES.defaultHttpRelay}.`,
      });
    }
  }
}

/**
 * Defaults for trace and Replay rates, applied by every runtime parse path.
 * sentrySampleRate stays optional: SDK initialization selects its error-event
 * default from the resolved Sentry environment, independently of deployment identity.
 */
export const SENTRY_RUNTIME_DEFAULTS = {
  sentryTracesSampleRate: 0.1,
  sentryReplaysSessionSampleRate: 0.0,
  sentryReplaysOnErrorSampleRate: 1.0,
} as const;

export const APP_RUNTIME_DEFAULTS = {
  notificationPollIntervalMs: 8888,
  notificationPollOnStart: true,
  notificationRespectPageVisibility: true,
  ttlPostMs: 300_000,
  ttlUserMs: 600_000,
  ttlBatchIntervalMs: 5_000,
  ttlPostMaxBatchSize: 20,
  ttlUserMaxBatchSize: 20,
  ttlRetryDelayMs: 60_000,
  moderationId: 'nto4u7kkagk5hfjk4wgueemzy61nssic811hid1ty9u81uatmqzy',
  moderatedTags: ['nudity'],
  auctionDurationsMinutes: [DEFAULT_AUCTION_DURATION_MINUTES],
  exchangeRateApi: 'https://rates.bitkit.to/api/fx/rates/btc',
  marketplaceUrl: 'http://localhost:3100',
  marketplaceTagsBackfilled: false,
  paykitSetupUrl: 'http://localhost:3102/setup',
  paykitSetupCreatorParam: true,
  paykitServerApi: 'fork' as PaykitServerApi,
  commerceAdapterMode: 'unavailable' as CommerceAdapterMode,
  commercePollIntervalMs: 5_000,
  marketplaceGrantFlowEnabled: false,
  marketplaceGrantSessionEnabled: false,
  marketplaceGrantPollMilliseconds: 1_000,
  passportSignIn: true,
  usdtPaymentsEnabled: false,
  storeSyncEnabled: false,
  euFenceEnabled: false,
  digitalRegionBlockEnabled: false,
  clientRegionHeader: 'x-client-region',
  frameAncestors: [] as string[],
  embedded: false,
  privEncryptionKeys: false,
  passportPrivEncryptionKeys: false,
  privEncryptionKeysHomeservers: [] as string[],
  marketplaceTrustedAttestors: [] as MarketplaceTrustedAttestor[],
  previewImage: '/preview.webp',
  siteName: 'Pubky Market',
  locale: 'en_US',
  author: 'Pubky Team',
  keywords: 'pubky, social media, decentralized, key, pkarr, pubky core',
  type: 'website',
  creator: '@getpubky',
  defaultUrl: 'https://pubky.app',
  pubkyRingUrl: 'https://pubkyring.app/',
  pubkyCoreUrl: 'https://pubky.org',
  nexusScoutUrl: 'https://nexus-scout.pubky.app',
  twitterUrl: 'https://x.com/pubky',
  twitterGetpubkyUrl: 'https://x.com/getpubky',
  telegramUrl: 'https://t.me/pubkychat',
  githubUrl: 'https://github.com/pubky',
  email: 'hello@pubky.com',
  appStoreUrl: 'https://apps.apple.com/app/pubky-ring/id6739356756',
  playStoreUrl: 'https://play.google.com/store/apps/details?id=to.pubky.ring&pcampaignid=web_share',
} as const;

// ---------------------------------------------------------------------------
// App-facing config shape
// ---------------------------------------------------------------------------

/**
 * REQUIRED tier: environment-specific network values. A deployed container must set all of
 * them (see `runtimeEnvInputSchema`), except that a store needs no Nexus or CDN URL (see
 * {@link runtimeConfigValueSchema}).
 */
export const networkConfigValueSchema = z.object({
  nexusUrl: urlValue.optional(),
  cdnUrl: urlValue.optional(),
  homeserver: homeserverValue,
  /** Homeserver HTTP base URL: the homeserver pubkey has no resolvable HTTPS endpoint (pubky-core#410) */
  homeserverUrl: urlValue,
  homegateUrl: urlValue,
  defaultHttpRelay: urlValue,
  pkarrRelays: pkarrRelaysValue,
  testnet: testnetValue,
  deployEnv: deployEnvValue,
});

export type NetworkRuntimeConfig = z.infer<typeof networkConfigValueSchema>;

const runtimeConfigObjectSchema = networkConfigValueSchema.extend({
  /** Sentry DSN shared by browser/server/edge. Absent/empty disables Sentry entirely. */
  sentryDsn: urlValue.optional(),
  /** Environment tag attached to every Sentry event. Absent falls back to NODE_ENV (see sentry.ts). */
  sentryEnvironment: z.string().min(1).optional(),
  /** Error-event sampling; absent selects 0.1 on staging and 1 elsewhere at SDK init. */
  sentrySampleRate: sampleRateValue.optional(),
  sentryTracesSampleRate: sampleRateValue.default(SENTRY_RUNTIME_DEFAULTS.sentryTracesSampleRate),
  sentryReplaysSessionSampleRate: sampleRateValue.default(SENTRY_RUNTIME_DEFAULTS.sentryReplaysSessionSampleRate),
  sentryReplaysOnErrorSampleRate: sampleRateValue.default(SENTRY_RUNTIME_DEFAULTS.sentryReplaysOnErrorSampleRate),
  notificationPollIntervalMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.notificationPollIntervalMs),
  notificationPollOnStart: z.boolean().default(APP_RUNTIME_DEFAULTS.notificationPollOnStart),
  notificationRespectPageVisibility: z.boolean().default(APP_RUNTIME_DEFAULTS.notificationRespectPageVisibility),
  ttlPostMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlPostMs),
  ttlUserMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlUserMs),
  ttlBatchIntervalMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlBatchIntervalMs),
  ttlPostMaxBatchSize: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlPostMaxBatchSize),
  ttlUserMaxBatchSize: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlUserMaxBatchSize),
  ttlRetryDelayMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.ttlRetryDelayMs),
  moderationId: pubkyValue.optional(),
  moderatedTags: z.array(nonEmptyStringValue).default([...APP_RUNTIME_DEFAULTS.moderatedTags]),
  /** Auction lengths the listing studio offers, in minutes; the first is preselected. */
  auctionDurationsMinutes: z
    .array(positiveIntValue)
    .min(1)
    .default([...APP_RUNTIME_DEFAULTS.auctionDurationsMinutes]),
  exchangeRateApi: urlValue.default(APP_RUNTIME_DEFAULTS.exchangeRateApi),
  marketplaceUrl: urlValue.default(APP_RUNTIME_DEFAULTS.marketplaceUrl),
  /**
   * Marketplace-only Nexus override. The official Nexus deployments do not
   * serve the marketplace index endpoints (`v0/stream/listings`), which live
   * on a dedicated marketplace-indexing Nexus deployed separately. When set,
   * ONLY commerce/marketplace Nexus reads go here; every social surface keeps
   * using `nexusUrl`. Absent means marketplace reads use `nexusUrl` too (see
   * `getMarketplaceNexusUrl`).
   */
  marketplaceNexusUrl: urlValue.optional(),
  /** The social Nexus has replayed historical listing and shop tags for this deployment. */
  marketplaceTagsBackfilled: z.boolean().default(APP_RUNTIME_DEFAULTS.marketplaceTagsBackfilled),
  /**
   * The inbox ping service used by chat for first contact and wake-ups.
   * Absent means chat runs on homeserver streams and polling alone.
   * `inboxAudience` is the audience string the deployment expects in
   * session proofs; it defaults to `inboxUrl`.
   */
  inboxUrl: urlValue.optional(),
  inboxAudience: nonEmptyStringValue.optional(),
  /**
   * Lock Server URL for Locks-gated digital checkout (`locks-paykit` mode).
   * Absent means Locks payments are disabled rather than falling back to loopback.
   */
  locksUrl: urlValue.optional(),
  paykitSetupUrl: urlValue.default(APP_RUNTIME_DEFAULTS.paykitSetupUrl),
  /**
   * Whether the Paykit `/setup` iframe URL carries `creator`. The
   * BitcoinErrorLog paykit-server fork requires it; upstream
   * pubky/paykit-server rejects every query parameter except `return_to`
   * and `state`. Switch it together with `paykitSetupUrl`.
   */
  paykitSetupCreatorParam: z.boolean().default(APP_RUNTIME_DEFAULTS.paykitSetupCreatorParam),
  /** Fork or upstream Paykit Server API; see {@link PaykitServerApi}. */
  paykitServerApi: paykitServerApiValue.default(APP_RUNTIME_DEFAULTS.paykitServerApi),
  commerceAdapterMode: commerceAdapterModeValue.default(APP_RUNTIME_DEFAULTS.commerceAdapterMode),
  commercePollIntervalMs: positiveIntValue.default(APP_RUNTIME_DEFAULTS.commercePollIntervalMs),
  marketplaceGrantFlowEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.marketplaceGrantFlowEnabled),
  /**
   * Mint the marketplace session from the Shop's own sign-in grant (a custom
   * proof plus a homeserver proof document), so a grant-backed seller never
   * sees "Enable selling". Needs the service's `MARKETPLACE_GRANT_SESSION_ENABLED`.
   */
  marketplaceGrantSessionEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.marketplaceGrantSessionEnabled),
  marketplaceGrantPollMilliseconds: positiveIntValue
    .min(750)
    .max(5_000)
    .default(APP_RUNTIME_DEFAULTS.marketplaceGrantPollMilliseconds),
  /**
   * Whether the Shop offers Pubky Passport ("Continue with Google"). Runtime
   * rollback: `false` hides every Passport entry point without a rebuild — the
   * sign-in button and the Passport purchase approval. A Passport sign-in that
   * is already active stays signed in, but its purchase approval is refused
   * with the grant-session copy, as for a Bitkit sign-in with the grant flow off.
   * A store also needs `passportUrl` (see `getPassportSignInEnabled`).
   */
  passportSignIn: z.boolean().default(APP_RUNTIME_DEFAULTS.passportSignIn),
  /**
   * Shop-side switch for USDT payments (docs/ecommerce/usdt-payments.md). Off
   * by default. A USDT surface appears only when this is on AND the service
   * reports `usdt_payments.available` on `/health`; off hides every USDT offer
   * without a service deploy. It never gates the display of an existing USDT order.
   */
  usdtPaymentsEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.usdtPaymentsEnabled),
  /**
   * Shop-side switch for syncing linked listings with a connected Shopify store
   * (docs/ecommerce/store-connections.md, "Product sync"). Off by default. On, the Store connections
   * page shows the Shopify changes review and the Sync table, the Shop applies store text and a product
   * the store stopped selling when the page opens, and the listing editor shows the parts that follow the
   * store read-only. Off hides all of it and applies nothing, without a service deploy.
   */
  storeSyncEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.storeSyncEnabled),
  /**
   * Shop-side switch for the EU scope fence (legal launch plan C2-C4), mirroring the
   * marketplace service's `EU_FENCE_ENABLED`. Off by default. On, the Shop asks the buyer
   * for their country where no address supplies it, sends it with every selling command,
   * shows business and undeclared sellers as unavailable to EU and UK buyers, and shows sellers
   * their annual-limit counters. The seller declaration and the consumer-law copy do not
   * depend on it.
   */
  euFenceEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.euFenceEnabled),
  /**
   * Shop-side switch for holding back digital items from buyers in the EU-27 and GB
   * (legal launch plan C3b), mirroring the service's `DIGITAL_REGION_BLOCK_ENABLED`.
   * Independent of `euFenceEnabled`. Off by default; ON for launch.
   */
  digitalRegionBlockEnabled: z.boolean().default(APP_RUNTIME_DEFAULTS.digitalRegionBlockEnabled),
  /**
   * Per-region commerce modes for the Shop (`SELECTOR=MODE` list; selectors are ISO alpha-2 codes,
   * `EU` or `UNKNOWN`; modes are `open`, `nuanced`, `blocked`; `none` opens everything), mirroring
   * the service's `REGION_MODES`. Unset, the two flags above decide (EU and GB nuanced); once set it
   * wins and they are ignored. See `@/libs/commerce/region-modes`.
   */
  regionModes: regionModesValue.optional(),
  /**
   * The request header the edge sets to the visitor's country, read by the Shop's
   * `/api/marketplace/client-region` route. Mirrors the service's `CLIENT_COUNTRY_HEADER`.
   */
  clientRegionHeader: clientRegionHeaderValue.default(APP_RUNTIME_DEFAULTS.clientRegionHeader),
  /**
   * Pubky Passport origin override. Absent means the Passport deployment that
   * signs users up on this deploy's homeserver (see `getPassportOrigin`).
   */
  passportUrl: passportUrlValue.optional(),
  /**
   * Origins allowed to frame the Shop (`Content-Security-Policy: frame-ancestors`). Empty (the
   * default) denies framing everywhere, as before. See `src/libs/security/headers.ts`.
   */
  frameAncestors: z.array(frameAncestorValue).default([...APP_RUNTIME_DEFAULTS.frameAncestors]),
  /**
   * Force the embedded layout and behaviour (no Shop header/footer, top-window navigation, no
   * service worker) even when the page is not detected as framed. Framed pages are detected
   * without this flag. See `src/libs/embedded/embedded.ts`.
   */
  embedded: z.boolean().default(APP_RUNTIME_DEFAULTS.embedded),
  /**
   * Whether this origin's pre-namespace browser storage (`franky`, `auth-store`, ...) belongs
   * to the Shop and is migrated into the Shop namespace. Absent means "yes unless the Shop is
   * mounted under a base path" (see `getStorageAdoptLegacy`).
   */
  storageAdoptLegacy: z.boolean().optional(),
  /**
   * The path the host app serves the Shop at for people (`/shop` on pubky.app), when the build is
   * mounted elsewhere (`NEXT_PUBLIC_BASE_PATH=/shop-embed`, the same-origin iframe target). Share
   * links, canonical and Open Graph URLs and returns that land top-level use it; assets, API calls
   * and the Passport popup return stay on the mount path. Absent means the mount path itself
   * (see `getShopPublicPath`).
   */
  shopPublicPath: shopPublicPathValue.optional(),
  /**
   * Store mode: the one seller this deployment serves (a z-base-32 Pubky). Set, the Shop is that
   * seller's store: `/` opens their shop and routes outside it return 404 (see
   * `src/app/store-route-policy.ts`). A pin implies single-seller mode; without a pin, `storeMode`
   * may enable claiming. With neither value the full Market runs as before.
   */
  storeSeller: pubkyValue.optional(),
  /** Single-seller mode without a seller pin enables first-boot claiming. */
  storeMode: storeModeValue.optional(),
  /**
   * Whether the Shop's grant sign-in asks the signer for the `e` action on
   * `/priv/pubky.app/marketplace/` (priv-encryption Phase 4), so the user's
   * data key is wrapped under a key only the signer can derive. Off by
   * default: a homeserver without scoped-key support rejects the grant after
   * the user has approved it. Also requires the deploy's homeserver to be
   * listed in `privEncryptionKeysHomeservers`.
   */
  privEncryptionKeys: z.boolean().default(APP_RUNTIME_DEFAULTS.privEncryptionKeys),
  /**
   * Like `privEncryptionKeys`, for the Pubky Passport sign-in only. Passport
   * (v1.2.0 and later) answers `e` with selective approval, so it can ask for
   * scoped keys while signers that cannot answer `e` keep the plain grant.
   * Off by default; also requires the deploy's homeserver to be listed in
   * `privEncryptionKeysHomeservers`.
   */
  passportPrivEncryptionKeys: z.boolean().default(APP_RUNTIME_DEFAULTS.passportPrivEncryptionKeys),
  /**
   * Public keys (in the form of `homeserver`) of the homeservers known to run a release with
   * scoped encryption keys. The homeserver does not advertise the capability
   * in `/info`, so the operator lists it here once it is deployed. The `e`
   * request is made only while the deploy's configured homeserver is listed.
   */
  privEncryptionKeysHomeservers: z
    .array(homeserverValue)
    .default([...APP_RUNTIME_DEFAULTS.privEncryptionKeysHomeservers]),
  /** Client id of the Shop's grant sign-in. Absent means `SHOP_GRANT_CLIENT_ID` in `src/config/app.ts`. */
  shopGrantClientId: shopGrantClientIdValue.optional(),
  /**
   * Review attestors this deployment trusts in addition to the compiled
   * defaults (`MARKETPLACE_TRUSTED_ATTESTOR_DEFAULTS` in `src/config/commerce.ts`).
   * Empty by default.
   */
  marketplaceTrustedAttestors: z
    .array(marketplaceTrustedAttestorValue)
    .default(() => [...APP_RUNTIME_DEFAULTS.marketplaceTrustedAttestors]),
  plausibleDomain: nonEmptyStringValue.optional(),
  plausibleScriptUrl: urlValue.optional(),
  previewImage: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.previewImage),
  siteName: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.siteName),
  locale: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.locale),
  author: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.author),
  keywords: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.keywords),
  type: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.type),
  creator: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.creator),
  defaultUrl: urlValue.default(APP_RUNTIME_DEFAULTS.defaultUrl),
  pubkyRingUrl: urlValue.default(APP_RUNTIME_DEFAULTS.pubkyRingUrl),
  pubkyCoreUrl: urlValue.default(APP_RUNTIME_DEFAULTS.pubkyCoreUrl),
  nexusScoutUrl: urlValue.default(APP_RUNTIME_DEFAULTS.nexusScoutUrl),
  twitterUrl: urlValue.default(APP_RUNTIME_DEFAULTS.twitterUrl),
  twitterGetpubkyUrl: urlValue.default(APP_RUNTIME_DEFAULTS.twitterGetpubkyUrl),
  telegramUrl: urlValue.default(APP_RUNTIME_DEFAULTS.telegramUrl),
  githubUrl: urlValue.default(APP_RUNTIME_DEFAULTS.githubUrl),
  email: nonEmptyStringValue.default(APP_RUNTIME_DEFAULTS.email),
  appStoreUrl: urlValue.default(APP_RUNTIME_DEFAULTS.appStoreUrl),
  playStoreUrl: urlValue.default(APP_RUNTIME_DEFAULTS.playStoreUrl),
});

function isSingleSellerStore(config: { storeSeller?: string; storeMode?: StoreMode }): boolean {
  return config.storeSeller !== undefined || config.storeMode === 'single_seller';
}

type IndexUrlFields = {
  storeSeller?: string;
  storeMode?: StoreMode;
  nexusUrl?: string;
  cdnUrl?: string;
  marketplaceNexusUrl?: string;
};

const INDEX_URL_KEYS = ['nexusUrl', 'cdnUrl', 'marketplaceNexusUrl'] as const;

type WithoutIndexUrls<T> = Omit<T, (typeof INDEX_URL_KEYS)[number]> &
  Partial<Pick<T, Extract<keyof T, (typeof INDEX_URL_KEYS)[number]>>>;

function requireIndexUrlsOutsideStore(config: IndexUrlFields, ctx: z.RefinementCtx): void {
  if (isSingleSellerStore(config)) return;
  for (const key of ['nexusUrl', 'cdnUrl'] as const) {
    if (config[key] !== undefined) continue;
    ctx.addIssue({
      code: 'custom',
      path: [key],
      message: `${PUBKY_RUNTIME_ENV_NAMES[key]} is required unless ${PUBKY_RUNTIME_ENV_NAMES.storeSeller} or ${PUBKY_RUNTIME_ENV_NAMES.storeMode}=single_seller (store mode) is set.`,
    });
  }
}

/**
 * A store reads every profile, shop and listing from its owner's homeserver, so it drops the
 * index URLs even when they are set: no Nexus or CDN URL can be built from a store's config.
 */
function dropIndexUrlsInStore<T extends IndexUrlFields>(config: T): WithoutIndexUrls<T> {
  if (!isSingleSellerStore(config)) return config;
  const stripped: WithoutIndexUrls<T> = { ...config };
  for (const key of INDEX_URL_KEYS) delete stripped[key];
  return stripped;
}

/**
 * Parsed runtime config (required network tier + optional/defaulted public tiers).
 * Validates `window.__PUBKY_CONFIG__`. The Nexus and CDN URLs are required for the full Market;
 * a store (`storeSeller` set or `storeMode=single_seller`) never holds them, nor the marketplace Nexus URL.
 */
export const runtimeConfigValueSchema = runtimeConfigObjectSchema
  .superRefine(requireIndexUrlsOutsideStore)
  .transform(dropIndexUrlsInStore);

const lenientRuntimeConfigValueSchema = runtimeConfigObjectSchema
  .extend({
    // The lenient env parse always fills them with staging defaults; a store still drops them.
    nexusUrl: urlValue,
    cdnUrl: urlValue,
    // Zod v4 `.default()` bypasses validation; `.prefault()` sends the staging fallback through pubkyValue.
    moderationId: pubkyValue.prefault(APP_RUNTIME_DEFAULTS.moderationId),
  })
  .superRefine(requireIndexUrlsOutsideStore)
  .transform(dropIndexUrlsInStore);

export type RuntimeConfig = z.infer<typeof runtimeConfigValueSchema>;

/**
 * Strict env-input schema (string inputs -> parsed `RuntimeConfig`). NO defaults for the
 * required network tier: a missing value THROWS. Used for the production parse of
 * `PUBKY_RUNTIME_*` so partial deploy config fails loudly instead of silently resolving to a
 * staging URL. Optional public values stay optional here (for example, absent moderationId
 * disables moderation behavior; absent Sentry DSN disables Sentry).
 */
export const runtimeEnvInputSchema = z
  .object({
    nexusUrl: optionalUrlFromString,
    cdnUrl: optionalUrlFromString,
    homeserver: homeserverValue,
    homeserverUrl: urlValue,
    homegateUrl: urlValue,
    defaultHttpRelay: urlValue,
    pkarrRelays: pkarrRelaysFromString,
    testnet: testnetFromString,
    deployEnv: deployEnvValue,
    sentryDsn: optionalTrimmedString,
    sentryEnvironment: optionalTrimmedString,
    sentrySampleRate: sampleRateFromString,
    sentryTracesSampleRate: sampleRateFromString,
    sentryReplaysSessionSampleRate: sampleRateFromString,
    sentryReplaysOnErrorSampleRate: sampleRateFromString,
    notificationPollIntervalMs: optionalPositiveIntFromString,
    notificationPollOnStart: optionalBooleanFromString,
    notificationRespectPageVisibility: optionalBooleanFromString,
    ttlPostMs: optionalPositiveIntFromString,
    ttlUserMs: optionalPositiveIntFromString,
    ttlBatchIntervalMs: optionalPositiveIntFromString,
    ttlPostMaxBatchSize: optionalPositiveIntFromString,
    ttlUserMaxBatchSize: optionalPositiveIntFromString,
    ttlRetryDelayMs: optionalPositiveIntFromString,
    moderationId: optionalTrimmedString,
    moderatedTags: optionalStringArrayFromString('MODERATED_TAGS'),
    auctionDurationsMinutes: optionalPositiveIntArrayFromString('PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES'),
    exchangeRateApi: optionalUrlFromString,
    marketplaceUrl: optionalUrlFromString,
    marketplaceNexusUrl: optionalUrlFromString,
    marketplaceTagsBackfilled: optionalBooleanFromString,
    inboxUrl: optionalUrlFromString,
    inboxAudience: optionalTrimmedString,
    locksUrl: optionalUrlFromString,
    paykitSetupUrl: optionalUrlFromString,
    paykitSetupCreatorParam: optionalBooleanFromString,
    paykitServerApi: paykitServerApiValue.optional(),
    commerceAdapterMode: commerceAdapterModeValue.optional(),
    commercePollIntervalMs: optionalPositiveIntFromString,
    marketplaceGrantFlowEnabled: optionalBooleanFromString,
    marketplaceGrantSessionEnabled: optionalBooleanFromString,
    marketplaceGrantPollMilliseconds: optionalPositiveIntFromString,
    passportSignIn: optionalBooleanFromString,
    usdtPaymentsEnabled: optionalBooleanFromString,
    storeSyncEnabled: optionalBooleanFromString,
    euFenceEnabled: optionalBooleanFromString,
    digitalRegionBlockEnabled: optionalBooleanFromString,
    regionModes: optionalRegionModesFromString,
    clientRegionHeader: optionalClientRegionHeaderFromString,
    passportUrl: optionalPassportUrlFromString,
    frameAncestors: optionalFrameAncestorsFromString(false),
    embedded: optionalBooleanFromString,
    storageAdoptLegacy: optionalBooleanFromString,
    shopPublicPath: optionalShopPublicPathFromString,
    storeSeller: optionalStoreSellerFromString,
    storeMode: optionalStoreModeFromString,
    privEncryptionKeys: optionalBooleanFromString,
    passportPrivEncryptionKeys: optionalBooleanFromString,
    privEncryptionKeysHomeservers: optionalHomeserverArrayFromString('PRIV_ENCRYPTION_KEYS_HOMESERVERS'),
    shopGrantClientId: optionalShopGrantClientIdFromString,
    marketplaceTrustedAttestors: optionalTrustedAttestorsFromString,
    plausibleDomain: optionalTrimmedString,
    plausibleScriptUrl: optionalUrlFromString,
    previewImage: optionalTrimmedString,
    siteName: optionalTrimmedString,
    locale: optionalTrimmedString,
    author: optionalTrimmedString,
    keywords: optionalTrimmedString,
    type: optionalTrimmedString,
    creator: optionalTrimmedString,
    defaultUrl: optionalUrlFromString,
    pubkyRingUrl: optionalUrlFromString,
    pubkyCoreUrl: optionalUrlFromString,
    nexusScoutUrl: optionalUrlFromString,
    twitterUrl: optionalUrlFromString,
    twitterGetpubkyUrl: optionalUrlFromString,
    telegramUrl: optionalUrlFromString,
    githubUrl: optionalUrlFromString,
    email: optionalTrimmedString,
    appStoreUrl: optionalUrlFromString,
    playStoreUrl: optionalUrlFromString,
  })
  .superRefine(validateLocksPaykitEnvInput)
  .superRefine(validatePaykitServerApiEnvInput)
  .superRefine(validateAuctionDurationsEnvInput)
  .superRefine(validateStagingEndpointsEnvInput)
  .superRefine((input, ctx) => validateStoreModeEnvInput(input, ctx, false))
  .pipe(runtimeConfigValueSchema);

/**
 * Canonical staging defaults for the required network tier (single source of truth, parsed shape).
 */
export const NETWORK_RUNTIME_DEFAULTS: Required<NetworkRuntimeConfig> = {
  nexusUrl: 'https://nexus.staging.pubky.app',
  cdnUrl: 'https://nexus.staging.pubky.app/static',
  homeserver: 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy',
  homeserverUrl: 'https://homeserver.staging.pubky.app',
  homegateUrl: 'https://homegate.staging.pubky.app',
  defaultHttpRelay: 'https://httprelay.staging.pubky.app/inbox',
  pkarrRelays: ['https://pkarr.pubky.app', 'https://pkarr.pubky.org'],
  testnet: false,
  deployEnv: 'staging',
};

/**
 * Env-input schema WITH staging defaults layered. Used only by the lenient dev/test parse of
 * `PUBKY_RUNTIME_*` (never for the strict deployed/required-mode parse).
 */
export const runtimeEnvInputSchemaWithDefaults = z
  .object({
    nexusUrl: optionalUrlFromString.transform((value) => value ?? NETWORK_RUNTIME_DEFAULTS.nexusUrl),
    cdnUrl: optionalUrlFromString.transform((value) => value ?? NETWORK_RUNTIME_DEFAULTS.cdnUrl),
    homeserver: homeserverValue.default(NETWORK_RUNTIME_DEFAULTS.homeserver),
    homeserverUrl: urlValue.default(NETWORK_RUNTIME_DEFAULTS.homeserverUrl),
    homegateUrl: urlValue.default(NETWORK_RUNTIME_DEFAULTS.homegateUrl),
    defaultHttpRelay: urlValue.default(NETWORK_RUNTIME_DEFAULTS.defaultHttpRelay),
    pkarrRelays: z.string().default(JSON.stringify(NETWORK_RUNTIME_DEFAULTS.pkarrRelays)).pipe(pkarrRelaysFromString),
    testnet: z.string().default(String(NETWORK_RUNTIME_DEFAULTS.testnet)).pipe(testnetFromString),
    deployEnv: deployEnvValue.default(NETWORK_RUNTIME_DEFAULTS.deployEnv),
    sentryDsn: optionalTrimmedString,
    sentryEnvironment: optionalTrimmedString,
    sentrySampleRate: sampleRateFromString,
    sentryTracesSampleRate: sampleRateFromString,
    sentryReplaysSessionSampleRate: sampleRateFromString,
    sentryReplaysOnErrorSampleRate: sampleRateFromString,
    notificationPollIntervalMs: optionalPositiveIntFromString,
    notificationPollOnStart: optionalBooleanFromString,
    notificationRespectPageVisibility: optionalBooleanFromString,
    ttlPostMs: optionalPositiveIntFromString,
    ttlUserMs: optionalPositiveIntFromString,
    ttlBatchIntervalMs: optionalPositiveIntFromString,
    ttlPostMaxBatchSize: optionalPositiveIntFromString,
    ttlUserMaxBatchSize: optionalPositiveIntFromString,
    ttlRetryDelayMs: optionalPositiveIntFromString,
    moderationId: optionalTrimmedString,
    moderatedTags: optionalStringArrayFromString('MODERATED_TAGS'),
    auctionDurationsMinutes: optionalPositiveIntArrayFromString('PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES'),
    exchangeRateApi: optionalUrlFromString,
    marketplaceUrl: optionalUrlFromString,
    marketplaceNexusUrl: optionalUrlFromString,
    marketplaceTagsBackfilled: optionalBooleanFromString,
    inboxUrl: optionalUrlFromString,
    inboxAudience: optionalTrimmedString,
    locksUrl: optionalUrlFromString,
    paykitSetupUrl: optionalUrlFromString,
    paykitSetupCreatorParam: optionalBooleanFromString,
    paykitServerApi: paykitServerApiValue.optional(),
    commerceAdapterMode: commerceAdapterModeValue.optional(),
    commercePollIntervalMs: optionalPositiveIntFromString,
    marketplaceGrantFlowEnabled: optionalBooleanFromString,
    marketplaceGrantSessionEnabled: optionalBooleanFromString,
    marketplaceGrantPollMilliseconds: optionalPositiveIntFromString,
    passportSignIn: optionalBooleanFromString,
    usdtPaymentsEnabled: optionalBooleanFromString,
    storeSyncEnabled: optionalBooleanFromString,
    euFenceEnabled: optionalBooleanFromString,
    digitalRegionBlockEnabled: optionalBooleanFromString,
    regionModes: optionalRegionModesFromString,
    clientRegionHeader: optionalClientRegionHeaderFromString,
    passportUrl: optionalDevPassportUrlFromString,
    frameAncestors: optionalFrameAncestorsFromString(true),
    embedded: optionalBooleanFromString,
    storageAdoptLegacy: optionalBooleanFromString,
    shopPublicPath: optionalShopPublicPathFromString,
    storeSeller: optionalStoreSellerFromString,
    storeMode: optionalStoreModeFromString,
    privEncryptionKeys: optionalBooleanFromString,
    passportPrivEncryptionKeys: optionalBooleanFromString,
    privEncryptionKeysHomeservers: optionalHomeserverArrayFromString('PRIV_ENCRYPTION_KEYS_HOMESERVERS'),
    shopGrantClientId: optionalShopGrantClientIdFromString,
    marketplaceTrustedAttestors: optionalTrustedAttestorsFromString,
    plausibleDomain: optionalTrimmedString,
    plausibleScriptUrl: optionalUrlFromString,
    previewImage: optionalTrimmedString,
    siteName: optionalTrimmedString,
    locale: optionalTrimmedString,
    author: optionalTrimmedString,
    keywords: optionalTrimmedString,
    type: optionalTrimmedString,
    creator: optionalTrimmedString,
    defaultUrl: optionalUrlFromString,
    pubkyRingUrl: optionalUrlFromString,
    pubkyCoreUrl: optionalUrlFromString,
    nexusScoutUrl: optionalUrlFromString,
    twitterUrl: optionalUrlFromString,
    twitterGetpubkyUrl: optionalUrlFromString,
    telegramUrl: optionalUrlFromString,
    githubUrl: optionalUrlFromString,
    email: optionalTrimmedString,
    appStoreUrl: optionalUrlFromString,
    playStoreUrl: optionalUrlFromString,
  })
  .superRefine(validateLocksPaykitEnvInput)
  .superRefine(validatePaykitServerApiEnvInput)
  .superRefine(validateAuctionDurationsEnvInput)
  // The lenient schema is the existing local development and test boundary for loopback HTTP.
  .superRefine((input, ctx) => validateStoreModeEnvInput(input, ctx, true))
  .pipe(lenientRuntimeConfigValueSchema);

// ---------------------------------------------------------------------------
// Env-name <-> config-key mapping
// ---------------------------------------------------------------------------

/**
 * Runtime env var names (non-NEXT_PUBLIC, so Next does not inline them at build time).
 * Their VALUES are supplied at container runtime; they are PUBLIC values, not secrets.
 */
const NETWORK_RUNTIME_ENV_NAMES: Record<keyof NetworkRuntimeConfig, string> = {
  nexusUrl: 'PUBKY_RUNTIME_NEXUS_URL',
  cdnUrl: 'PUBKY_RUNTIME_CDN_URL',
  homeserver: 'PUBKY_RUNTIME_HOMESERVER',
  homeserverUrl: 'PUBKY_RUNTIME_HOMESERVER_URL',
  homegateUrl: 'PUBKY_RUNTIME_HOMEGATE_URL',
  defaultHttpRelay: 'PUBKY_RUNTIME_DEFAULT_HTTP_RELAY',
  pkarrRelays: 'PUBKY_RUNTIME_PKARR_RELAYS',
  testnet: 'PUBKY_RUNTIME_TESTNET',
  deployEnv: 'PUBKY_RUNTIME_ENV',
};

export const PUBKY_RUNTIME_ENV_NAMES: Record<keyof RuntimeConfig, string> = {
  ...NETWORK_RUNTIME_ENV_NAMES,
  sentryDsn: 'PUBKY_RUNTIME_SENTRY_DSN',
  sentryEnvironment: 'PUBKY_RUNTIME_SENTRY_ENVIRONMENT',
  sentrySampleRate: 'PUBKY_RUNTIME_SENTRY_SAMPLE_RATE',
  sentryTracesSampleRate: 'PUBKY_RUNTIME_SENTRY_TRACES_SAMPLE_RATE',
  sentryReplaysSessionSampleRate: 'PUBKY_RUNTIME_SENTRY_REPLAYS_SESSION_SAMPLE_RATE',
  sentryReplaysOnErrorSampleRate: 'PUBKY_RUNTIME_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE',
  notificationPollIntervalMs: 'PUBKY_RUNTIME_NOTIFICATION_POLL_INTERVAL_MS',
  notificationPollOnStart: 'PUBKY_RUNTIME_NOTIFICATION_POLL_ON_START',
  notificationRespectPageVisibility: 'PUBKY_RUNTIME_NOTIFICATION_RESPECT_PAGE_VISIBILITY',
  ttlPostMs: 'PUBKY_RUNTIME_TTL_POST_MS',
  ttlUserMs: 'PUBKY_RUNTIME_TTL_USER_MS',
  ttlBatchIntervalMs: 'PUBKY_RUNTIME_TTL_BATCH_INTERVAL_MS',
  ttlPostMaxBatchSize: 'PUBKY_RUNTIME_TTL_POST_MAX_BATCH_SIZE',
  ttlUserMaxBatchSize: 'PUBKY_RUNTIME_TTL_USER_MAX_BATCH_SIZE',
  ttlRetryDelayMs: 'PUBKY_RUNTIME_TTL_RETRY_DELAY_MS',
  moderationId: 'PUBKY_RUNTIME_MODERATION_ID',
  moderatedTags: 'PUBKY_RUNTIME_MODERATED_TAGS',
  auctionDurationsMinutes: 'PUBKY_RUNTIME_AUCTION_DURATIONS_MINUTES',
  exchangeRateApi: 'PUBKY_RUNTIME_EXCHANGE_RATE_API',
  marketplaceUrl: 'PUBKY_RUNTIME_MARKETPLACE_URL',
  marketplaceNexusUrl: 'PUBKY_RUNTIME_MARKETPLACE_NEXUS_URL',
  marketplaceTagsBackfilled: 'PUBKY_RUNTIME_MARKETPLACE_TAGS_BACKFILLED',
  inboxUrl: 'PUBKY_RUNTIME_INBOX_URL',
  inboxAudience: 'PUBKY_RUNTIME_INBOX_AUDIENCE',
  locksUrl: 'PUBKY_RUNTIME_LOCKS_URL',
  paykitSetupUrl: 'PUBKY_RUNTIME_PAYKIT_SETUP_URL',
  paykitSetupCreatorParam: 'PUBKY_RUNTIME_PAYKIT_SETUP_CREATOR_PARAM',
  paykitServerApi: 'PUBKY_RUNTIME_PAYKIT_SERVER_API',
  commerceAdapterMode: 'PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE',
  commercePollIntervalMs: 'PUBKY_RUNTIME_COMMERCE_POLL_INTERVAL_MS',
  marketplaceGrantFlowEnabled: 'PUBKY_RUNTIME_MARKETPLACE_GRANT_FLOW_ENABLED',
  marketplaceGrantSessionEnabled: 'PUBKY_RUNTIME_MARKETPLACE_GRANT_SESSION_ENABLED',
  marketplaceGrantPollMilliseconds: 'PUBKY_RUNTIME_MARKETPLACE_GRANT_POLL_MILLISECONDS',
  passportSignIn: 'PUBKY_RUNTIME_PASSPORT_SIGN_IN',
  usdtPaymentsEnabled: 'PUBKY_RUNTIME_USDT_PAYMENTS_ENABLED',
  storeSyncEnabled: 'PUBKY_RUNTIME_STORE_SYNC_ENABLED',
  euFenceEnabled: 'PUBKY_RUNTIME_EU_FENCE_ENABLED',
  digitalRegionBlockEnabled: 'PUBKY_RUNTIME_DIGITAL_REGION_BLOCK_ENABLED',
  regionModes: 'PUBKY_RUNTIME_REGION_MODES',
  clientRegionHeader: 'PUBKY_RUNTIME_CLIENT_REGION_HEADER',
  passportUrl: 'PUBKY_RUNTIME_PASSPORT_URL',
  frameAncestors: 'PUBKY_RUNTIME_FRAME_ANCESTORS',
  embedded: 'PUBKY_RUNTIME_EMBEDDED',
  storageAdoptLegacy: 'PUBKY_RUNTIME_STORAGE_ADOPT_LEGACY',
  shopPublicPath: 'PUBKY_RUNTIME_SHOP_PUBLIC_PATH',
  storeSeller: 'PUBKY_RUNTIME_STORE_SELLER',
  storeMode: 'PUBKY_RUNTIME_STORE_MODE',
  privEncryptionKeys: 'PUBKY_RUNTIME_PRIV_ENCRYPTION_KEYS',
  passportPrivEncryptionKeys: 'PUBKY_RUNTIME_PASSPORT_PRIV_ENCRYPTION_KEYS',
  privEncryptionKeysHomeservers: 'PUBKY_RUNTIME_PRIV_ENCRYPTION_KEYS_HOMESERVERS',
  shopGrantClientId: 'PUBKY_RUNTIME_SHOP_GRANT_CLIENT_ID',
  marketplaceTrustedAttestors: 'PUBKY_RUNTIME_MARKETPLACE_TRUSTED_ATTESTORS',
  plausibleDomain: 'PUBKY_RUNTIME_PLAUSIBLE_DOMAIN',
  plausibleScriptUrl: 'PUBKY_RUNTIME_PLAUSIBLE_SCRIPT_URL',
  previewImage: 'PUBKY_RUNTIME_PREVIEW_IMAGE',
  siteName: 'PUBKY_RUNTIME_SITE_NAME',
  locale: 'PUBKY_RUNTIME_LOCALE',
  author: 'PUBKY_RUNTIME_AUTHOR',
  keywords: 'PUBKY_RUNTIME_KEYWORDS',
  type: 'PUBKY_RUNTIME_TYPE',
  creator: 'PUBKY_RUNTIME_CREATOR',
  defaultUrl: 'PUBKY_RUNTIME_DEFAULT_URL',
  pubkyRingUrl: 'PUBKY_RUNTIME_PUBKY_RING_URL',
  pubkyCoreUrl: 'PUBKY_RUNTIME_PUBKY_CORE_URL',
  nexusScoutUrl: 'PUBKY_RUNTIME_NEXUS_SCOUT_URL',
  twitterUrl: 'PUBKY_RUNTIME_TWITTER_URL',
  twitterGetpubkyUrl: 'PUBKY_RUNTIME_TWITTER_GETPUBKY_URL',
  telegramUrl: 'PUBKY_RUNTIME_TELEGRAM_URL',
  githubUrl: 'PUBKY_RUNTIME_GITHUB_URL',
  email: 'PUBKY_RUNTIME_EMAIL',
  appStoreUrl: 'PUBKY_RUNTIME_APP_STORE_URL',
  playStoreUrl: 'PUBKY_RUNTIME_PLAY_STORE_URL',
};

/**
 * The Sentry environment set for a deployment, read from its env with the same rule the runtime
 * resolver applies to `PUBKY_RUNTIME_SENTRY_ENVIRONMENT` (blank = unset). For deploy tooling
 * (`scripts/sentry-release`), which must record a deploy under the environment events carry.
 */
export function readSentryEnvironment(env: Record<string, string | undefined>): string | undefined {
  return optionalTrimmedString.parse(env[PUBKY_RUNTIME_ENV_NAMES.sentryEnvironment]);
}
