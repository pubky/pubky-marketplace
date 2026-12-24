import { buildUser } from 'pubky-social-specs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeserverService } from '@/services/homeserver/homeserver';
import { UserHomeserverService } from './user';

const userId = 'o1gg96ewuojmopcjbz8895478wdtxtzzuxnfjjz8o8e77csa1ngo';
const v1Url = `pubky://${userId}/pub/social/v1/profile.json`;
const legacyUrl = `pubky://${userId}/pub/pubky.app/profile.json`;

describe('UserHomeserverService.fetchDetails', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prefers the Social v1 profile (including v1 raster avatar URI) over legacy when both exist', async () => {
    const v1Image = `pubky://${userId}/pub/social/v1/files/avatar_01.png`;
    const read = vi.spyOn(HomeserverService, 'getJsonIfFound').mockImplementation(async ({ url }) => {
      if (url === v1Url) return { found: true, json: { name: 'Bob V1', bio: 'Current v1 bio.', image: v1Image } };
      if (url === legacyUrl) return { found: true, json: { name: 'Bob Legacy', bio: 'Stale legacy bio.' } };
      return { found: false };
    });

    await expect(UserHomeserverService.fetchDetails(userId)).resolves.toMatchObject({
      id: userId,
      name: 'Bob V1',
      bio: 'Current v1 bio.',
      image: v1Image,
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({
      url: v1Url,
      maxBytes: 16 * 1024,
      publicRead: true,
    });
  });

  it('falls back to legacy profile.json when Social v1 returns 404', async () => {
    const read = vi.spyOn(HomeserverService, 'getJsonIfFound').mockImplementation(async ({ url }) => {
      if (url === v1Url) return { found: false };
      if (url === legacyUrl) return { found: true, json: { name: 'Bob Example', bio: 'Buys prints.' } };
      return { found: false };
    });

    await expect(UserHomeserverService.fetchDetails(userId)).resolves.toMatchObject({
      id: userId,
      name: 'Bob Example',
      bio: 'Buys prints.',
    });
    expect(read.mock.calls).toEqual([
      [{ url: v1Url, maxBytes: 16 * 1024, publicRead: true }],
      [{ url: legacyUrl, maxBytes: 16 * 1024, publicRead: true }],
    ]);
  });

  it('does not silently fall back to an obsolete legacy profile when Social v1 is oversized', async () => {
    const read = vi.spyOn(HomeserverService, 'getJsonIfFound').mockImplementation(async ({ url }) => {
      if (url === v1Url) return { found: false, tooLarge: true };
      if (url === legacyUrl) return { found: true, json: { name: 'Stale Legacy' } };
      return { found: false };
    });

    await expect(UserHomeserverService.fetchDetails(userId)).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('answers null for a user without a profile or with an unusable one', async () => {
    vi.spyOn(HomeserverService, 'getJsonIfFound').mockResolvedValue({ found: false });
    await expect(UserHomeserverService.fetchDetails(userId)).resolves.toBeNull();

    vi.spyOn(HomeserverService, 'getJsonIfFound').mockResolvedValue({ found: true, json: { bio: 'no name' } });
    await expect(UserHomeserverService.fetchDetails(userId)).resolves.toBeNull();
  });

  it('round-trips a Social v1 profile built at Unicode code-point limits', async () => {
    const name = `${'a'.repeat(49)}🌱`;
    const bio = `${'a'.repeat(159)}🌱`;
    const status = `${'s'.repeat(49)}🌱`;
    const linkTitle = `${'t'.repeat(99)}🌱`;
    const built = buildUser(userId, {
      name,
      bio,
      status,
      links: [{ title: linkTitle, url: 'https://example.com' }],
    });
    const json = JSON.parse(new TextDecoder().decode(built.body)) as unknown;
    vi.spyOn(HomeserverService, 'getJsonIfFound').mockImplementation(async ({ url }) =>
      url === v1Url ? { found: true, json } : { found: false },
    );

    const details = await UserHomeserverService.fetchDetails(userId);
    expect(details).toMatchObject({
      id: userId,
      name,
      bio,
      status,
      links: [{ title: linkTitle, url: 'https://example.com' }],
    });
    expect(details?.bio.isWellFormed()).toBe(true);
  });

  it('lets a network failure through', async () => {
    vi.spyOn(HomeserverService, 'getJsonIfFound').mockRejectedValue(new Error('unreachable'));

    await expect(UserHomeserverService.fetchDetails(userId)).rejects.toThrow('unreachable');
  });
});
