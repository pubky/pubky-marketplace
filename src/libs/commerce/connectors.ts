import { z } from 'zod';
import { getStoreConnectionCatalogRoute, MARKETPLACE_ROUTES } from '@/app/routes';
import { isAppError } from '@/libs/error/error';

/**
 * Store connections (WooCommerce, Shopify). Shapes follow the service's
 * connector contract (`/v1/connectors`, `internal/integrations/connector-contract.md`
 * read against `pubky-marketplace-service` `connectors/routes.rs`), after
 * `toCamelCaseWire`. `variantMode`, the settings route, the check route and the
 * alert `action` are stage 2 (the Shopify provider branch); everything else is
 * on the framework branch (#132).
 */

export const CONNECTOR_PROVIDERS = ['shopify', 'woocommerce'] as const;
export type ConnectorProvider = (typeof CONNECTOR_PROVIDERS)[number];

export const CONNECTOR_PROVIDER_LABELS: Readonly<Record<ConnectorProvider, string>> = {
  shopify: 'Shopify',
  woocommerce: 'WooCommerce',
};

/** The exact scopes the Shopify app must be released with (plan §10). */
export const SHOPIFY_REQUIRED_SCOPES = [
  'read_products',
  'read_inventory',
  'read_locations',
  'read_fulfillments',
  'write_orders',
] as const;

export const SHOPIFY_API_VERSION = '2026-10';
export const SHOPIFY_DEV_DASHBOARD_URL = 'https://dev.shopify.com/dashboard';
export const CONNECTOR_MAX_CONNECTIONS = 5;

const isoTimestamp = z.string().min(1);

const connectionPushCountsSchema = z.object({
  pending: z.number().int().nonnegative().default(0),
  sending: z.number().int().nonnegative().default(0),
  created: z.number().int().nonnegative().default(0),
  quarantined: z.number().int().nonnegative().default(0),
});

/** The URLs a merchant configures their store with; `launch` is Shopify's App URL and absent for WooCommerce. */
export const connectorUrlsSchema = z.object({
  launch: z.string().min(1).optional(),
  oauthCallback: z.string().min(1),
  webhooks: z.string().min(1),
});

/** `POST /v1/connectors/resolve`: the canonical shop for an address, and the custom domain that was looked up. */
export const connectorShopSchema = z.object({
  kind: z.literal('connector_shop'),
  provider: z.enum(CONNECTOR_PROVIDERS),
  shop: z.string().min(1),
  domain: z.string().min(1).nullable(),
});

export type ConnectorShop = z.infer<typeof connectorShopSchema>;

export const CONNECTOR_STATUSES = ['draft', 'connected', 'needs_attention', 'error'] as const;
export const VARIANT_MODES = ['native', 'split'] as const;
export type VariantMode = (typeof VARIANT_MODES)[number];

export const connectorConnectionSchema = z.object({
  id: z.string().min(1),
  provider: z.enum(CONNECTOR_PROVIDERS),
  domain: z.string().min(1),
  appKind: z.enum(['none', 'custom', 'public']),
  /** Stage 2. `native` is the documented default when the service has no setting yet. */
  variantMode: z.enum(VARIANT_MODES).default('native'),
  status: z.enum(CONNECTOR_STATUSES),
  scopes: z.array(z.string()).default([]),
  missingScopes: z.array(z.string()).default([]),
  credentialsSaved: z.boolean(),
  urls: connectorUrlsSchema,
  expiresAt: isoTimestamp.nullable().optional(),
  connectedAt: isoTimestamp.nullable().optional(),
  createdAt: isoTimestamp.optional(),
  updatedAt: isoTimestamp.optional(),
  lastError: z.object({ message: z.string(), at: isoTimestamp.nullable().optional() }).nullable().optional(),
  mappingCount: z.number().int().nonnegative().default(0),
  pushes: connectionPushCountsSchema.default({ pending: 0, sending: 0, created: 0, quarantined: 0 }),
});

export type ConnectorConnection = z.infer<typeof connectorConnectionSchema>;

export const connectorListSchema = z.object({
  kind: z.literal('connector_list'),
  connections: z.array(connectorConnectionSchema),
});

export const connectorConnectSchema = z.object({
  kind: z.literal('connector_connect'),
  connection: connectorConnectionSchema,
  authorizeUrl: z.string().nullable(),
});

export type ConnectorConnectResult = z.infer<typeof connectorConnectSchema>;

/**
 * `PUT /credentials` answers with the updated connection: `connector_credentials`
 * for a Shopify app's Client ID and secret, `connector_connected` for a pasted
 * WooCommerce key pair, which completes the connection.
 */
export const connectorCredentialsResultSchema = z.object({
  kind: z.enum(['connector_credentials', 'connector_connected']),
  connection: connectorConnectionSchema,
});

/** A listing that combined several store variants and was unlinked when the seller switched to `split`. */
export const connectorUnmappedListingSchema = z.object({
  listingId: z.string().min(1),
  mappingsRemoved: z.number().int().nonnegative(),
});

export type ConnectorUnmappedListing = z.infer<typeof connectorUnmappedListingSchema>;

/** `PUT /settings`: the connection, and the listings a switch to `split` unlinked (none otherwise). */
export const connectorSettingsResultSchema = z.object({
  kind: z.literal('connector_settings'),
  connection: connectorConnectionSchema,
  unmappedListings: z.array(connectorUnmappedListingSchema).default([]),
});

export type ConnectorSettingsResult = z.infer<typeof connectorSettingsResultSchema>;

export const connectorCheckSchema = z.object({
  kind: z.literal('connector_check'),
  connectionId: z.string().min(1),
  shopName: z.string().nullable(),
  grantedScopes: z.array(z.string()).default([]),
  missingScopes: z.array(z.string()).default([]),
  locationCount: z.number().int().nonnegative().nullable(),
  catalogReadable: z.boolean(),
});

export type ConnectorCheck = z.infer<typeof connectorCheckSchema>;

const catalogVariantSchema = z.object({
  providerVariantId: z.string().min(1),
  sku: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  optionValues: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  price: z.object({
    amountMinor: z.number().int().nonnegative(),
    currency: z.string().min(1),
    exponent: z.number().int().min(0).max(8),
  }),
  stock: z.number().int().nullable().optional(),
  /** The store sells it without a stock limit (untracked, or kept on sale at zero: print-on-demand). */
  madeToOrder: z.boolean().optional(),
  imageUrl: z.string().nullable().optional(),
});

export type ConnectorCatalogVariant = z.infer<typeof catalogVariantSchema>;

export const connectorCatalogProductSchema = z.object({
  providerProductId: z.string().min(1),
  /** The store's URL key for the product (a Shopify handle); a Shopify product CSV names products by it. */
  handle: z.string().nullable().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  options: z.array(z.object({ name: z.string(), values: z.array(z.string()) })).default([]),
  imageUrls: z.array(z.string()).default([]),
  variants: z.array(catalogVariantSchema).default([]),
  /**
   * The store's own classification: for Shopify its Standard Product Taxonomy
   * full name and then its product type, for WooCommerce its category names.
   * A service older than this field sends none.
   */
  categories: z.array(z.string()).optional(),
  selected: z.boolean().default(false),
});

export type ConnectorCatalogProduct = z.infer<typeof connectorCatalogProductSchema>;

export const connectorCatalogSchema = z.object({
  kind: z.literal('connector_catalog'),
  connectionId: z.string().min(1),
  products: z.array(connectorCatalogProductSchema),
  nextPage: z.string().nullable().optional(),
});

export type ConnectorCatalogPage = z.infer<typeof connectorCatalogSchema>;

export const connectorSelectionSchema = z.object({
  kind: z.literal('connector_selection'),
  connectionId: z.string().min(1),
  productIds: z.array(z.string()),
});

export const connectorMappingSchema = z.object({
  listingId: z.string().min(1),
  variantId: z.string().nullable().optional(),
  providerProductId: z.string().min(1),
  providerVariantId: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
});

export type ConnectorMapping = z.infer<typeof connectorMappingSchema>;

export const connectorMappingsSchema = z.object({
  kind: z.literal('connector_mappings'),
  connectionId: z.string().min(1),
  mappings: z.array(connectorMappingSchema),
});

const PUSH_STATES = ['pending', 'sending', 'created', 'quarantined'] as const;
export type ConnectorPushState = (typeof PUSH_STATES)[number];

export const connectorPushSchema = z.object({
  id: z.string().min(1),
  pubkyOrderId: z.string().min(1),
  provider: z.enum(CONNECTOR_PROVIDERS),
  state: z.enum(PUSH_STATES),
  externalId: z.string().nullable().optional(),
  quarantineReason: z.string().nullable().optional(),
  quarantineSeverity: z.enum(['info', 'action_required']).nullable().optional(),
  attempts: z.number().int().nonnegative().default(0),
  nextAttemptAt: isoTimestamp.nullable().optional(),
  lastError: z.string().nullable().optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
  actions: z
    .array(
      z.object({
        kind: z.enum(['cancel', 'refund']),
        key: z.string(),
        state: z.enum(['pending', 'sending', 'done', 'quarantined']),
        attempts: z.number().int().nonnegative().default(0),
        quarantineReason: z.string().nullable().optional(),
        lastError: z.string().nullable().optional(),
        updatedAt: isoTimestamp.optional(),
      }),
    )
    .default([]),
});

export type ConnectorPush = z.infer<typeof connectorPushSchema>;

export const connectorPushesSchema = z.object({
  kind: z.literal('connector_pushes'),
  connectionId: z.string().min(1),
  pushes: z.array(connectorPushSchema),
  nextCursor: z.string().nullable().optional(),
});

export const connectorPushRetrySchema = z.object({
  kind: z.literal('connector_push'),
  push: connectorPushSchema,
});

export const CONNECTOR_ALERT_KINDS = [
  'push_quarantined',
  'action_quarantined',
  'merchant_cancelled',
  'merchant_refunded',
  'store_uninstalled',
  'credentials_rejected',
  'inbound_failed',
  'variant_mapping_error',
  'refund_reversed_after_mirror',
  'push_total_mismatch',
  'listings_unmapped',
  'listing_not_linked',
] as const;

/** The existing Pubky flow a store-side cancel or refund alert leads to (C13); `null` when none applies. */
export const connectorAlertActionSchema = z.object({
  kind: z.string().min(1),
  command: z.string().min(1),
  orderId: z.string().min(1),
  label: z.string().min(1),
});

export const connectorAlertSchema = z.object({
  id: z.string().min(1),
  connectionId: z.string().min(1),
  kind: z.string().min(1),
  pubkyOrderId: z.string().nullable().optional(),
  orderState: z.string().nullable().optional(),
  action: connectorAlertActionSchema.nullable().optional(),
  detail: z.string().nullable().optional(),
  createdAt: isoTimestamp,
  resolvedAt: isoTimestamp.nullable().optional(),
});

export type ConnectorAlert = z.infer<typeof connectorAlertSchema>;

export const connectorAlertsSchema = z.object({
  kind: z.literal('connector_alerts'),
  alerts: z.array(connectorAlertSchema),
});

export type ConnectionState = 'connected' | 'needs_attention' | 'connecting' | 'disconnected';

export type ConnectionHealth = {
  state: ConnectionState;
  /** Why the connection needs attention, in seller copy; empty unless `needs_attention`. */
  reasons: string[];
  missingScopes: string[];
};

type HealthText = (key: string, values?: Record<string, string | number>) => string;

/** `last_error.message` values the service sets (`webhook_registration_failed` and `credentials_rejected`). */
export function connectorErrorCopy(
  message: string | null | undefined,
  provider: ConnectorProvider,
  text?: HealthText,
): string {
  const store = CONNECTOR_PROVIDER_LABELS[provider];
  if (message === 'credentials_rejected') {
    return (
      text?.('rejectedKeys', { store }) ??
      `${store} rejected the saved keys. Replace them below, then install again and check the connection.`
    );
  }
  if (message === 'webhook_registration_failed') {
    return (
      text?.('webhookFailed', { store }) ??
      `Pubky could not register its updates with ${store}, so stock and tracking from the store may not arrive. Install the app again to retry.`
    );
  }
  return (
    text?.('problem', { store }) ??
    `${store} reported a problem with this connection. Install again or replace the keys.`
  );
}

/**
 * The health a seller sees for a connection, from the service's own status
 * (`draft`, `connected`, `needs_attention`, `error`) and its `missing_scopes`.
 * The service omits disconnected connections, so `disconnected` only arises for
 * one disconnected in this visit (`disconnectedLocally`).
 */
export function connectionHealth(
  connection: ConnectorConnection,
  options: { disconnectedLocally?: boolean; text?: HealthText } = {},
): ConnectionHealth {
  if (options.disconnectedLocally) return { state: 'disconnected', reasons: [], missingScopes: [] };
  if (connection.status === 'draft') return { state: 'connecting', reasons: [], missingScopes: [] };
  const reasons: string[] = [];
  const missingScopes = connection.missingScopes;
  if (connection.status === 'error') {
    reasons.push(connectorErrorCopy(connection.lastError?.message, connection.provider, options.text));
  } else if (connection.status === 'needs_attention') {
    if (missingScopes.length > 0) {
      const scopes = missingScopes.join(', ');
      reasons.push(
        options.text?.('missingScopes', { scopes }) ??
          `Missing permissions: ${scopes}. Add them to the app and install it again.`,
      );
    } else {
      reasons.push(connectorErrorCopy(connection.lastError?.message, connection.provider, options.text));
    }
  }
  if (connection.pushes.quarantined > 0) {
    const count = connection.pushes.quarantined;
    reasons.push(
      options.text?.('quarantinedOrders', { count }) ??
        `${count} ${count === 1 ? 'order needs' : 'orders need'} your attention in Orders.`,
    );
  }
  return {
    state: reasons.length > 0 ? 'needs_attention' : 'connected',
    reasons,
    missingScopes,
  };
}

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const ADMIN_STORE_PATH = /^admin\.shopify\.com\/store\/([^/?#]+)/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

function stripToHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '');
}

/** `your-store`, `your-store.myshopify.com` or a pasted admin URL (`admin.shopify.com/store/your-store`), as the canonical `*.myshopify.com` domain. */
export function normalizeShopifyDomain(raw: string): string | null {
  const admin = ADMIN_STORE_PATH.exec(
    raw
      .trim()
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, ''),
  );
  const host = admin ? `${admin[1] ?? ''}.myshopify.com` : stripToHost(raw);
  if (host === '') return null;
  const full = host.includes('.') ? host : `${host}.myshopify.com`;
  if (!full.endsWith('.myshopify.com')) return null;
  const handle = full.slice(0, -'.myshopify.com'.length);
  return HOST_LABEL.test(handle) && handle.length <= 60 ? full : null;
}

type ShopifyAddress = { kind: 'myshopify'; domain: string } | { kind: 'custom'; host: string };

/**
 * What the seller typed for a Shopify store: a `*.myshopify.com` address (or a
 * bare handle, or the store's admin URL), which needs no lookup, or the domain
 * the store uses (`shop.example`), which the service looks up. Anything that
 * cannot be a public web address is `null`.
 */
export function classifyShopifyAddress(raw: string): ShopifyAddress | null {
  const domain = normalizeShopifyDomain(raw);
  if (domain) return { kind: 'myshopify', domain };
  const [authority = ''] = raw
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split(/[/?#]/, 1);
  if (/\s|@/.test(authority)) return null;
  const host = stripToHost(raw);
  const labels = host.split('.');
  const publicName =
    host.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) => label.length <= 63 && HOST_LABEL.test(label)) &&
    /^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(labels[labels.length - 1] ?? '') &&
    !IPV4.test(host) &&
    !host.endsWith('.myshopify.com') &&
    !host.endsWith('.shopify.com');
  return publicName ? { kind: 'custom', host } : null;
}

export type WooStoreAddress = { ok: true; domain: string } | { ok: false; reason: 'invalid' | 'insecure' };

/**
 * A WooCommerce store address: https only (wc-auth sends keys to a callback
 * and the REST API needs a secure transport). The path of a subdirectory
 * install is kept; the scheme, query and trailing slash are not.
 */
export function normalizeWooStoreAddress(raw: string): WooStoreAddress {
  const trimmed = raw.trim();
  if (/^http:\/\//i.test(trimmed)) return { ok: false, reason: 'insecure' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return { ok: false, reason: 'invalid' };
  const host = parsed.hostname.toLowerCase();
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) return { ok: false, reason: 'invalid' };
  const path = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, domain: `${host}${parsed.port ? `:${parsed.port}` : ''}${path}` };
}

/**
 * The wc-auth URL the service hands back must lead to the store the seller
 * typed. Anything else is refused, so a bad response cannot send the seller
 * to another site.
 */
export function isWooAuthorizeUrlFor(url: string, domain: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const expectedHost = domain.split('/')[0] ?? '';
  const host = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  return host === expectedHost && parsed.pathname.endsWith('/wc-auth/v1/authorize');
}

/** The Shopify admin entry point of the guide: the store's own admin, never a pasted URL. */
export function shopifyAdminUrl(domain: string): string {
  const handle = domain.replace(/\.myshopify\.com$/, '');
  return `https://admin.shopify.com/store/${handle}`;
}

type TranslateConnectorStatus = {
  (key: string, values?: Record<string, string>): string;
  has(key: string): boolean;
};

export function pushStateLabel(
  push: Pick<ConnectorPush, 'state' | 'quarantineSeverity'> & { quarantineReason?: string | null },
  t: TranslateConnectorStatus,
): string {
  if (push.state === 'quarantined' && push.quarantineReason === 'no_mapped_lines') return t('push_unlinked');
  if (push.state === 'quarantined' && push.quarantineSeverity === 'info') return t('push_notSent');
  return t('push_' + push.state);
}

function hasCodeMessage(t: TranslateConnectorStatus, prefix: string, code: string): boolean {
  return /^[a-z_]+$/.test(code) && t.has(prefix + code);
}

export function quarantineReasonCopy(reason: string | null | undefined, t: TranslateConnectorStatus): string {
  if (!reason) return t('missingReason');
  return hasCodeMessage(t, 'quarantine_', reason) ? t('quarantine_' + reason) : t('unknownReason', { reason });
}

/** A quarantined push the seller can act on; `info` ones (cancelled before the push) need nothing. */
export function pushNeedsAction(push: Pick<ConnectorPush, 'state' | 'quarantineSeverity'>): boolean {
  return push.state === 'quarantined' && push.quarantineSeverity !== 'info';
}

/**
 * The one-click entry a store-side cancel or refund alert offers into the
 * existing Pubky flow (C13). Only the two commands the service names are
 * honoured; the seller still takes the step in the order itself, and nothing
 * here cancels or refunds.
 */
const ALERT_ACTIONS: Readonly<Record<string, { command: string; labelKey: string }>> = {
  approve_cancellation: { command: 'order.cancel_approve', labelKey: 'approveCancellation' },
  record_refund: { command: 'refund.record_external', labelKey: 'recordRefund' },
};

export function connectorAlertAction(
  alert: Pick<ConnectorAlert, 'action'>,
): { labelKey: string; orderId: string } | null {
  const action = alert.action;
  if (!action) return null;
  const known = ALERT_ACTIONS[action.kind];
  if (!known || known.command !== action.command || !/^[A-Za-z0-9_-]{1,128}$/.test(action.orderId)) return null;
  return { labelKey: known.labelKey, orderId: action.orderId };
}

/** Alerts whose fix is to choose the store's products again, in the catalog picker for that connection. */
const CATALOG_LINK_ALERTS: ReadonlySet<string> = new Set(['variant_mapping_error', 'listings_unmapped']);

export function connectorAlertCatalogRoute(alert: Pick<ConnectorAlert, 'kind' | 'connectionId'>): string | null {
  return CATALOG_LINK_ALERTS.has(alert.kind) ? getStoreConnectionCatalogRoute(alert.connectionId) : null;
}

/** Alerts whose fix is to link a listing to its store product, in that connection's unlinked listings. */
export function connectorAlertLinkRoute(alert: Pick<ConnectorAlert, 'kind' | 'connectionId'>): string | null {
  if (alert.kind !== 'listing_not_linked') return null;
  return `${MARKETPLACE_ROUTES.SETTINGS_STORE_CONNECTIONS}#listing-links-${encodeURIComponent(alert.connectionId)}`;
}

/** A listing id the service named, safe to put in a route; anything else is shown as text. */
export function connectorListingRouteId(listingId: string): string | null {
  return /^[A-Za-z0-9_-]{1,128}$/.test(listingId) ? listingId : null;
}

export function connectorAlertCopy(kind: string, t: TranslateConnectorStatus): string {
  return t(hasCodeMessage(t, 'alert_', kind) ? 'alert_' + kind : 'unknownAlert');
}

type TranslateConnectorRefusal = {
  (key: string, values?: Record<string, number>): string;
  has(key: string): boolean;
};

export function connectorFailureCopy(
  reason: string | null | undefined,
  fallback: string,
  t: TranslateConnectorRefusal,
): string {
  if (!reason || !/^[a-z_]+$/.test(reason)) return fallback;
  const key = reason === 'credentials_rejected' ? 'invalid_credentials' : reason;
  return t.has(key) ? t(key, { limit: CONNECTOR_MAX_CONNECTIONS }) : fallback;
}

/** A provider 404 means this server lacks the store type. Other provider failures use the action's fallback. */
export function connectorErrorMessage(error: unknown, fallback: string, t: TranslateConnectorRefusal): string {
  if (isConnectorsUnavailableError(error)) return t('connectors_disabled');
  const reason = connectorRefusalReason(error);
  if (reason === 'provider_unavailable' && isAppError(error) && error.context?.statusCode === 404) {
    return t('providerUnavailable');
  }
  return connectorFailureCopy(reason, fallback, t);
}

export function shopifyReturnErrorCopy(code: string | null, t: TranslateConnectorStatus): string {
  return t(code && hasCodeMessage(t, 'shopify_', code) ? 'shopify_' + code : 'unknownReturn');
}

/** The service's refusal code on an error thrown by the connector calls, when it sent one. */
export function connectorRefusalReason(error: unknown): string | null {
  if (!isAppError(error)) return null;
  const reason = error.context?.reason;
  return typeof reason === 'string' ? reason : null;
}

/**
 * True when the marketplace service has no store connectors to talk to: a
 * service with `CONNECTORS_ENABLED` off answers `404 connectors_disabled` on
 * every `/v1/connectors` route, and a service older than the connectors has no
 * such route at all (a bare 404 or 405 with no refusal code). A 404 that
 * carries a code, such as `provider_unavailable`, is something else.
 */
export function isConnectorsUnavailableError(error: unknown): boolean {
  if (!isAppError(error)) return false;
  const status = error.context?.statusCode;
  return isConnectorsUnavailableAnswer(typeof status === 'number' ? status : null, connectorRefusalReason(error));
}

/** {@link isConnectorsUnavailableError} for a raw answer: its HTTP status and refusal code, if any. */
export function isConnectorsUnavailableAnswer(status: number | null, reason: string | null | undefined): boolean {
  if (reason === 'connectors_disabled') return true;
  return !reason && (status === 404 || status === 405);
}

export type ConnectionReturn =
  | { kind: 'connected'; connectionId: string | null; needsAttention: boolean }
  | { kind: 'error'; connectionId: string | null; code: string | null }
  | { kind: 'woo_returned'; approved: boolean };

/**
 * What the store connections page was opened for. The service redirects here
 * after a Shopify install (`status` is `connected`, `needs_attention` or
 * `error`, with `connector`, and `code` on an error), and WooCommerce sends the
 * seller back with `success` and `user_id` after the approval screen. Only the
 * status words are read; the ids in the query are never trusted for anything
 * but picking a connection from the seller's own list.
 */
export function parseConnectionReturn(params: URLSearchParams): ConnectionReturn | null {
  const status = params.get('status');
  const connectionId = params.get('connector');
  if (status === 'connected' || status === 'needs_attention') {
    return { kind: 'connected', connectionId, needsAttention: status === 'needs_attention' };
  }
  if (status === 'error') return { kind: 'error', connectionId, code: params.get('code') };
  const success = params.get('success');
  if (success === '1' || success === '0') return { kind: 'woo_returned', approved: success === '1' };
  return null;
}

// === Product sync =============================================================

/** How many pending changes one `GET /v1/connectors/{id}/changes` returns at most (the service has no cursor). */
export const CONNECTOR_CHANGES_PAGE_LIMIT = 200;

/** The parts of a linked listing that can follow the store. */
export const CONNECTOR_SYNC_GROUPS = ['content', 'price', 'variants'] as const;
export type ConnectorSyncGroup = (typeof CONNECTOR_SYNC_GROUPS)[number];

/** `from_store`: the store is the truth and its changes are queued for review. `off`: not synced. */
export const CONNECTOR_SYNC_DIRECTIONS = ['from_store', 'off'] as const;
export type ConnectorSyncDirection = (typeof CONNECTOR_SYNC_DIRECTIONS)[number];

export const connectorSyncSchema = z.object({
  kind: z.literal('connector_sync'),
  connectionId: z.string().min(1),
  groups: z.array(
    z.object({
      fieldGroup: z.enum(CONNECTOR_SYNC_GROUPS),
      direction: z.enum(CONNECTOR_SYNC_DIRECTIONS),
      default: z.enum(CONNECTOR_SYNC_DIRECTIONS),
    }),
  ),
  overrides: z.array(
    z.object({
      listingId: z.string().min(1),
      fieldGroup: z.enum(CONNECTOR_SYNC_GROUPS),
      direction: z.enum(CONNECTOR_SYNC_DIRECTIONS),
    }),
  ),
});

export type ConnectorSync = z.infer<typeof connectorSyncSchema>;

const contentValueSchema = z.object({
  title: z.string(),
  description: z.string().nullable(),
  imageUrls: z.array(z.string()),
});

const priceValueSchema = z.object({
  variants: z.array(
    z.object({
      providerVariantId: z.string().min(1),
      amountMinor: z.number().int().nonnegative(),
      currency: z.string().min(1),
      exponent: z.number().int().nonnegative(),
    }),
  ),
});

const variantsValueSchema = z.object({
  options: z.array(z.object({ name: z.string(), values: z.array(z.string()) })),
  variants: z.array(
    z.object({
      providerVariantId: z.string().min(1),
      title: z.string().nullable(),
      sku: z.string().nullable(),
      optionValues: z.array(z.object({ name: z.string(), value: z.string() })),
    }),
  ),
});

const statusValueSchema = z.object({ available: z.boolean() });

const changeCommon = {
  id: z.string().min(1),
  providerProductId: z.string().min(1),
  /** Hex SHA-256 of the canonical proposal; resolving sends it back, so a replaced proposal is refused. */
  proposedHash: z.string().regex(/^[0-9a-f]{64}$/),
  detectedAt: isoTimestamp,
  updatedAt: isoTimestamp,
  listings: z.array(
    z.object({
      listingId: z.string().min(1),
      /** The listing's direction for the change's group; `always` for a status change. */
      direction: z.enum(['from_store', 'off', 'always']),
      variants: z.array(z.object({ variantId: z.string(), providerVariantId: z.string() })),
    }),
  ),
};

export const connectorProductChangeSchema = z.discriminatedUnion('fieldGroup', [
  z.object({
    ...changeCommon,
    fieldGroup: z.literal('content'),
    base: contentValueSchema.nullable(),
    proposed: contentValueSchema,
  }),
  z.object({
    ...changeCommon,
    fieldGroup: z.literal('price'),
    base: priceValueSchema.nullable(),
    proposed: priceValueSchema,
  }),
  z.object({
    ...changeCommon,
    fieldGroup: z.literal('variants'),
    base: variantsValueSchema.nullable(),
    proposed: variantsValueSchema,
  }),
  z.object({
    ...changeCommon,
    fieldGroup: z.literal('status'),
    base: statusValueSchema.nullable(),
    proposed: statusValueSchema,
  }),
]);

export type ConnectorProductChange = z.infer<typeof connectorProductChangeSchema>;

export const connectorProductChangesSchema = z.object({
  kind: z.literal('connector_product_changes'),
  connectionId: z.string().min(1),
  changes: z.array(connectorProductChangeSchema),
});

export type ConnectorChangeResolution = 'applied' | 'dismissed';
