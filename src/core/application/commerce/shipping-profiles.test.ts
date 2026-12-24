import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commerceShippingProfileRecordSchema } from '@/libs/commerce/marketplace-records';
import { shippingProfileSha256, shippingProfileUri } from '@/libs/commerce/shipping-profile';
import { CommerceHomeserverService } from '@/services/homeserver/commerce/commerce';
import { HomeserverService } from '@/services/homeserver/homeserver';
import {
  HOMESERVER_PUBLISH_CONFLICT_MESSAGE,
  installHomeserverWriteRetryDependenciesForTests,
} from '@/services/homeserver/write-retry';
import { MarketplaceGatewayService } from '@/services/marketplace/marketplace';
import { type FakeHomeserver, homeserverHttpError, installFakeHomeserver } from '@/test-utils/fake-homeserver';
import { CommerceShippingProfilesApplication } from './shipping-profiles';

const OWNER = 'o'.repeat(52);
const NOW = '2026-11-05T10:00:00.000Z';

function profile(profileId: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    recordType: 'shipping_profile',
    ownerPubky: OWNER,
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    profileId,
    name: 'Printful worldwide',
    currency: 'USD',
    exponent: 2,
    origins: ['US', 'DE'],
    excludedCountries: ['RU'],
    zones: [
      {
        zoneId: 'us',
        name: 'United States',
        countries: ['US'],
        rates: [
          {
            pricing: 'per_item',
            rateId: 'std',
            label: 'Standard',
            firstMinor: 479,
            additionalMinor: 240,
            estimatedMinDays: 4,
            estimatedMaxDays: 8,
          },
        ],
      },
    ],
    ...overrides,
  };
}

let homeserver: FakeHomeserver;
/** Bytes served for a URL in place of the stored JSON, to show the digest is of the bytes read. */
let rawBytes: Map<string, Uint8Array>;

beforeEach(() => {
  homeserver = installFakeHomeserver();
  rawBytes = new Map();
  vi.spyOn(HomeserverService, 'getBlob').mockImplementation(async ({ url }) => {
    const raw = rawBytes.get(url);
    if (raw) return raw as Uint8Array<ArrayBuffer>;
    if (!homeserver.files.has(url)) throw homeserverHttpError(404, url);
    return new TextEncoder().encode(JSON.stringify(homeserver.files.get(url))) as Uint8Array<ArrayBuffer>;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  installHomeserverWriteRetryDependenciesForTests(null);
});

describe('CommerceShippingProfilesApplication', () => {
  it('reads a profile with the digest of the exact bytes the homeserver served', async () => {
    const url = shippingProfileUri(OWNER, 'printful');
    const spaced = new TextEncoder().encode(JSON.stringify(profile('printful'), null, 4));
    rawBytes.set(url, spaced);

    const snapshot = await CommerceShippingProfilesApplication.fetch(OWNER, 'printful');

    expect(snapshot?.record.name).toBe('Printful worldwide');
    expect(snapshot?.sha256).toBe(shippingProfileSha256(spaced));
    expect(snapshot?.sha256).not.toBe(
      shippingProfileSha256(new TextEncoder().encode(JSON.stringify(profile('printful')))),
    );
  });

  it('answers null for a profile the seller does not have', async () => {
    await expect(CommerceShippingProfilesApplication.fetch(OWNER, 'missing')).resolves.toBeNull();
  });

  it('does not price from a record that describes another path', async () => {
    homeserver.files.set(shippingProfileUri(OWNER, 'printful'), profile('other'));
    await expect(CommerceShippingProfilesApplication.fetch(OWNER, 'printful')).rejects.toThrow(
      /does not match its path/,
    );

    homeserver.files.set(shippingProfileUri(OWNER, 'mine'), profile('mine', { ownerPubky: 'p'.repeat(52) }));
    await expect(CommerceShippingProfilesApplication.fetch(OWNER, 'mine')).rejects.toThrow(/does not match its path/);
  });

  it('refuses a profile whose zones overlap', async () => {
    const zone = (zoneId: string) => ({
      zoneId,
      name: zoneId,
      countries: ['US'],
      rates: [{ pricing: 'free', rateId: 'f', label: 'Free', estimatedMinDays: 1, estimatedMaxDays: 2 }],
    });
    homeserver.files.set(shippingProfileUri(OWNER, 'bad'), profile('bad', { zones: [zone('a'), zone('b')] }));
    await expect(CommerceShippingProfilesApplication.fetch(OWNER, 'bad')).rejects.toThrow();
  });

  it('publishes a profile and returns it as stored, with its digest', async () => {
    const stored = await CommerceShippingProfilesApplication.put(
      commerceShippingProfileRecordSchema.parse(profile('printful')),
      null,
      vi.fn(),
    );
    expect(homeserver.log).toContain(`PUT ${shippingProfileUri(OWNER, 'printful')}`);
    expect(stored.record.profileId).toBe('printful');
    expect(stored.sha256).toBe(
      shippingProfileSha256(
        new TextEncoder().encode(JSON.stringify(homeserver.files.get(shippingProfileUri(OWNER, 'printful')))),
      ),
    );
  });

  it('lists readable profiles and names the ones it cannot read', async () => {
    homeserver.files.set(shippingProfileUri(OWNER, 'good'), profile('good'));
    homeserver.files.set(shippingProfileUri(OWNER, 'broken'), { recordType: 'shipping_profile' });
    vi.spyOn(HomeserverService, 'list').mockResolvedValue([
      shippingProfileUri(OWNER, 'good'),
      shippingProfileUri(OWNER, 'broken'),
    ]);

    const listing = await CommerceShippingProfilesApplication.list(OWNER);

    expect(listing.profiles.map(({ record }) => record.profileId)).toEqual(['good']);
    expect(listing.unreadable).toEqual(['broken']);
  });

  it('deletes a profile', async () => {
    homeserver.files.set(shippingProfileUri(OWNER, 'printful'), profile('printful'));
    await CommerceShippingProfilesApplication.delete(OWNER, 'printful', vi.fn());
    expect(homeserver.files.has(shippingProfileUri(OWNER, 'printful'))).toBe(false);
  });

  it('flags a directory with more entries than one bounded listing returns', async () => {
    const urls = Array.from({ length: 51 }, (_, index) => shippingProfileUri(OWNER, `p${index}`));
    for (const url of urls) homeserver.files.set(url, profile(url.slice(url.lastIndexOf('/') + 1)));
    vi.spyOn(HomeserverService, 'list').mockResolvedValue(urls);

    const listing = await CommerceShippingProfilesApplication.list(OWNER);

    expect(listing.truncated).toBe(true);
  });

  describe('saving a shipping threshold', () => {
    const url = shippingProfileUri(OWNER, 'printful');
    const plain = commerceShippingProfileRecordSchema.parse(profile('printful'));
    const threshold = commerceShippingProfileRecordSchema.parse({
      ...plain,
      zones: plain.zones.map((zone) => ({
        ...zone,
        rates: zone.rates.map((rate) => ({ ...rate, pricing: 'per_item_free_over', freeOverMinor: 5000 })),
      })),
    });
    const edit = { ...threshold, revision: 2, name: 'Renamed' };
    const digest = (record: typeof threshold) =>
      shippingProfileSha256(new TextEncoder().encode(JSON.stringify(record)));

    it.each([
      ['removed', null],
      ['changed', { ...plain, revision: 2 }],
      ['replaced at the same revision', plain],
    ] as const)('does not restore a threshold from an editor after the profile was %s', async (_event, latest) => {
      vi.spyOn(MarketplaceGatewayService, 'getShippingThresholdsCapability').mockResolvedValue(false);
      if (latest) homeserver.files.set(url, latest);

      await expect(CommerceShippingProfilesApplication.put(edit, digest(threshold), vi.fn())).rejects.toThrow(
        /changed/,
      );
      expect(homeserver.log).not.toContain(`PUT ${url}`);
    });

    it('allows an existing rate to be edited while support is off, but refuses a new one', async () => {
      vi.spyOn(MarketplaceGatewayService, 'getShippingThresholdsCapability').mockResolvedValue(false);
      homeserver.files.set(url, plain);
      await expect(CommerceShippingProfilesApplication.put(edit, digest(plain), vi.fn())).rejects.toThrow(
        /thresholds/i,
      );
      expect(homeserver.log).not.toContain(`PUT ${url}`);

      homeserver.files.set(url, threshold);
      await expect(CommerceShippingProfilesApplication.put(edit, digest(threshold), vi.fn())).resolves.toMatchObject({
        record: edit,
      });
    });

    it.each([503, 409])('rechecks the edited profile before retrying a %s response', async (status) => {
      installHomeserverWriteRetryDependenciesForTests({ sleep: async () => {} });
      homeserver.files.set(url, threshold);
      const put = vi.spyOn(CommerceHomeserverService, 'putJson').mockImplementationOnce(async () => {
        homeserver.files.set(url, { ...plain, revision: 2 });
        throw homeserverHttpError(status, status === 409 ? HOMESERVER_PUBLISH_CONFLICT_MESSAGE : url);
      });

      await expect(CommerceShippingProfilesApplication.put(edit, digest(threshold), vi.fn())).rejects.toThrow(
        /changed/,
      );
      expect(put).toHaveBeenCalledTimes(1);
      expect(put).toHaveBeenCalledWith(url, edit, { singleAttempt: true });
    });

    it('confirms a create that landed before a retryable response without writing twice', async () => {
      installHomeserverWriteRetryDependenciesForTests({ sleep: async () => {} });
      const put = vi.spyOn(CommerceHomeserverService, 'putJson').mockImplementationOnce(async () => {
        homeserver.files.set(url, plain);
        throw homeserverHttpError(503, url);
      });

      await expect(CommerceShippingProfilesApplication.put(plain, null, vi.fn())).resolves.toMatchObject({
        record: plain,
      });
      expect(put).toHaveBeenCalledTimes(1);
    });

    it('refuses a new threshold if support disappears between attempts', async () => {
      installHomeserverWriteRetryDependenciesForTests({ sleep: async () => {} });
      vi.spyOn(MarketplaceGatewayService, 'getShippingThresholdsCapability')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      const put = vi.spyOn(CommerceHomeserverService, 'putJson').mockRejectedValueOnce(homeserverHttpError(503));

      await expect(CommerceShippingProfilesApplication.put(threshold, null, vi.fn())).rejects.toThrow(/thresholds/i);
      expect(put).toHaveBeenCalledTimes(1);
    });
  });

  describe('confirming a save by reading it back', () => {
    const previous = profile('printful', { revision: 1, name: 'Old name' });
    const digest = shippingProfileSha256(new TextEncoder().encode(JSON.stringify(previous)));
    const record = () =>
      commerceShippingProfileRecordSchema.parse(profile('printful', { revision: 2, name: 'New name' }));
    const urlOf = shippingProfileUri(OWNER, 'printful');

    it('waits out a read that still returns the previous revision', async () => {
      vi.useFakeTimers();
      try {
        const reads = [
          previous, // initial version check
          previous, // read after PUT is still stale
          profile('printful', { revision: 2, name: 'New name' }),
        ];
        vi.mocked(HomeserverService.getBlob).mockImplementation(
          async () => new TextEncoder().encode(JSON.stringify(reads.shift() ?? reads[0])) as Uint8Array<ArrayBuffer>,
        );
        const saved = CommerceShippingProfilesApplication.put(record(), digest, vi.fn());
        await vi.runAllTimersAsync();
        await expect(saved).resolves.toMatchObject({ record: { revision: 2, name: 'New name' } });
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not report success when the stored profile is another writer’s', async () => {
      vi.useFakeTimers();
      try {
        homeserver.files.set(urlOf, previous);
        homeserver.corruptNextPut(urlOf, () => profile('printful', { revision: 9, name: 'Someone else' }));
        const saved = CommerceShippingProfilesApplication.put(record(), digest, vi.fn());
        const outcome = expect(saved).rejects.toThrow(/could not be confirmed/);
        await vi.runAllTimersAsync();
        await outcome;
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('refuses a profile too large to be read back before anything is written', async () => {
    const huge = profile('huge', { name: 'x'.repeat(1024 * 1024 + 1) });

    await expect(
      CommerceShippingProfilesApplication.put(
        huge as Parameters<typeof CommerceShippingProfilesApplication.put>[0],
        null,
        vi.fn(),
      ),
    ).rejects.toThrow(/too large/);
    expect(homeserver.log.filter((entry) => entry.startsWith('PUT'))).toEqual([]);
  });

  describe('counting the listings that use a profile', () => {
    const listingUrl = (id: string) => `pubky://${OWNER}/pub/pubky.app/marketplace/v1/listings/${id}`;
    const seed = (id: string, record: Record<string, unknown>) => homeserver.files.set(listingUrl(id), record);

    it('counts live listings on the homeserver that name the profile, whatever an indexer returns', async () => {
      seed('a', { shippingProfileId: 'printful', state: 'active' });
      seed('b', { shippingProfileId: 'printful', state: 'removed' });
      seed('c', { shippingProfileId: 'other', state: 'active' });
      seed('d', { state: 'active' });
      seed('e', { shippingProfileId: 'printful', state: 'draft' });
      vi.spyOn(HomeserverService, 'listAll').mockResolvedValue(['a', 'b', 'c', 'd', 'e'].map(listingUrl));

      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).resolves.toBe(2);
      expect(HomeserverService.listAll).toHaveBeenCalledWith({
        baseDirectory: `pubky://${OWNER}/pub/pubky.app/marketplace/v1/listings/`,
      });
    });

    it('skips a listing deleted while counting and refuses to answer when another cannot be read', async () => {
      seed('a', { shippingProfileId: 'printful', state: 'active' });
      vi.spyOn(HomeserverService, 'listAll').mockResolvedValue(['a', 'gone'].map(listingUrl));
      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).resolves.toBe(1);

      vi.mocked(HomeserverService.getBlob).mockImplementation(async ({ url }) => {
        if (url === listingUrl('a')) throw homeserverHttpError(500, url);
        return new TextEncoder().encode('{}') as Uint8Array<ArrayBuffer>;
      });
      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).rejects.toBeDefined();
    });

    it('refuses to answer on a listing that is not a JSON object', async () => {
      vi.spyOn(HomeserverService, 'listAll').mockResolvedValue([listingUrl('a')]);
      vi.mocked(HomeserverService.getBlob).mockResolvedValue(new TextEncoder().encode('[]') as Uint8Array<ArrayBuffer>);
      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).rejects.toThrow(
        /not an object/,
      );
      vi.mocked(HomeserverService.getBlob).mockResolvedValue(
        new TextEncoder().encode('null') as Uint8Array<ArrayBuffer>,
      );
      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).rejects.toThrow(
        /not an object/,
      );
    });

    it('rejects when listAll hits a stagnant cursor so an in-use profile cannot be deleted on partial results', async () => {
      const fullPage = Array.from({ length: 500 }, (_, i) => listingUrl(`item_${i}`));
      vi.spyOn(HomeserverService, 'list').mockResolvedValue(fullPage);

      await expect(CommerceShippingProfilesApplication.countListingsUsing(OWNER, 'printful')).rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
    });
  });
});
