#!/usr/bin/env node
// What a deployed Shop serves, checked from the outside with plain HTTP (no seats, no browser, read-only).
//
//   1. deployment: the page names the Vercel deployment id EXPECTED_DPL, and/or `GET /api/build` reports the commit
//      EXPECTED_COMMIT (at least one of the two is required; both are checked when both are set).
//   2. wasm-referenced: the Locks SDK wasm is named in a chunk. It is a lazy chunk, so the check reads the webpack
//      runtime's chunk map and crawls every chunk (see served-checks-lib.mjs).
//   3. wasm-served: that wasm answers 200 `application/wasm` and is byte-identical to the SDK this checkout pins.
//   4. usdt-config: the served runtime config's `usdtPaymentsEnabled` equals the expectation (false unless
//      SERVED_CHECKS_USDT=on).
//   5. service-health: the marketplace service the config names answers /health with `usdt_payments` when USDT is
//      expected on, and without it otherwise.
//   6. Paykit rollout preflight (when SERVED_CHECKS_PAYKIT_API=upstream|fork is set): verifies the served
//      `paykitServerApi` matches the target API (preventing accidental rollout on the `fork` default), that the
//      served `marketplaceUrl` matches `SERVICE_URL` with healthy Paykit availability, that `paykitSetupUrl`
//      points at a Paykit server of the expected flavor (`/health/ready` without `stack_id` for `upstream`),
//      and — for `upstream` — that `SERVED_CHECKS_PAYKIT_DRAINED=1` confirms older fork requests have drained.
//
// Set the expectation to the seat's real state. John Prod has had USDT on since 2026-10-16, so its target file
// (`proof/targets/production.env` in pubky-dev-hosting) sets SERVED_CHECKS_USDT=on; run prod checks with it loaded.
// Without it, checks 4 and 5 fail on John Prod by design.
//
// There is no build-meta or `/version.json` check, on purpose: the Shop publishes neither (#184), so identity is check 1
// (the deployment id or the `/api/build` commit) and the git tag. Do not add one back.
//
// Env: PROOF_ORIGIN (required; with the Shop's mount path when it is mounted, e.g. https://pubky.app/shop-embed), EXPECTED_DPL or EXPECTED_COMMIT, LOCKS_WASM_SHA256 (default: the wasm in this
// checkout's node_modules), SERVICE_URL (default: the marketplaceUrl in the served config), SERVED_CHECKS_USDT=on to expect USDT on (John Prod),
// SERVED_CHECKS_PAYKIT_API=upstream|fork (optional Paykit rollout preflight), SERVED_CHECKS_PAYKIT_SETUP_URL (optional expected paykitSetupUrl),
// SERVED_CHECKS_PAYKIT_DRAINED=1 (required when SERVED_CHECKS_PAYKIT_API=upstream).
// Exit 0 only when every check passed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { servedDeployment } from './deployment-check.mjs';
import { proofTarget, REPO_ROOT } from './seats.mjs';
import {
  assetRoot,
  chunkPathsFromRuntime,
  evaluatePaykitRolloutPreflight,
  locksWasmPaths,
  parsePaykitApiExpectation,
  paykitHealthReadyUrl,
  runtimeConfigFromHtml,
  runtimeSource,
  scriptSources,
} from './served-checks-lib.mjs';

const target = proofTarget();
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const results = [];
function check(id, ok, detail) {
  results.push({ id, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}${detail ? ` — ${detail}` : ''}`);
}

async function get(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  return {
    status: response.status,
    type: response.headers.get('content-type') ?? '',
    body: Buffer.from(await response.arrayBuffer()),
  };
}

function parseJsonBody(response) {
  if (!response) return null;
  try {
    return JSON.parse(response.body.toString('utf8') || '{}');
  } catch {
    return null;
  }
}

function expectedWasmSha() {
  if (process.env.LOCKS_WASM_SHA256) return process.env.LOCKS_WASM_SHA256.toLowerCase();
  const file = join(REPO_ROOT, 'node_modules/@synonymdev/locks-sdk/pkg/locks_sdk_wasm_bg.wasm');
  return existsSync(file) ? sha256(readFileSync(file)) : null;
}

const pageUrl = target.at('/marketplace');
const page = await get(pageUrl);
const html = page.body.toString('utf8');
if (page.status !== 200 || !page.type.includes('text/html')) {
  check('page', false, `${pageUrl} answered ${page.status} ${page.type}`);
  process.exit(1);
}

const deployment = await servedDeployment({ pageUrl, buildUrl: target.at('/api/build') });
check('deployment', !deployment.refusal, deployment.refusal ?? deployment.found);

const sources = scriptSources(html);
const root = assetRoot(sources);
const runtimeSrc = runtimeSource(sources);
let wasmPath = null;
let crawled = 0;
if (root && runtimeSrc) {
  const absolute = (src) => new URL(src, pageUrl).href;
  const runtime = (await get(absolute(runtimeSrc))).body.toString('utf8');
  const chunkUrls = new Set([
    ...sources.map(absolute),
    ...chunkPathsFromRuntime(runtime).map((path) => new URL(path, new URL(root, pageUrl)).href),
  ]);
  const queue = [...chunkUrls];
  const workers = Array.from({ length: 8 }, async () => {
    while (queue.length && !wasmPath) {
      const url = queue.pop();
      const chunk = await get(url).catch(() => null);
      if (!chunk || chunk.status !== 200) continue;
      crawled += 1;
      wasmPath = locksWasmPaths(chunk.body.toString('utf8'))[0] ?? wasmPath;
    }
  });
  await Promise.all(workers);
  check(
    'wasm-referenced',
    Boolean(wasmPath),
    wasmPath
      ? `${wasmPath} (found after reading ${crawled} of ${chunkUrls.size} chunks)`
      : `no chunk of ${chunkUrls.size} names the Locks wasm`,
  );
} else {
  check('wasm-referenced', false, 'the page lists no webpack runtime script');
}

if (wasmPath) {
  const wasm = await get(new URL(wasmPath, new URL(root, pageUrl)).href);
  const expected = expectedWasmSha();
  const actual = sha256(wasm.body);
  check(
    'wasm-served',
    wasm.status === 200 && wasm.type.includes('application/wasm') && (expected ? actual === expected : true),
    `${wasm.status} ${wasm.type}, ${wasm.body.length} B, sha256 ${actual.slice(0, 8)}…${expected ? (actual === expected ? ' = the pinned SDK' : ` (pinned SDK ${expected.slice(0, 8)}…)`) : ' (no pinned SDK to compare; set LOCKS_WASM_SHA256)'}`,
  );
} else {
  check('wasm-served', false, 'no wasm path to fetch');
}

const config = runtimeConfigFromHtml(html);
const usdtExpected = process.env.SERVED_CHECKS_USDT === 'on';
check(
  'usdt-config',
  Boolean(config) && config.usdtPaymentsEnabled === usdtExpected,
  `usdtPaymentsEnabled=${config?.usdtPaymentsEnabled ?? 'no runtime config'}`,
);

const service = (process.env.SERVICE_URL ?? config?.marketplaceUrl ?? '').replace(/\/+$/, '');
let serviceHealthResult = null;
if (service) {
  const health = await get(`${service}/health`).catch(() => null);
  // An answer that isn't JSON, like a proxy's own page, is no healthy service.
  const parsed = parseJsonBody(health);
  const body = parsed ?? {};
  serviceHealthResult = health ? { status: health.status, body } : null;
  check(
    'service-health',
    health?.status === 200 && parsed !== null && 'usdt_payments' in body === usdtExpected,
    `${service}/health ${health?.status ?? 'unreachable'}, usdt_payments ${'usdt_payments' in body ? 'present' : 'absent'}`,
  );
} else {
  check('service-health', false, 'no marketplace service URL in the served config; set SERVICE_URL');
}

const paykitExpectation = parsePaykitApiExpectation(process.env.SERVED_CHECKS_PAYKIT_API);
if (paykitExpectation.error) {
  check('paykit-server-api', false, paykitExpectation.error);
} else if (paykitExpectation.enabled) {
  const servedServiceUrl = String(config?.marketplaceUrl ?? '')
    .trim()
    .replace(/\/+$/, '');
  let servedServiceHealth = servedServiceUrl && servedServiceUrl === service ? serviceHealthResult : null;
  if (servedServiceUrl && servedServiceUrl !== service) {
    const health = await get(`${servedServiceUrl}/health`).catch(() => null);
    servedServiceHealth = health ? { status: health.status, body: parseJsonBody(health) ?? {} } : null;
  }
  const readyUrl = paykitHealthReadyUrl(config?.paykitSetupUrl);
  const readyResponse = readyUrl ? await get(readyUrl).catch(() => null) : null;
  const paykitReady = readyResponse ? { status: readyResponse.status, body: parseJsonBody(readyResponse) } : null;
  const drainedOldRequests = ['1', 'true', 'yes'].includes(
    String(process.env.SERVED_CHECKS_PAYKIT_DRAINED ?? '')
      .trim()
      .toLowerCase(),
  );
  for (const row of evaluatePaykitRolloutPreflight({
    config,
    proofOrigin: pageUrl,
    expectedApi: paykitExpectation.expected,
    expectedServiceUrl: process.env.SERVICE_URL,
    expectedPaykitSetupUrl: process.env.SERVED_CHECKS_PAYKIT_SETUP_URL,
    serviceHealth: servedServiceHealth,
    paykitReady,
    drainedOldRequests,
  })) {
    check(row.id, row.ok, row.detail);
  }
}

const failed = results.filter((row) => !row.ok).length;
console.log(`RESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${results.length - failed}/${results.length}`);
process.exit(failed === 0 ? 0 : 1);
