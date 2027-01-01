// @vitest-environment node
import { describe, expect, it } from 'vitest';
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

// Shape written by Next.js 16 for a build with many chunks (trimmed from the staging Shop's webpack runtime,
// 14 Oct 2026): ids with a special name are literal paths, the rest come from a name map and a hash map.
const MANY_CHUNKS_RUNTIME =
  's.u=e=>234===e?"static/chunks/76567b6f-f10e15270bb8b0cf.js":8035===e?"static/chunks/8035-b3c9bcf1aacb0a08.js"' +
  ':"static/chunks/"+(({6079:"363642f4",9268:"aaea2bcf"})[e]||e)+"."+({124:"008953e7752c14d1",6079:"1111111111111111",' +
  '7328:"bf44c98a05a65518",9957:"504a48b36288a679"})[e]+".js",s.miniCssF=e=>"static/css/"+({4023:"bdae8691c710cb70"})[e]+".css"';

// The plain shape: no special names.
const SIMPLE_RUNTIME = 's.u=e=>"static/chunks/"+e+"."+({7328:"bf44c98a05a65518",9957:"504a48b36288a679"})[e]+".js"';

describe('chunkPathsFromRuntime', () => {
  it('reads literal paths, the name map and the hash map of a many-chunk runtime', () => {
    expect(chunkPathsFromRuntime(MANY_CHUNKS_RUNTIME).sort()).toEqual(
      [
        'static/chunks/76567b6f-f10e15270bb8b0cf.js',
        'static/chunks/8035-b3c9bcf1aacb0a08.js',
        'static/chunks/124.008953e7752c14d1.js',
        'static/chunks/363642f4.1111111111111111.js',
        'static/chunks/7328.bf44c98a05a65518.js',
        'static/chunks/9957.504a48b36288a679.js',
      ].sort(),
    );
  });

  it('reads the plain id-to-hash runtime', () => {
    expect(chunkPathsFromRuntime(SIMPLE_RUNTIME)).toEqual([
      'static/chunks/7328.bf44c98a05a65518.js',
      'static/chunks/9957.504a48b36288a679.js',
    ]);
  });

  it('does not take CSS or unrelated maps for chunks', () => {
    expect(chunkPathsFromRuntime('s.miniCssF=e=>"static/css/"+({4023:"bdae"})[e]+".css"')).toEqual([]);
    expect(chunkPathsFromRuntime('')).toEqual([]);
  });
});

describe('page scripts', () => {
  const html =
    '<script src="/shop-embed/_next/static/chunks/webpack-ccce.js" async=""></script>' +
    '<script src="/shop-embed/_next/static/chunks/main-app-1.js?v=2" async=""></script>' +
    '<script src="/shop-embed/_next/static/chunks/main-app-1.js" async=""></script>' +
    '<script src="https://cdn.example/analytics.js"></script>';

  it('lists script sources once, without query strings', () => {
    expect(scriptSources(html)).toEqual([
      '/shop-embed/_next/static/chunks/webpack-ccce.js',
      '/shop-embed/_next/static/chunks/main-app-1.js',
      'https://cdn.example/analytics.js',
    ]);
  });

  it('finds the asset root under a mount path and the runtime script', () => {
    const sources = scriptSources(html);
    expect(assetRoot(sources)).toBe('/shop-embed/_next/');
    expect(runtimeSource(sources)).toBe('/shop-embed/_next/static/chunks/webpack-ccce.js');
    expect(assetRoot(['/_next/static/chunks/a.js'])).toBe('/_next/');
    expect(assetRoot(['https://cdn.example/analytics.js'])).toBeNull();
  });
});

describe('locksWasmPaths', () => {
  it('finds the hashed Locks wasm and ignores other wasm assets', () => {
    const chunk =
      'n.p+"static/media/locks_sdk_wasm_bg.a32d883a.wasm";n.p+"static/media/paykit_wasm_bg.302632dd.wasm";' +
      'n.p+"static/media/locks_sdk_wasm_bg.a32d883a.wasm"';
    expect(locksWasmPaths(chunk)).toEqual(['static/media/locks_sdk_wasm_bg.a32d883a.wasm']);
    expect(locksWasmPaths('no wasm here')).toEqual([]);
  });
});

describe('runtimeConfigFromHtml', () => {
  it('extracts the frozen runtime config object from served HTML', () => {
    const html =
      '<html><script>window.__PUBKY_CONFIG__=Object.freeze({"paykitServerApi":"upstream","paykitSetupUrl":"https://paykit.example/setup"})</script></html>';
    expect(runtimeConfigFromHtml(html)).toEqual({
      paykitServerApi: 'upstream',
      paykitSetupUrl: 'https://paykit.example/setup',
    });
    expect(runtimeConfigFromHtml('<html></html>')).toBeNull();
  });
});

describe('Paykit v0.2 rollout preflight', () => {
  const validUpstreamConfig = {
    commerceAdapterMode: 'locks-paykit',
    marketplaceUrl: 'https://api.shop.example',
    paykitSetupUrl: 'https://paykit.shop.example/setup',
    paykitServerApi: 'upstream',
  };
  // What the v0.2 server answers on /health/ready once every component is up.
  const V02_READY = {
    status: 'ready',
    postgres: 'ready',
    electrum: 'ready',
    paykit_delivery: 'ready',
    outbox: 'ready',
  };

  it('parses valid SERVED_CHECKS_PAYKIT_API values and rejects unknown ones', () => {
    expect(parsePaykitApiExpectation(undefined)).toEqual({ enabled: false, expected: null, error: null });
    expect(parsePaykitApiExpectation('')).toEqual({ enabled: false, expected: null, error: null });
    expect(parsePaykitApiExpectation('upstream')).toEqual({ enabled: true, expected: 'upstream', error: null });
    expect(parsePaykitApiExpectation('fork')).toEqual({ enabled: true, expected: 'fork', error: null });
    expect(parsePaykitApiExpectation('v0.2').error).toMatch(/upstream.*fork/);
  });

  it('passes when served config, healthy service, upstream paykit server and drain confirmation all match', () => {
    const results = evaluatePaykitRolloutPreflight({
      config: validUpstreamConfig,
      expectedApi: 'upstream',
      expectedServiceUrl: 'https://api.shop.example/',
      expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
      serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true } } },
      paykitReady: { status: 200, body: V02_READY },
      drainedOldRequests: true,
    });
    expect(results.every((row) => row.ok)).toBe(true);
    expect(results.map((row) => row.id)).toEqual([
      'paykit-server-api',
      'paykit-service-match',
      'paykit-setup-url',
      'paykit-old-requests-drained',
    ]);
  });

  it('fails when the served page still exposes the fork default, omits paykitServerApi, or disables durable commerce', () => {
    for (const override of [
      { paykitServerApi: 'fork' },
      { paykitServerApi: undefined },
      { commerceAdapterMode: 'unavailable' },
    ]) {
      const results = evaluatePaykitRolloutPreflight({
        config: { ...validUpstreamConfig, ...override },
        expectedApi: 'upstream',
        expectedServiceUrl: 'https://api.shop.example',
        expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
        serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true } } },
        paykitReady: { status: 200, body: V02_READY },
        drainedOldRequests: true,
      });
      expect(results.find((row) => row.id === 'paykit-server-api')?.ok).toBe(false);
    }
  });

  it('fails on mismatched service, fork or non-Paykit /health/ready, wrong setup URL, or undrained requests', () => {
    const results = evaluatePaykitRolloutPreflight({
      config: {
        ...validUpstreamConfig,
        marketplaceUrl: 'https://old-api.shop.example',
        paykitSetupUrl: 'https://old-paykit.shop.example/setup',
      },
      expectedApi: 'upstream',
      expectedServiceUrl: 'https://api.shop.example',
      expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
      serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: false } } },
      paykitReady: { status: 200, body: { ...V02_READY, stack_id: 'fork' } },
      drainedOldRequests: false,
    });
    expect(results.find((row) => row.id === 'paykit-server-api')?.ok).toBe(true);
    expect(results.find((row) => row.id === 'paykit-service-match')?.ok).toBe(false);
    expect(results.find((row) => row.id === 'paykit-setup-url')?.ok).toBe(false);
    expect(results.find((row) => row.id === 'paykit-old-requests-drained')?.ok).toBe(false);

    const nonPaykitReady = evaluatePaykitRolloutPreflight({
      config: validUpstreamConfig,
      proofOrigin: 'https://shop.example',
      expectedApi: 'upstream',
      expectedServiceUrl: 'https://api.shop.example',
      expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
      serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true } } },
      paykitReady: { status: 200, body: {} },
      drainedOldRequests: true,
    });
    expect(nonPaykitReady.find((row) => row.id === 'paykit-setup-url')?.ok).toBe(false);
  });

  it.each([
    ['accepts the v0.2 server once every component is ready', {}, true],
    ['rejects a degraded delivery', { paykit_delivery: 'degraded' }, false],
    ['rejects an outbox that is not ready', { outbox: 'not_ready' }, false],
    ['rejects a server that is degraded overall', { status: 'degraded' }, false],
  ])('%s', (_name, override, ok) => {
    const results = evaluatePaykitRolloutPreflight({
      config: validUpstreamConfig,
      expectedApi: 'upstream',
      expectedServiceUrl: 'https://api.shop.example',
      expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
      serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true } } },
      paykitReady: { status: 200, body: { ...V02_READY, ...override } },
      drainedOldRequests: true,
    });
    expect(results.find((row) => row.id === 'paykit-setup-url')?.ok).toBe(ok);
  });

  it('rejects degraded /health/ready, stale service rail probes, query/hash setup URLs, and loopback defaults on remote targets', () => {
    expect(paykitHealthReadyUrl('https://paykit.shop.example/setup')).toBe('https://paykit.shop.example/health/ready');
    expect(paykitHealthReadyUrl('https://shop.example/paykit/setup')).toBe('https://shop.example/paykit/health/ready');
    expect(paykitHealthReadyUrl('https://paykit.shop.example/setup?foo=1')).toBeNull();
    expect(paykitHealthReadyUrl('https://paykit.shop.example/setup#frag')).toBeNull();

    const degraded = evaluatePaykitRolloutPreflight({
      config: validUpstreamConfig,
      proofOrigin: 'https://shop.example',
      expectedApi: 'upstream',
      expectedServiceUrl: 'https://api.shop.example',
      expectedPaykitSetupUrl: 'https://paykit.shop.example/setup',
      serviceHealth: {
        status: 200,
        body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true, age_seconds: 180 } },
      },
      paykitReady: { status: 200, body: { ...V02_READY, status: 'degraded', paykit_delivery: 'degraded' } },
      drainedOldRequests: true,
    });
    expect(degraded.find((row) => row.id === 'paykit-service-match')?.ok).toBe(false);
    expect(degraded.find((row) => row.id === 'paykit-setup-url')?.ok).toBe(false);

    const loopbackOnRemote = evaluatePaykitRolloutPreflight({
      config: {
        ...validUpstreamConfig,
        marketplaceUrl: 'http://localhost:3100',
        paykitSetupUrl: 'http://localhost:3102/setup',
      },
      proofOrigin: 'https://shop.example',
      expectedApi: 'upstream',
      expectedServiceUrl: undefined,
      expectedPaykitSetupUrl: undefined,
      serviceHealth: { status: 200, body: { status: 'ok', paykit_rail: { bitcoin_offer_available: true } } },
      paykitReady: { status: 200, body: V02_READY },
      drainedOldRequests: true,
    });
    expect(loopbackOnRemote.find((row) => row.id === 'paykit-service-match')?.ok).toBe(false);
    expect(loopbackOnRemote.find((row) => row.id === 'paykit-setup-url')?.ok).toBe(false);
  });
});
