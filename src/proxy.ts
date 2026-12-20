import { type NextRequest, NextResponse } from 'next/server';
import { APP_ROUTES, getMarketplaceShopRoute } from '@/app/routes';
import { decideStoreRoute, STORE_NOT_FOUND_PATHNAME } from '@/app/store-route-policy';
import type { StoreState } from '@/config/store-mode';
import { LANGUAGE_COOKIE, resolveLanguage } from '@/i18n/locales';
import { getEmbeddedFlag, getFrameAncestors, getLocale } from '@/libs/runtime-config/runtime-config';
import { buildFramingHeaders } from '@/libs/security/headers';
import { renderStoreUnavailableHtml } from '@/libs/store-claim/store-unavailable-document';
import { resolveStoreState } from '@/libs/store-state/store-state.server';

/**
 * Sets the framing and opener headers on every document and API response.
 *
 * The `frame-ancestors` allow-list is a runtime value, so it cannot live in
 * `next.config.ts` `headers()`, which Next.js evaluates once at build time. One
 * image therefore serves a locked-down deployment and an embeddable one,
 * depending only on `PUBKY_RUNTIME_FRAME_ANCESTORS`.
 *
 * In store mode it also applies the store route policy (`src/app/store-route-policy.ts`).
 */

export async function proxy(request: NextRequest) {
  const state = await resolveStoreState();
  const response = storeModeResponse(request, state) ?? NextResponse.next();
  const pathname = request.nextUrl.pathname;
  if (state.kind !== 'off' && state.claimMode && (pathname === '/' || pathname === APP_ROUTES.SETUP)) {
    response.headers.set('X-Robots-Tag', 'noindex');
  }
  if (pathname === APP_ROUTES.SETUP) response.headers.set('Referrer-Policy', 'no-referrer');
  for (const { key, value } of buildFramingHeaders(getFrameAncestors(), getEmbeddedFlag())) {
    response.headers.set(key, value);
  }
  return response;
}

function storeModeResponse(request: NextRequest, state: StoreState): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  if (state.kind === 'off') {
    if (pathname !== '/') return null;
    // A redirect in `next.config.ts` would run before this proxy and hide an unclaimed store's holding page.
    const url = request.nextUrl.clone();
    url.pathname = APP_ROUTES.MARKETPLACE;
    return NextResponse.redirect(url, 307);
  }
  if (state.kind !== 'unavailable' && pathname === STORE_NOT_FOUND_PATHNAME) return null;
  const decision = decideStoreRoute(pathname, state);
  if (decision.kind === 'allow') return null;
  if (decision.kind === 'unavailable') {
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return NextResponse.json(
        { error: 'STORE_UNAVAILABLE' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    // Rewriting to an app-owned page can also render the feeds catch-all in a production build.
    const locale = resolveLanguage(
      request.cookies.get(LANGUAGE_COOKIE)?.value,
      request.headers.get('accept-language'),
      safeGetDeploymentLocale(),
    );
    return new NextResponse(renderStoreUnavailableHtml(locale), {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Accept-Language, Cookie',
      },
    });
  }
  const url = request.nextUrl.clone();
  if (decision.kind === 'store-home' && state.kind === 'claimed') {
    url.pathname = getMarketplaceShopRoute(state.seller);
    url.search = '';
    return NextResponse.redirect(url, 307);
  }
  url.pathname = STORE_NOT_FOUND_PATHNAME;
  return NextResponse.rewrite(url);
}

function safeGetDeploymentLocale(): string | undefined {
  try {
    return getLocale();
  } catch {
    return undefined;
  }
}

export const config = {
  // Static build output and optimised images are not documents, so framing policy is moot
  // there; skipping them keeps the proxy off the CDN-served asset path.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
