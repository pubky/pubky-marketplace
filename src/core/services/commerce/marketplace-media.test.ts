import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_MAX_RAW_SIZE, IMAGE_MAX_UPLOAD_SIZE } from '@/config/images';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode, ServerErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { AUTH_IO_TIMEOUT_MS } from '@/libs/http/io-deadline';
import { MarketplaceMediaService } from './marketplace-media';

const { fetchMock, getHomeserverOfMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  getHomeserverOfMock: vi.fn(),
}));

vi.mock('@synonymdev/pubky', () => ({
  Client: class {
    fetch = fetchMock;
  },
  PublicKey: {
    from: vi.fn((key: string) => key),
  },
  Pubky: {
    withClient: vi.fn(() => ({
      getHomeserverOf: getHomeserverOfMock,
    })),
  },
  resolvePubky: vi.fn((uri: string) => `https://resolved.example/${uri}`),
}));

vi.mock('@/config/network', () => ({
  getHomeserver: () => 'configured-homeserver',
  getHomeserverUrl: () => 'https://configured.example',
  getPkarrRelays: () => [],
}));

type TEncodedFormat = 'jpeg' | 'png' | 'gif' | 'webp' | 'avif';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" onload="document.title=1"><rect width="1" height="1"/></svg>';
const HTML = '<!doctype html><html><body><script>document.title = 1</script></body></html>';
const CHUNK_BYTES = 1024 * 1024;

async function encode(format: TEncodedFormat): Promise<Uint8Array<ArrayBuffer>> {
  const buffer = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 10, g: 120, b: 200 } } })
    .toFormat(format)
    .toBuffer();
  return new Uint8Array(buffer);
}

function mediaResponse(body: BodyInit, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers });
}

describe('MarketplaceMediaService', () => {
  const owner = 'y'.repeat(52);
  const uri = `pubky://${owner}/pub/pubky.app/marketplace/v1/media/image`;

  beforeEach(async () => {
    const png = await encode('png');
    fetchMock.mockImplementation(async () => mediaResponse(png, { 'content-type': 'image/png' }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [404, ClientErrorCode.NOT_FOUND],
    [410, ClientErrorCode.GONE],
  ])('answers media its owner removed (%i) without reporting it', async (status, code) => {
    fetchMock.mockResolvedValue(new Response('missing', { status }));
    const reportClient = vi.spyOn(Err, 'client');
    const reportServer = vi.spyOn(Err, 'server');

    const error = await MarketplaceMediaService.fetchMedia(uri).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code, context: { statusCode: status } });
    expect(reportClient).not.toHaveBeenCalled();
    expect(reportServer).not.toHaveBeenCalled();
  });

  it('still reports a media request the homeserver failed', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 500 }));
    const reportServer = vi.spyOn(Err, 'server');

    await expect(MarketplaceMediaService.fetchMedia(uri)).rejects.toMatchObject({
      code: ServerErrorCode.INVALID_RESPONSE,
      message: 'Marketplace media request failed.',
      context: { statusCode: 500 },
    });
    expect(reportServer).toHaveBeenCalledOnce();
  });

  it('fetches public media without credentials and attaches an abort signal', async () => {
    await MarketplaceMediaService.fetchMedia(`pubky://${owner}/pub/pubky.app/marketplace/v1/media/image`);

    expect(fetchMock).toHaveBeenCalledWith(
      `https://resolved.example/pubky://${owner}/pub/pubky.app/marketplace/v1/media/image`,
      { signal: expect.any(AbortSignal) },
    );
  });

  it.each([
    ['jpeg', 'image/jpeg'],
    ['png', 'image/png'],
    ['gif', 'image/gif'],
    ['webp', 'image/webp'],
    ['avif', 'image/avif'],
  ] as const)('types a real %s image from its bytes, not the declared type', async (format, type) => {
    const bytes = await encode(format);
    fetchMock.mockResolvedValue(mediaResponse(bytes, { 'content-type': 'text/html' }));

    const blob = await MarketplaceMediaService.fetchMedia(uri);

    expect(blob.type).toBe(type);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    ['image/png,text/html', HTML],
    ['image/x,image/svg+xml', SVG],
    ['image/svg+xml', SVG],
    ['text/html', HTML],
    ['image/png', SVG],
  ])(
    'shows no image for a body declared as %s that is not a raster image, without reporting it',
    async (type, body) => {
      fetchMock.mockResolvedValue(mediaResponse(body, { 'content-type': type }));
      const reportClient = vi.spyOn(Err, 'client');
      const reportServer = vi.spyOn(Err, 'server');

      const error = await MarketplaceMediaService.fetchMedia(uri).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ code: ClientErrorCode.UNPROCESSABLE, context: { reason: 'not_image' } });
      expect(reportClient).not.toHaveBeenCalled();
      expect(reportServer).not.toHaveBeenCalled();
    },
  );

  it('refuses a declared length over the upload cap before reading the body', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(CHUNK_BYTES));
        },
      },
      { highWaterMark: 0 },
    );
    fetchMock.mockResolvedValue(mediaResponse(body, { 'content-length': String(IMAGE_MAX_UPLOAD_SIZE + 1) }));

    await expect(MarketplaceMediaService.fetchMedia(uri)).rejects.toMatchObject({
      code: ClientErrorCode.PAYLOAD_TOO_LARGE,
      context: { reason: 'too_large', maxBytes: IMAGE_MAX_UPLOAD_SIZE },
    });
    expect(pulled).toBe(0);
  });

  it('stops an endless body with a false length at the upload cap', async () => {
    const png = await encode('png');
    let pulledBytes = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = pulledBytes === 0 ? png : new Uint8Array(CHUNK_BYTES);
          pulledBytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    fetchMock.mockResolvedValue(mediaResponse(body, { 'content-type': 'image/png', 'content-length': '96' }));

    await expect(MarketplaceMediaService.fetchMedia(uri)).rejects.toMatchObject({
      code: ClientErrorCode.PAYLOAD_TOO_LARGE,
    });
    expect(cancelled).toBe(true);
    expect(pulledBytes).toBeLessThanOrEqual(IMAGE_MAX_UPLOAD_SIZE + CHUNK_BYTES);
  });

  describe('fetchProfileImage', () => {
    const blobUri = `pubky://${owner}/pub/pubky.app/blobs/0034A0X7NJ52H`;

    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
      (char) => char.charCodeAt(0),
    );
    const avifHeader = new Uint8Array([0, 0, 0, 0x1c, ...new TextEncoder().encode('ftypavif'), 0, 0, 0, 0]);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const html = '<!doctype html><script>alert(1)</script>';
    const image = (body: BodyInit, contentType: string) =>
      new Response(body, { status: 200, headers: { 'content-type': contentType } });

    it("reads a Pubky App blob from its owner's homeserver", async () => {
      fetchMock.mockResolvedValue(image(png, 'image/png'));

      const blob = await MarketplaceMediaService.fetchProfileImage(blobUri);

      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png);
      expect(blob.type).toBe('image/png');
      expect(fetchMock).toHaveBeenCalledWith(`https://resolved.example/${blobUri}`, {
        signal: expect.any(AbortSignal),
      });
    });

    it.each([
      ['a valid PNG declared as HTML', png, 'text/html', 'image/png'],
      ['an AVIF declared as an untyped file', avifHeader, 'application/octet-stream', 'image/avif'],
    ])('types %s by its bytes', async (_label, body, contentType, type) => {
      fetchMock.mockResolvedValue(image(body, contentType));

      await expect(MarketplaceMediaService.fetchProfileImage(blobUri)).resolves.toMatchObject({ type });
    });

    it.each([
      ['an SVG', svg, 'image/svg+xml'],
      ['an SVG declared with a charset', svg, 'image/svg+xml;charset=utf-8'],
      ['an SVG declared in upper case', svg, 'IMAGE/SVG+XML'],
      ['an SVG declared as a PNG', svg, 'image/png'],
      ['an SVG declared as a list ending in SVG', svg, 'image/x,image/svg+xml'],
      ['HTML', html, 'text/html'],
      ['HTML declared as a list starting with PNG', html, 'image/png,text/html'],
      ['bytes declared as an image type they do not show', 'avif bytes', 'Image/AVIF; charset=binary'],
      ['an untyped file', 'bytes', 'application/octet-stream'],
    ])('refuses %s', async (_label, body, contentType) => {
      fetchMock.mockResolvedValue(image(body, contentType));

      await expect(MarketplaceMediaService.fetchProfileImage(blobUri)).rejects.toMatchObject({
        code: ServerErrorCode.INVALID_RESPONSE,
        message: 'Profile image is not a supported image.',
      });
    });

    it.each([
      ['without a length', {}],
      ['under a false length', { 'content-length': '12' }],
    ])('stops reading an oversized image %s at the limit', async (_label, headers: Record<string, string>) => {
      const chunk = new Uint8Array(1024 * 1024);
      let pulled = 0;
      let cancelled = false;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      fetchMock.mockResolvedValue(
        new Response(endless, { status: 200, headers: { 'content-type': 'image/png', ...headers } }),
      );

      await expect(MarketplaceMediaService.fetchProfileImage(blobUri)).rejects.toMatchObject({
        code: ServerErrorCode.INVALID_RESPONSE,
        message: 'Profile image is too large.',
      });
      expect(cancelled).toBe(true);
      expect(pulled).toBeLessThanOrEqual(IMAGE_MAX_RAW_SIZE + 2 * chunk.byteLength);
    });

    it('refuses an image declared over the limit without reading it', async () => {
      fetchMock.mockResolvedValue(
        new Response(png, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': String(IMAGE_MAX_RAW_SIZE + 1) },
        }),
      );

      await expect(MarketplaceMediaService.fetchProfileImage(blobUri)).rejects.toMatchObject({
        message: 'Profile image is too large.',
      });
    });

    it('refuses anything but a Pubky App blob before any request', async () => {
      for (const other of [uri, `pubky://${owner}/pub/pubky.app/profile.json`, 'https://cdn.example/avatar']) {
        await expect(MarketplaceMediaService.fetchProfileImage(other)).rejects.toMatchObject({
          code: ServerErrorCode.INVALID_RESPONSE,
        });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('answers a removed image without reporting it and cancels unread non-OK response bodies', async () => {
      const reportClient = vi.spyOn(Err, 'client');
      for (const [status, code] of [
        [404, ClientErrorCode.NOT_FOUND],
        [410, ClientErrorCode.GONE],
        [500, ServerErrorCode.INVALID_RESPONSE],
      ] as const) {
        const cancel = vi.fn();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
          },
          cancel,
        });
        fetchMock.mockResolvedValueOnce(new Response(stream, { status }));
        await expect(MarketplaceMediaService.fetchProfileImage(blobUri)).rejects.toMatchObject({ code });
        expect(cancel).toHaveBeenCalledTimes(1);
      }
      expect(reportClient).not.toHaveBeenCalled();
    });

    it('bounds stalled fetches, stalled response streams, and stalled homeserver lookups with an IO deadline', async () => {
      vi.useFakeTimers();
      try {
        let capturedSignal: AbortSignal | undefined;
        fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
          capturedSignal = init?.signal ?? undefined;
          return new Promise(() => {});
        });
        const stalledFetch = MarketplaceMediaService.fetchProfileImage(blobUri).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(AUTH_IO_TIMEOUT_MS);
        await expect(stalledFetch).resolves.toMatchObject({ code: TimeoutErrorCode.REQUEST_TIMEOUT });
        expect(capturedSignal?.aborted).toBe(true);

        const cancel = vi.fn();
        const stalledBody = new ReadableStream<Uint8Array>({
          pull() {
            return new Promise(() => {});
          },
          cancel,
        });
        fetchMock.mockResolvedValueOnce(new Response(stalledBody, { status: 200 }));
        const stalledStream = MarketplaceMediaService.fetchProfileImage(blobUri).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(AUTH_IO_TIMEOUT_MS);
        await expect(stalledStream).resolves.toMatchObject({ code: TimeoutErrorCode.REQUEST_TIMEOUT });
        expect(cancel).toHaveBeenCalledTimes(1);

        getHomeserverOfMock.mockReturnValueOnce(new Promise(() => {}));
        const stalledLookup = MarketplaceMediaService.getOwnerHomeserver(owner).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(AUTH_IO_TIMEOUT_MS);
        await expect(stalledLookup).resolves.toMatchObject({ code: TimeoutErrorCode.REQUEST_TIMEOUT });
      } finally {
        vi.useRealTimers();
      }
    });

    it('completes slow steady image downloads past 15 s while still aborting a 15 s idle stall', async () => {
      vi.useFakeTimers();
      try {
        const partA = png.slice(0, 16);
        const partB = png.slice(16, 32);
        const partC = png.slice(32);
        const slowStream = new ReadableStream<Uint8Array>({
          start(controller) {
            setTimeout(() => controller.enqueue(partA), 5_000);
            setTimeout(() => controller.enqueue(partB), 12_000);
            setTimeout(() => {
              controller.enqueue(partC);
              controller.close();
            }, 20_000);
          },
        });
        fetchMock.mockResolvedValueOnce(new Response(slowStream, { status: 200 }));

        const slowDownload = MarketplaceMediaService.fetchProfileImage(blobUri);
        await vi.advanceTimersByTimeAsync(20_000);
        const blob = await slowDownload;
        expect(blob.type).toBe('image/png');
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
