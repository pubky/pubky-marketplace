import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommerceShopFixture } from '@/test/fixtures/commerce/commerce';
import { renderShopOg } from './renderShopOg';

const { fetchShopMock, fetchOgMediaResultMock, ogImageResponseMock, renderMarketplaceMock } = vi.hoisted(() => ({
  fetchShopMock: vi.fn(),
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
  fetchShopForMetadata: fetchShopMock,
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

describe('renderShopOg fallback caching', () => {
  beforeEach(() => {
    fetchShopMock.mockReset();
    fetchOgMediaResultMock.mockReset();
    ogImageResponseMock.mockClear();
    renderMarketplaceMock.mockClear();
  });

  it('returns a 200 no-store fallback when shop metadata is unavailable', async () => {
    fetchShopMock.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });

    const response = await renderShopOg({
      sellerPubky: '8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('fetches the shop avatar and banner and caches cards with ordinary missing or loaded media', async () => {
    const record = createCommerceShopFixture({
      ownerPubky: '8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy',
      avatarUrl:
        'pubky://8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy/pub/pubky.app/marketplace/v1/media/avatar',
      bannerUrl:
        'pubky://8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy/pub/pubky.app/marketplace/v1/media/banner',
    });
    fetchShopMock.mockResolvedValue({ kind: 'found', record });
    fetchOgMediaResultMock.mockResolvedValue({ kind: 'missing' });

    const response = await renderShopOg({ sellerPubky: record.ownerPubky });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
    );
    expect(fetchOgMediaResultMock).toHaveBeenCalledWith(record.avatarUrl);
    expect(fetchOgMediaResultMock).toHaveBeenCalledWith(record.bannerUrl);
  });

  it.each([
    [
      'avatar saturated',
      { kind: 'degraded', reason: 'saturated' } as const,
      { kind: 'ok', dataUri: 'data:image/png;base64,AA' } as const,
    ],
    [
      'banner timed out',
      { kind: 'ok', dataUri: 'data:image/png;base64,AA' } as const,
      { kind: 'degraded', reason: 'timeout' } as const,
    ],
  ])(
    'returns Cache-Control: no-store when shop media degrades transiently (%s)',
    async (_label, avatarRes, bannerRes) => {
      const record = createCommerceShopFixture({
        ownerPubky: '8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy',
        avatarUrl:
          'pubky://8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy/pub/pubky.app/marketplace/v1/media/avatar',
        bannerUrl:
          'pubky://8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy/pub/pubky.app/marketplace/v1/media/banner',
      });
      fetchShopMock.mockResolvedValue({ kind: 'found', record });
      fetchOgMediaResultMock.mockResolvedValueOnce(avatarRes).mockResolvedValueOnce(bannerRes);

      const response = await renderShopOg({ sellerPubky: record.ownerPubky });

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
    },
  );
});
