import { Client, Pubky, PublicKey, resolvePubky } from '@synonymdev/pubky';
import { IMAGE_MAX_RAW_SIZE, IMAGE_MAX_UPLOAD_SIZE } from '@/config/images';
import { getPkarrRelays } from '@/config/network';
import { getProfileImageBlobOwner, isValidMarketplaceMediaUri } from '@/libs/commerce/media-url';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode, ServerErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { HttpStatusCode } from '@/libs/http/http.types';
import { AUTH_IO_TIMEOUT_MS, withIoDeadline } from '@/libs/http/io-deadline';
import { readRasterImage } from '@/libs/media/image-bytes';

const mediaClient = new Client({ pkarr: { relays: getPkarrRelays() } });
const mediaSdk = Pubky.withClient(mediaClient);

/** Idle gap before an unresponsive media stream is cancelled; resets on every received chunk. */
const MEDIA_BODY_IDLE_TIMEOUT_MS = AUTH_IO_TIMEOUT_MS;
/** Hard wall-clock ceiling for a single raster image download so trickle streams remain bounded. */
const MEDIA_BODY_MAX_DURATION_MS = 120_000;

type PublicBlobRead = { operation: string; label: string; service: ErrorService };

export class MarketplaceMediaService {
  private constructor() {}

  static async getOwnerHomeserver(owner: string): Promise<string | null> {
    const publicKey = PublicKey.from(owner);
    const homeserver = await withIoDeadline(() => mediaSdk.getHomeserverOf(publicKey), {
      service: ErrorService.Homeserver,
      operation: 'getOwnerHomeserver',
      timeoutMs: AUTH_IO_TIMEOUT_MS,
    });
    return homeserver?.z32() ?? null;
  }

  static async fetchMedia(uri: string): Promise<Blob> {
    if (!isValidMarketplaceMediaUri(uri)) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace media URI is not public marketplace media.', {
        service: ErrorService.Marketplace,
        operation: 'fetchMedia',
      });
    }
    const read = {
      operation: 'fetchMedia',
      label: 'Marketplace media',
      service: ErrorService.Marketplace,
    };
    // The owner's homeserver chooses the declared type, so the blob is typed
    // from its bytes. Media that is not a raster image, or is larger than the
    // Shop writes, is shown as no image, like removed media.
    const image = await this.fetchPublicRasterImage(uri, IMAGE_MAX_UPLOAD_SIZE, read);
    if (!image.ok) {
      throw new AppError({
        category: ErrorCategory.Client,
        code: image.reason === 'too_large' ? ClientErrorCode.PAYLOAD_TOO_LARGE : ClientErrorCode.UNPROCESSABLE,
        message:
          image.reason === 'too_large'
            ? 'Marketplace media is too large.'
            : 'Marketplace media is not a supported image.',
        service: ErrorService.Marketplace,
        operation: 'fetchMedia',
        context: { reason: image.reason, maxBytes: IMAGE_MAX_UPLOAD_SIZE },
      });
    }
    return image.blob;
  }

  /** A profile image blob (`/pub/pubky.app/blobs/<id>`) from its owner's homeserver. */
  static async fetchProfileImage(uri: string): Promise<Blob> {
    if (getProfileImageBlobOwner(uri) === null) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Profile image URI is not a Pubky App blob.', {
        service: ErrorService.Homeserver,
        operation: 'fetchProfileImage',
      });
    }
    const read = { operation: 'fetchProfileImage', label: 'Profile image', service: ErrorService.Homeserver };
    // Any user's homeserver chooses these bytes and their declared type, and the
    // resulting `blob:` URL is same-origin with the app, so only the bytes type it.
    const image = await this.fetchPublicRasterImage(uri, IMAGE_MAX_RAW_SIZE, read);
    if (image.ok) return image.blob;
    if (image.reason === 'too_large') {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Profile image is too large.', {
        ...read,
        context: { limitBytes: IMAGE_MAX_RAW_SIZE },
      });
    }
    throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Profile image is not a supported image.', read);
  }

  private static async fetchPublicRasterImage(
    uri: string,
    maxBytes: number,
    read: PublicBlobRead,
  ): Promise<Awaited<ReturnType<typeof readRasterImage>>> {
    const response = await withIoDeadline((signal) => this.fetchPublicResponse(uri, read, signal), {
      service: read.service,
      operation: read.operation,
      timeoutMs: AUTH_IO_TIMEOUT_MS,
    });
    return await this.readRasterImageWithIdleDeadline(response, maxBytes, read);
  }

  private static async readRasterImageWithIdleDeadline(
    response: Response,
    maxBytes: number,
    read: PublicBlobRead,
  ): Promise<Awaited<ReturnType<typeof readRasterImage>>> {
    const controller = new AbortController();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOutError: AppError | null = null;

    const triggerTimeout = (timeoutMs: number) => {
      if (timedOutError) return;
      timedOutError = Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, `${read.operation} timed out`, {
        service: read.service,
        operation: read.operation,
        context: { timeoutMs },
      });
      controller.abort(timedOutError);
    };

    const resetIdleTimer = () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => triggerTimeout(MEDIA_BODY_IDLE_TIMEOUT_MS), MEDIA_BODY_IDLE_TIMEOUT_MS);
    };

    resetIdleTimer();
    totalTimer = setTimeout(() => triggerTimeout(MEDIA_BODY_MAX_DURATION_MS), MEDIA_BODY_MAX_DURATION_MS);

    try {
      return await readRasterImage(response, maxBytes, controller.signal, resetIdleTimer);
    } catch (error) {
      if (timedOutError) throw timedOutError;
      throw error;
    } finally {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      if (totalTimer !== undefined) clearTimeout(totalTimer);
    }
  }

  private static async fetchPublicResponse(
    uri: string,
    { operation, label, service }: PublicBlobRead,
    signal: AbortSignal,
  ): Promise<Response> {
    const response = await mediaClient.fetch(resolvePubky(uri), { signal });
    if (signal.aborted) {
      await response.body?.cancel().catch(() => undefined);
      throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    // A listing or profile can name an image its owner has since deleted; the UI
    // shows no image for it, so a missing file is not a failure worth reporting.
    if (response.status === HttpStatusCode.NOT_FOUND || response.status === HttpStatusCode.GONE) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError({
        category: ErrorCategory.Client,
        code: response.status === HttpStatusCode.NOT_FOUND ? ClientErrorCode.NOT_FOUND : ClientErrorCode.GONE,
        message: `${label} was not found.`,
        service,
        operation,
        context: { statusCode: response.status },
      });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, `${label} request failed.`, {
        service,
        operation,
        context: { statusCode: response.status },
      });
    }
    return response;
  }
}
