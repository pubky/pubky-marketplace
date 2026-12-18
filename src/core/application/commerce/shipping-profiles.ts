import { isEqual } from 'lodash-es';
import { withExclusiveLock } from '@/libs/chat/web-locks';
import {
  hasNewThresholdShippingRates,
  SHIPPING_THRESHOLDS_UNSUPPORTED_MESSAGE,
  SHIPPING_THRESHOLDS_UNSUPPORTED_REFUSAL,
} from '@/libs/commerce/listing-shipping';
import type { CommerceShippingProfileRecord } from '@/libs/commerce/marketplace-records';
import {
  parseShippingProfileBytes,
  SHIPPING_PROFILE_MAX_BYTES,
  SHIPPING_PROFILE_MAX_COUNT,
  shippingProfileDirectoryUri,
  shippingProfileIdFromUri,
  type ShippingProfileSnapshot,
  shippingProfileUri,
} from '@/libs/commerce/shipping-profile';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { ClientErrorCode, ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { hasHttpStatus } from '@/libs/error/error.utils';
import { HttpMethod } from '@/libs/http/http.types';
import { Logger } from '@/libs/logger/logger';
import { CommerceHomeserverService } from '@/services/homeserver/commerce/commerce';
import { retryHomeserverWrite } from '@/services/homeserver/write-retry';
import { MarketplaceGatewayService } from '@/services/marketplace/marketplace';

export type ShippingProfileListing = {
  profiles: ShippingProfileSnapshot[];
  /** Profile files that are listed but cannot be read as a profile, so the editor can say so instead of hiding them. */
  unreadable: string[];
  /** True when the directory holds more entries than one bounded listing returns, so the counts below are a floor. */
  truncated: boolean;
};

const READ_BACK_ATTEMPTS = 3;
const READ_BACK_DELAY_MS = 300;
const LISTING_READ_CONCURRENCY = 8;
const LISTING_MAX_BYTES = 1024 * 1024;
const LISTINGS_PATH = '/pub/pubky.app/marketplace/v1/listings/';

/**
 * A seller's shipping profiles at `shipping_profiles/{profileId}` on their
 * homeserver. They are read straight from the homeserver, never from a local
 * copy: the transaction service pins an order to the SHA-256 of the exact
 * bytes it reads there, so the digest the buyer is shown has to come from the
 * same bytes.
 */
export class CommerceShippingProfilesApplication {
  private constructor() {}

  /** One profile with the digest of its bytes, or null when the seller has none by that id. */
  static async fetch(ownerPubky: string, profileId: string): Promise<ShippingProfileSnapshot | null> {
    const url = shippingProfileUri(ownerPubky, profileId);
    let bytes: Uint8Array;
    try {
      bytes = await CommerceHomeserverService.getBytes(url, SHIPPING_PROFILE_MAX_BYTES);
    } catch (error) {
      if (hasHttpStatus(error, 404)) return null;
      throw error;
    }
    return parseShippingProfileBytes(bytes, ownerPubky, profileId);
  }

  static async list(ownerPubky: string): Promise<ShippingProfileListing> {
    const urls = await CommerceHomeserverService.list(
      shippingProfileDirectoryUri(ownerPubky),
      SHIPPING_PROFILE_MAX_COUNT + 1,
    );
    const profiles: ShippingProfileSnapshot[] = [];
    const unreadable: string[] = [];
    for (const url of urls) {
      const profileId = shippingProfileIdFromUri(url);
      if (profileId === null) continue;
      try {
        const snapshot = await this.fetch(ownerPubky, profileId);
        if (snapshot) profiles.push(snapshot);
      } catch (error) {
        Logger.warn('A shipping profile could not be read', { error });
        unreadable.push(profileId);
      }
    }
    return { profiles, unreadable, truncated: urls.length > SHIPPING_PROFILE_MAX_COUNT };
  }

  /**
   * How many of the seller's live listings name `profileId`, read from the listing records on their
   * homeserver (the canonical copy, so a listing published from another device or not yet indexed counts).
   * Any listing that cannot be read rejects: a delete must never proceed on a partial answer.
   */
  static async countListingsUsing(ownerPubky: string, profileId: string): Promise<number> {
    const directory = `pubky://${commercePubkySchema.parse(ownerPubky)}${LISTINGS_PATH}`;
    const urls = await CommerceHomeserverService.listAll(directory);
    let inUse = 0;
    for (let start = 0; start < urls.length; start += LISTING_READ_CONCURRENCY) {
      const results = await Promise.all(
        urls.slice(start, start + LISTING_READ_CONCURRENCY).map(async (url) => {
          const bytes = await CommerceHomeserverService.getBytes(url, LISTING_MAX_BYTES).catch((error: unknown) => {
            if (hasHttpStatus(error, 404)) return null;
            throw error;
          });
          if (bytes === null) return false;
          const record: unknown = JSON.parse(new TextDecoder().decode(bytes));
          if (typeof record !== 'object' || record === null || Array.isArray(record))
            throw new TypeError('A listing record is not an object.');
          const { shippingProfileId, state } = record as { shippingProfileId?: unknown; state?: unknown };
          return shippingProfileId === profileId && state !== 'removed';
        }),
      );
      inUse += results.filter(Boolean).length;
    }
    return inUse;
  }

  /** Publishes the profile and returns it as read back, so the digest is of the stored bytes. */
  static async put(
    record: CommerceShippingProfileRecord,
    expectedSha256: string | null,
    assertCurrent: () => void,
  ): Promise<ShippingProfileSnapshot> {
    // The service and the Shop both refuse to read more than this, so a larger record would be stored and then unreadable.
    if (new TextEncoder().encode(JSON.stringify({ ...record })).byteLength > SHIPPING_PROFILE_MAX_BYTES) {
      throw new TypeError('The shipping profile is too large.');
    }
    const written: unknown = JSON.parse(JSON.stringify({ ...record }));
    const url = shippingProfileUri(record.ownerPubky, record.profileId);
    // Serialize this profile's writes across tabs. Back off outside the lock and
    // recheck the editor's exact base and the deployment on every PUT attempt.
    await retryHomeserverWrite(HttpMethod.PUT, () =>
      withExclusiveLock(`pubky-shipping-profile|${url}`, async () => {
        assertCurrent();
        // A missing file is the normal create path. Avoid reporting it as a failed byte read.
        const current =
          expectedSha256 === null && !(await CommerceHomeserverService.fetchJsonIfFound(url)).found
            ? null
            : await this.fetch(record.ownerPubky, record.profileId);
        if (current && isEqual(JSON.parse(JSON.stringify(current.record)), written)) return;
        if ((current?.sha256 ?? null) !== expectedSha256 || (current?.record.revision ?? 0) + 1 !== record.revision) {
          throw Err.client(ClientErrorCode.CONFLICT, 'The shipping profile changed. Reload and try again.', {
            service: ErrorService.Marketplace,
            operation: 'putShippingProfile',
          });
        }
        if (hasNewThresholdShippingRates(record.zones, current?.record.zones)) {
          const supported = await MarketplaceGatewayService.getShippingThresholdsCapability().catch(() => false);
          if (supported !== true) {
            throw Err.validation(ValidationErrorCode.INVALID_INPUT, SHIPPING_THRESHOLDS_UNSUPPORTED_MESSAGE, {
              service: ErrorService.Marketplace,
              operation: 'putShippingProfile',
              context: { refusal: SHIPPING_THRESHOLDS_UNSUPPORTED_REFUSAL },
            });
          }
        }
        assertCurrent();
        await CommerceHomeserverService.putJson(url, { ...record }, { singleAttempt: true });
      }),
    );
    // A read that returns an older revision or another writer's content is not a confirmation of this save.
    for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, READ_BACK_DELAY_MS));
      const stored = await this.fetch(record.ownerPubky, record.profileId);
      if (stored && isEqual(JSON.parse(JSON.stringify(stored.record)), written)) return stored;
    }
    throw new Error('The shipping profile could not be confirmed after it was saved.');
  }

  static async delete(ownerPubky: string, profileId: string, assertCurrent: () => void): Promise<void> {
    const url = shippingProfileUri(ownerPubky, profileId);
    await withExclusiveLock(`pubky-shipping-profile|${url}`, async () => {
      assertCurrent();
      await CommerceHomeserverService.delete(url);
    });
  }
}
