import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommerceListingFixture } from '@/test/fixtures/commerce/commerce';
import { renderListingOg } from './renderListingOg';

const { fetchListingMock, fetchOgMediaResultMock, ogImageResponseMock, renderMarketplaceMock } = vi.hoisted(() => ({
  fetchListingMock: vi.fn(),
  fetchOgMediaResultMock: vi.fn(),
  ogImageResponseMock: vi.fn(
    (_element: unknown, headers: Record<string, string>) =>
      ({ status: 200, headers: new Headers(headers) }) as Response,
  ),
  renderMarketplaceMock: vi.fn((headers?: Record<string, string>) =>
    Promise.resolve(
      new Response('fallback', {
        status: 200,
        headers: headers ?? { 'cache-control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=86400' },
      }),
    ),
  ),
}));

vi.mock('./ogCommerceData', () => ({
  fetchListingForMetadata: fetchListingMock,
  fetchOgMediaResult: fetchOgMediaResultMock,
  OG_COMMERCE_CACHE_HEADERS: { 'cache-control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=86400' },
  OG_NO_STORE_CACHE_HEADERS: { 'cache-control': 'no-store' },
}));

vi.mock('./renderMarketplaceOg', () => ({
  OgMarketplaceFooter: () => null,
  renderMarketplaceOg: renderMarketplaceMock,
}));

vi.mock('./ogImageResponse', () => ({
  ogImageResponse: ogImageResponseMock,
}));

const params = {
  sellerPubky: '8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy',
  listingId: 'aa540efdabb144c0babc304c5d19f1d3',
};

describe('renderListingOg fallback caching', () => {
  beforeEach(() => {
    fetchListingMock.mockReset();
    fetchOgMediaResultMock.mockReset();
    ogImageResponseMock.mockClear();
    renderMarketplaceMock.mockClear();
  });

  it('returns a 200 no-store fallback when metadata is unavailable', async () => {
    fetchListingMock.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });

    const response = await renderListingOg(params);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns a cacheable fallback for a genuine not-found result', async () => {
    fetchListingMock.mockResolvedValue({ kind: 'not_found' });

    const response = await renderListingOg(params);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
    );
  });

  it('fetches the first listing image through the seller-hosted media helper and caches healthy responses', async () => {
    const record = createCommerceListingFixture({ ownerPubky: params.sellerPubky });
    fetchListingMock.mockResolvedValue({ kind: 'found', record });
    fetchOgMediaResultMock.mockResolvedValue({ kind: 'ok', dataUri: 'data:image/png;base64,AAAA' });

    const response = await renderListingOg({ sellerPubky: params.sellerPubky, listingId: record.listingId });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
    );
    expect(fetchOgMediaResultMock).toHaveBeenCalledWith(record.media[0].url);
  });

  it('does not fetch listing media for adult-only listings', async () => {
    const record = createCommerceListingFixture({ ownerPubky: params.sellerPubky, adultOnly: true });
    fetchListingMock.mockResolvedValue({ kind: 'found', record });

    const response = await renderListingOg({ sellerPubky: params.sellerPubky, listingId: record.listingId });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
    );
    expect(fetchOgMediaResultMock).not.toHaveBeenCalled();
  });

  it('renders a cacheable text-only card when listing media is ordinarily missing (404 / non-image)', async () => {
    const record = createCommerceListingFixture({ ownerPubky: params.sellerPubky });
    fetchListingMock.mockResolvedValue({ kind: 'found', record });
    fetchOgMediaResultMock.mockResolvedValue({ kind: 'missing' });

    const response = await renderListingOg({ sellerPubky: params.sellerPubky, listingId: record.listingId });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
    );
    expect(renderMarketplaceMock).not.toHaveBeenCalled();
    expect(ogImageResponseMock).toHaveBeenCalledOnce();
    expect(JSON.stringify(ogImageResponseMock.mock.calls[0][0])).toContain(record.title);
  });

  it.each(['saturated', 'timeout', 'transient'] as const)(
    'returns Cache-Control: no-store when listing media degrades transiently (%s)',
    async (reason) => {
      const record = createCommerceListingFixture({ ownerPubky: params.sellerPubky });
      fetchListingMock.mockResolvedValue({ kind: 'found', record });
      fetchOgMediaResultMock.mockResolvedValue({ kind: 'degraded', reason });

      const response = await renderListingOg({ sellerPubky: params.sellerPubky, listingId: record.listingId });

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(renderMarketplaceMock).not.toHaveBeenCalled();
    },
  );

  it('falls back to the static marketplace preview when rendering fails', async () => {
    const record = createCommerceListingFixture({ ownerPubky: params.sellerPubky });
    fetchListingMock.mockResolvedValue({ kind: 'found', record });
    fetchOgMediaResultMock.mockResolvedValue({ kind: 'missing' });
    ogImageResponseMock.mockImplementation(() => {
      throw new Error('render failed');
    });

    const response = await renderListingOg({ sellerPubky: params.sellerPubky, listingId: record.listingId });

    expect(response.status).toBe(200);
    expect(renderMarketplaceMock).toHaveBeenCalledOnce();
  });
});
