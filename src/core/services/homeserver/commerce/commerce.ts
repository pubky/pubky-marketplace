import { DIGITAL_DELIVERABLE_LOG_PATH } from '@/libs/commerce/digital-file';
import { ErrorService } from '@/libs/error/error.types';
import { HttpMethod } from '@/libs/http/http.types';
import { AUTH_IO_TIMEOUT_MS, withIoDeadline } from '@/libs/http/io-deadline';
import { HomeserverService } from '@/services/homeserver/homeserver';

/** Byte ceiling for public commerce JSON records (shops, listings, drops, reviews). */
export const MAX_COMMERCE_JSON_BYTES = 512 * 1024;

export class CommerceHomeserverService {
  private constructor() {}

  static async fetchJson(url: string, logUrl?: string): Promise<unknown> {
    return await HomeserverService.request<unknown>({
      method: HttpMethod.GET,
      url,
      logUrl,
      maxBytes: MAX_COMMERCE_JSON_BYTES,
    });
  }

  /**
   * A JSON read where a missing record is an ordinary answer, not an error.
   * Oversized bodies reject with `PAYLOAD_TOO_LARGE` by default so callers
   * never mistake a large record for a 404; tolerant discovery paths opt in
   * explicitly with `{ allowOversized: true }`.
   */
  static async fetchJsonIfFound(
    url: string,
    logUrl?: string,
    options: { allowOversized?: boolean } = {},
  ): Promise<{ found: false; tooLarge?: boolean; unreachable?: boolean } | { found: true; json: unknown }> {
    return await HomeserverService.getJsonIfFound<unknown>({
      url,
      maxBytes: MAX_COMMERCE_JSON_BYTES,
      rejectTooLarge: !options.allowOversized,
      ...(logUrl === undefined ? {} : { logUrl }),
    });
  }

  static async putJson(
    url: string,
    bodyJson: Record<string, unknown>,
    options: { singleAttempt?: boolean } = {},
  ): Promise<void> {
    await HomeserverService.request({ method: HttpMethod.PUT, url, bodyJson, singleAttempt: options.singleAttempt });
  }

  static async putMedia(url: string, bytes: Uint8Array): Promise<void> {
    await HomeserverService.putBlob({ url, blob: bytes });
  }

  static async delete(url: string, logUrl?: string, options: { singleAttempt?: boolean } = {}): Promise<void> {
    await HomeserverService.request({ method: HttpMethod.DELETE, url, logUrl, singleAttempt: options.singleAttempt });
  }

  /**
   * Writes an encrypted digital deliverable. Its path appears in no public
   * record, so errors and logs carry the redacted deliverables path only.
   */
  static async putDeliverable(url: string, ciphertext: Uint8Array): Promise<void> {
    await HomeserverService.putBlob({ url, blob: ciphertext, logUrl: DIGITAL_DELIVERABLE_LOG_PATH });
  }

  /** Deletes an encrypted deliverable no version references, logging the redacted path only. */
  static async deleteDeliverable(url: string): Promise<void> {
    await HomeserverService.request({ method: HttpMethod.DELETE, url, logUrl: DIGITAL_DELIVERABLE_LOG_PATH });
  }

  /**
   * Reads a seller's encrypted deliverable (a public read), logging the
   * redacted path only and refusing a body over `maxBytes`.
   */
  static async getDeliverable(url: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    return await HomeserverService.getBlob({ url, logUrl: DIGITAL_DELIVERABLE_LOG_PATH, maxBytes });
  }

  /** The raw bytes of a public or owned record, refusing a body over `maxBytes`; rejects with a 404 when there is none. */
  static async getBytes(url: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    // Profile and listing writers may hold a cross-tab lock for this read.
    return await withIoDeadline((signal) => HomeserverService.getBlob({ url, maxBytes, signal }), {
      service: ErrorService.Homeserver,
      operation: 'getBytes',
      timeoutMs: AUTH_IO_TIMEOUT_MS,
    });
  }

  /** Up to `limit` files under a directory, after `cursor` (a file URL of an earlier page) when given. */
  static async list(directoryUrl: string, limit: number, logUrl?: string, cursor?: string): Promise<string[]> {
    return await HomeserverService.list({ baseDirectory: directoryUrl, limit, logUrl, cursor });
  }

  /** One shallow page of a directory, starting after `cursor` (the last URL of the previous page). */
  static async listPage(directoryUrl: string, limit: number, cursor?: string): Promise<string[]> {
    return await HomeserverService.list({ baseDirectory: directoryUrl, limit, cursor, shallow: true });
  }

  /** Every file under a directory, paged until exhausted; a failed page rejects, so a caller never counts a partial listing. */
  static async listAll(directoryUrl: string): Promise<string[]> {
    return await HomeserverService.listAll({ baseDirectory: directoryUrl });
  }

  static async exists(url: string): Promise<boolean> {
    return await HomeserverService.exists(url);
  }
}
