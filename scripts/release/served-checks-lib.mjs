// Pure helpers for served-checks.mjs: finding the Locks SDK wasm in what a deployed Shop serves.
//
// The wasm is not in the page's initial scripts. The Locks SDK loads on demand, so webpack emits it as
// `static/media/locks_sdk_wasm_bg.<hash>.wasm` and names it only inside a lazy chunk. Finding it means reading the
// webpack runtime's chunk map and crawling every chunk. Next.js writes that map in more than one shape, and
// the shape changes with the chunk count, so the parser reads all of them.

const CHUNK_LITERAL = /"(static\/chunks\/[^"]+?\.js)"/g;
// "static/chunks/"+(({<id>:"<name>"})[e]||e)+"."+({<id>:"<hash>"})[e]+".js"  (names optional)
const CHUNK_TEMPLATE =
  /"static\/chunks\/"\+(?:\(\((\{[^}]*\})\)\[e\]\|\|e\)|e)\+"\."\+\(?\((\{[^}]*\})\)\[e\]\+"\.js"/g;
const MAP_ENTRY = /(\d+):"([^"]+)"/g;

const entries = (object) => [...String(object ?? '').matchAll(MAP_ENTRY)].map(([, id, value]) => [id, value]);

/**
 * Every chunk path (`static/chunks/<name>.js`) a webpack runtime can load: the literal paths it lists for
 * chunks with a special name, and the `<name>.<hash>` pairs built from its id-to-hash map.
 */
export function chunkPathsFromRuntime(runtime) {
  const paths = new Set();
  for (const [, path] of String(runtime).matchAll(CHUNK_LITERAL)) paths.add(path);
  for (const [, names, hashes] of String(runtime).matchAll(CHUNK_TEMPLATE)) {
    const nameById = new Map(entries(names));
    for (const [id, hash] of entries(hashes)) paths.add(`static/chunks/${nameById.get(id) ?? id}.${hash}.js`);
  }
  return [...paths];
}

/** The `<script src>` values of a page that end in `.js`, in order and without duplicates. */
export function scriptSources(html) {
  return [...new Set([...String(html).matchAll(/<script[^>]*\ssrc="([^"]+\.js)[^"]*"/g)].map(([, src]) => src))];
}

/** The `.../_next/` prefix the page loads its assets from (`/_next/`, `/shop-embed/_next/`, or a CDN URL). */
export function assetRoot(sources) {
  for (const src of sources) {
    const at = src.indexOf('/_next/');
    if (at >= 0) return src.slice(0, at + '/_next/'.length);
  }
  return null;
}

/** The webpack runtime script among a page's scripts. */
export function runtimeSource(sources) {
  return sources.find((src) => /\/static\/chunks\/webpack-[^/]*\.js$/.test(src)) ?? null;
}

/** Locks SDK wasm asset paths named in a chunk's source (`static/media/locks_sdk_wasm_bg.<hash>.wasm`). */
export function locksWasmPaths(source) {
  return [
    ...new Set(
      [...String(source).matchAll(/static\/media\/locks_sdk_wasm_bg\.[A-Za-z0-9]+\.wasm/g)].map(([path]) => path),
    ),
  ];
}

/** Extract the frozen `window.__PUBKY_CONFIG__` JSON object inlined into a served Shop page. */
export function runtimeConfigFromHtml(html) {
  const text = String(html ?? '');
  const start = text.indexOf('__PUBKY_CONFIG__=Object.freeze(');
  if (start < 0) return null;
  const open = text.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0;
  let quoted = false;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(open, i + 1));
  }
  return null;
}

const VALID_PAYKIT_SERVER_APIS = new Set(['fork', 'upstream']);
const DURABLE_COMMERCE_MODES = new Set(['locks-paykit', 'transaction-service']);
const MAX_PAYKIT_RAIL_AGE_SECONDS = 120;

/** Parse `SERVED_CHECKS_PAYKIT_API` (`upstream` or `fork`; unset skips the Paykit rollout preflight). */
export function parsePaykitApiExpectation(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { enabled: false, expected: null, error: null };
  if (VALID_PAYKIT_SERVER_APIS.has(trimmed)) {
    return { enabled: true, expected: trimmed, error: null };
  }
  return {
    enabled: true,
    expected: null,
    error: `SERVED_CHECKS_PAYKIT_API must be "upstream" or "fork" (got "${trimmed}")`,
  };
}

function normalizeUrlBase(value) {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
}

function parseHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

function isLoopbackUrl(value) {
  const parsed = parseHttpUrl(value);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.localhost')
  );
}

/**
 * Derive `<origin><basePath>/health/ready` from a Paykit `/setup` URL, preserving any mount subpath.
 * Returns null if the URL is invalid, carries query/hash parts, or does not end in `/setup`.
 */
export function paykitHealthReadyUrl(setupUrl) {
  const parsed = parseHttpUrl(normalizeUrlBase(setupUrl));
  if (!parsed || parsed.search || parsed.hash) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/setup')) return null;
  const basePath = pathname.slice(0, -'/setup'.length);
  return `${parsed.origin}${basePath}/health/ready`;
}

/**
 * Evaluate the Paykit rollout preflight checks against the served Shop runtime config,
 * the marketplace service `/health` response, the Paykit server `/health/ready` response,
 * and operator confirmation that in-flight requests from the previous server have drained.
 */
export function evaluatePaykitRolloutPreflight({
  config,
  proofOrigin = '',
  expectedApi,
  expectedServiceUrl = '',
  expectedPaykitSetupUrl = '',
  serviceHealth,
  paykitReady,
  drainedOldRequests,
}) {
  const results = [];
  const remoteProof = Boolean(proofOrigin) && !isLoopbackUrl(proofOrigin);

  const actualApi = config?.paykitServerApi;
  const adapterMode = config?.commerceAdapterMode;
  const modeOk = !adapterMode || DURABLE_COMMERCE_MODES.has(adapterMode);
  const apiOk = Boolean(config) && actualApi === expectedApi && modeOk;
  results.push({
    id: 'paykit-server-api',
    ok: apiOk,
    detail: apiOk
      ? `paykitServerApi=${actualApi}${adapterMode ? `, commerceAdapterMode=${adapterMode}` : ''}`
      : !modeOk
        ? `commerceAdapterMode=${adapterMode} (expected locks-paykit or transaction-service for a Paykit rollout)`
        : `paykitServerApi=${actualApi ?? 'absent'} (expected ${expectedApi}; set PUBKY_RUNTIME_PAYKIT_SERVER_API=${expectedApi} on the Shop)`,
  });

  const servedService = normalizeUrlBase(config?.marketplaceUrl);
  const expectedService = normalizeUrlBase(expectedServiceUrl);
  const serviceLoopbackRejected =
    remoteProof && isLoopbackUrl(servedService) && (!expectedService || servedService !== expectedService);
  const serviceUrlMatches =
    Boolean(parseHttpUrl(servedService)) &&
    !serviceLoopbackRejected &&
    (!expectedService || servedService === expectedService);
  const serviceStatus = serviceHealth?.status ?? null;
  const serviceBodyStatus = serviceHealth?.body?.status;
  const bitcoinOffer = serviceHealth?.body?.paykit_rail?.bitcoin_offer_available;
  const railAgeSeconds = serviceHealth?.body?.paykit_rail?.age_seconds;
  const railFresh = !(typeof railAgeSeconds === 'number' && railAgeSeconds > MAX_PAYKIT_RAIL_AGE_SECONDS);
  const railOk = expectedApi !== 'upstream' || (bitcoinOffer === true && railFresh);
  const serviceOk = serviceUrlMatches && serviceStatus === 200 && serviceBodyStatus === 'ok' && railOk;
  const serviceDetails = [
    `marketplaceUrl=${servedService || 'unset'}`,
    serviceLoopbackRejected ? 'loopback URL rejected for remote target' : null,
    expectedService && servedService !== expectedService ? `expected ${expectedService}` : null,
    `/health ${serviceStatus ?? 'unreachable'} (status=${String(serviceBodyStatus ?? 'unknown')})`,
    expectedApi === 'upstream'
      ? `bitcoin_offer_available=${String(bitcoinOffer ?? 'absent')}${typeof railAgeSeconds === 'number' ? `, age=${railAgeSeconds}s` : ''}`
      : null,
  ].filter(Boolean);
  results.push({
    id: 'paykit-service-match',
    ok: serviceOk,
    detail: serviceDetails.join(', '),
  });

  const servedSetup = normalizeUrlBase(config?.paykitSetupUrl);
  const expectedSetup = normalizeUrlBase(expectedPaykitSetupUrl);
  const readyUrl = paykitHealthReadyUrl(servedSetup);
  const setupLoopbackRejected =
    remoteProof && isLoopbackUrl(servedSetup) && (!expectedSetup || servedSetup !== expectedSetup);
  const setupMatches = Boolean(readyUrl) && !setupLoopbackRejected && (!expectedSetup || servedSetup === expectedSetup);
  const readyStatus = paykitReady?.status ?? null;
  const readyBody = paykitReady?.body && typeof paykitReady.body === 'object' ? paykitReady.body : null;
  const isPaykitReadyBody = Boolean(readyBody && 'paykit_delivery' in readyBody && 'outbox' in readyBody);
  // The v0.2 server names each component `ready`, `degraded` or `not_ready`. The fork (`stack_id`) only has to be ready overall.
  const readyHealthy = Boolean(
    isPaykitReadyBody &&
    readyBody.status === 'ready' &&
    ('stack_id' in readyBody || (readyBody.paykit_delivery === 'ready' && readyBody.outbox === 'ready')),
  );
  const detectedFlavor =
    readyStatus === 200 && isPaykitReadyBody ? ('stack_id' in readyBody ? 'fork' : 'upstream') : null;
  const setupOk = setupMatches && readyHealthy && detectedFlavor === expectedApi;
  const setupDetails = [
    `paykitSetupUrl=${servedSetup || 'unset'}`,
    setupLoopbackRejected ? 'loopback URL rejected for remote target' : null,
    expectedSetup && servedSetup !== expectedSetup ? `expected ${expectedSetup}` : null,
    `/health/ready ${readyStatus ?? 'unreachable'} (status=${String(readyBody?.status ?? 'unknown')}, paykit_delivery=${String(readyBody?.paykit_delivery ?? 'unknown')}, outbox=${String(readyBody?.outbox ?? 'unknown')})`,
    `server=${detectedFlavor ?? 'unknown'} (expected ${expectedApi})`,
  ].filter(Boolean);
  results.push({
    id: 'paykit-setup-url',
    ok: setupOk,
    detail: setupDetails.join(', '),
  });

  if (expectedApi === 'upstream') {
    const drainedOk = drainedOldRequests === true;
    results.push({
      id: 'paykit-old-requests-drained',
      ok: drainedOk,
      detail: drainedOk
        ? 'confirmed (SERVED_CHECKS_PAYKIT_DRAINED=1)'
        : 'in-flight requests from the older Paykit server must drain (one payment window, 30 min default) before rollout; set SERVED_CHECKS_PAYKIT_DRAINED=1 once verified',
    });
  }

  return results;
}
