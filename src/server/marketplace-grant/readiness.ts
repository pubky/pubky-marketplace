import postgres, { type Sql } from 'postgres';
import { Env } from '@/libs/env/env';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { getRuntimeConfig } from '@/libs/runtime-config/runtime-config';
import { FRAME_ANCESTOR_SELF, type RuntimeConfig } from '@/libs/runtime-config/runtime-config.schema';
import { type CliGrantConfig, getBrowserBootstrapConfig, marketplaceGrantEnabled } from './config';
import { grantDatabaseTls } from './db-tls';

type EmbeddedShopSettings = Pick<
  RuntimeConfig,
  'embedded' | 'frameAncestors' | 'shopPublicPath' | 'defaultUrl' | 'marketplaceGrantFlowEnabled'
>;

function isEmbeddedDeployment(runtime: Pick<RuntimeConfig, 'embedded'>): boolean {
  return runtime.embedded || Env.NEXT_PUBLIC_BASE_PATH === '/shop-embed';
}

/** Return only a usable embedded configuration; never propagate secret-bearing parse errors. */
function embeddedConfig(runtime: EmbeddedShopSettings): CliGrantConfig | null {
  try {
    if (
      !runtime.embedded ||
      Env.NEXT_PUBLIC_BASE_PATH !== '/shop-embed' ||
      Env.NEXT_PUBLIC_DB_NAME !== 'shop-franky' ||
      runtime.shopPublicPath !== '/shop' ||
      !runtime.marketplaceGrantFlowEnabled
    )
      return null;
    const config = getBrowserBootstrapConfig();
    if (
      !config ||
      new URL(runtime.defaultUrl).origin !== config.publicOrigin ||
      !config.allowedOrigins.includes(config.publicOrigin) ||
      (!runtime.frameAncestors.includes(FRAME_ANCESTOR_SELF) && !runtime.frameAncestors.includes(config.publicOrigin))
    )
      return null;
    return config;
  } catch {
    return null;
  }
}

/**
 * Standalone and single-seller deployments with the Grant BFF enabled require
 * matching client/server grant flags, a valid BFF config, and origin parity,
 * without embedded `/shop-embed`, `shop-franky`, or frame-ancestor constraints.
 */
function standaloneBffConfig(runtime: EmbeddedShopSettings): CliGrantConfig | null {
  try {
    if (!runtime.marketplaceGrantFlowEnabled || !marketplaceGrantEnabled()) return null;
    const config = getBrowserBootstrapConfig();
    if (
      !config ||
      new URL(runtime.defaultUrl).origin !== config.publicOrigin ||
      !config.allowedOrigins.includes(config.publicOrigin)
    )
      return null;
    return config;
  } catch {
    return null;
  }
}

/** Static deploy validation. Database/service outages belong to readiness, never startup config. */
export function assertEmbeddedShopDeployment(runtime: EmbeddedShopSettings): void {
  // A mounted image must not silently turn standalone when the runtime flag is forgotten.
  if (!isEmbeddedDeployment(runtime)) return;
  if (!embeddedConfig(runtime))
    throw Err.validation(
      ValidationErrorCode.INVALID_INPUT,
      'Embedded Shop configuration is incomplete or invalid. Check the Shop embedding deployment guide.',
      { service: ErrorService.Marketplace, operation: 'validateEmbeddedShopDeployment' },
    );
}

const PROBE_CACHE_MS = 1000;
const MAX_PROBE_TIMEOUT_MS = 4000;
let activeProbe: Promise<boolean> | null = null;
let probeSql: Sql | null = null;
let cachedResult = false;
let cacheUntil = 0;

function probeGrantDatabase(config: CliGrantConfig): Promise<boolean> {
  if (activeProbe) return activeProbe;
  if (Date.now() < cacheUntil) return Promise.resolve(cachedResult);

  const timeoutMs = Math.min(config.databaseTimeoutMs, MAX_PROBE_TIMEOUT_MS);
  const tls = grantDatabaseTls(config);
  // Keep health traffic out of the auth pool. Both PostgreSQL and the caller
  // bound this one read; a stuck probe can be closed without interrupting purchases.
  const sql = (probeSql ??= postgres(config.databaseUrl, {
    max: 1,
    connect_timeout: Math.ceil(timeoutMs / 1000),
    idle_timeout: 20,
    max_lifetime: 60 * 30,
    prepare: false,
    connection: { statement_timeout: timeoutMs },
    onnotice: () => {},
    ...tls,
  }));
  const query = sql<{ version: number }[]>`
    SELECT version FROM shop_grant_bff.schema_version WHERE singleton = TRUE
  `;
  activeProbe = new Promise<boolean>((resolve) => {
    let finished = false;
    const finish = (ready: boolean) => {
      if (finished) return;
      finished = true;
      cachedResult = ready;
      cacheUntil = Date.now() + PROBE_CACHE_MS;
      resolve(ready);
    };
    const timer = setTimeout(() => {
      finish(false);
      if (probeSql === sql) probeSql = null;
      // Forced closure rejects queued/active queries; never cancel the shared auth pool.
      void sql.end({ timeout: 0 }).catch(() => {});
    }, timeoutMs);
    void query.then(
      (rows) => {
        clearTimeout(timer);
        finish(rows.length === 1 && rows[0].version === 2);
        activeProbe = null;
      },
      () => {
        clearTimeout(timer);
        finish(false);
        activeProbe = null;
      },
    );
  });
  return activeProbe;
}

/**
 * Public, identity-independent embedded BFF readiness: valid embedded
 * configuration and a readable schema v2.
 * Exported for integration tests (`db-tls.test.ts`, `readiness.test.ts`).
 */
export async function isEmbeddedShopReady(): Promise<boolean> {
  if (activeProbe) return activeProbe;
  if (Date.now() < cacheUntil) return cachedResult;
  let config: CliGrantConfig | null;
  try {
    config = embeddedConfig(getRuntimeConfig());
  } catch {
    return false;
  }
  if (!config) return false;
  return probeGrantDatabase(config);
}

/**
 * Public, identity-independent Shop health readiness across embedded,
 * standalone, and single-seller deployments:
 * - Embedded (`/shop-embed` or `embedded=true`): full embedded config + schema v2 probe.
 * - Standalone/single-seller with Grant BFF enabled: standalone BFF config + schema v2 probe.
 * - Standalone/single-seller without Grant BFF: valid runtime config is sufficient.
 */
export async function isShopBffReady(): Promise<boolean> {
  let runtime: EmbeddedShopSettings;
  try {
    runtime = getRuntimeConfig();
  } catch {
    return false;
  }
  if (isEmbeddedDeployment(runtime)) {
    return isEmbeddedShopReady();
  }
  if (!runtime.marketplaceGrantFlowEnabled && !marketplaceGrantEnabled()) {
    return true;
  }
  if (activeProbe) return activeProbe;
  if (Date.now() < cacheUntil) return cachedResult;
  const config = standaloneBffConfig(runtime);
  if (!config) return false;
  return probeGrantDatabase(config);
}

export async function resetEmbeddedShopReadinessForTests(): Promise<void> {
  const sql = probeSql;
  probeSql = null;
  activeProbe = null;
  cachedResult = false;
  cacheUntil = 0;
  if (sql) await sql.end({ timeout: 1 });
}
