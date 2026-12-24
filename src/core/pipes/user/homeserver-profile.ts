import { z } from 'zod';
import {
  USER_BIO_MAX_LENGTH,
  USER_LINK_LABEL_MAX_LENGTH,
  USER_LINK_URL_MAX_LENGTH,
  USER_MAX_LINKS,
  USER_NAME_MAX_LENGTH,
  USER_NAME_MIN_LENGTH,
  USER_STATUS_MAX_LENGTH,
} from '@/config/user';
import { codePointLength, trimmedText, truncateCodePoints } from '@/libs/commerce/code-point-text';
import { getProfileImageFileOwner, isProfileImageBlobUri } from '@/libs/commerce/media-url';
import { isSupportedRasterImageMimeType } from '@/libs/media/image-bytes';
import { getSafeExternalUrl } from '@/libs/utils/safeExternalUrl';
import type { Pubky } from '@/models/models.types';
import type { NexusUserDetails, NexusUserLink } from '@/services/nexus/nexus.types';

const text = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === 'string' ? value.trim() : ''));

const linksSchema = z
  .unknown()
  .optional()
  .transform((value): NexusUserLink[] => {
    if (!Array.isArray(value)) return [];
    return value
      .flatMap((entry) => {
        const parsed = z.object({ title: text, url: text }).safeParse(entry);
        if (!parsed.success) return [];
        const { title, url } = parsed.data;
        const safeUrl = codePointLength(url) <= USER_LINK_URL_MAX_LENGTH ? getSafeExternalUrl(url) : null;
        return title && codePointLength(title) <= USER_LINK_LABEL_MAX_LENGTH && safeUrl
          ? [{ title, url: safeUrl }]
          : [];
      })
      .slice(0, USER_MAX_LINKS);
  });

const profileSchema = z.object({
  name: trimmedText({ min: USER_NAME_MIN_LENGTH, max: USER_NAME_MAX_LENGTH }),
  bio: text,
  image: z.unknown().optional(),
  links: linksSchema,
  status: text,
});

/**
 * A Pubky App or Social v1 `profile.json` read from its owner's homeserver, in the shape the Nexus
 * index serves, or null when it is not a usable profile (no valid name). Limits count Unicode code
 * points to match `pubky-social-specs` and `pubky-app-specs`. Optional fields that break the limits
 * are dropped or truncated on code-point boundaries instead of failing the profile. `image`
 * survives only as a file record of the same user, and `indexed_at` is when the Shop read the
 * record.
 */
export function userDetailsFromHomeserverProfile(
  json: unknown,
  userId: Pubky,
  readAt: number,
): NexusUserDetails | null {
  const parsed = profileSchema.safeParse(json);
  if (!parsed.success) return null;
  const { name, bio, image, links, status } = parsed.data;
  return {
    id: userId,
    name,
    bio: truncateCodePoints(bio, USER_BIO_MAX_LENGTH),
    links,
    status: status && codePointLength(status) <= USER_STATUS_MAX_LENGTH ? status : null,
    image: typeof image === 'string' && getProfileImageFileOwner(image) === userId ? image : null,
    indexed_at: readAt,
  };
}

/**
 * Whether a profile read from its owner's homeserver is older than `ttlMs`. A store has no index
 * or TTL coordinator to keep cached profiles fresh, so it re-reads them past this age.
 */
export function isHomeserverProfileStale(details: NexusUserDetails, ttlMs: number, now: number): boolean {
  return now - details.indexed_at > ttlMs;
}

const fileRecordSchema = z.object({ src: z.string(), content_type: z.string() });

/** The blob a profile image file record of `owner` points at, or null unless it is a raster image blob of `owner`. */
export function profileImageBlobFromFileRecord(json: unknown, owner: string): string | null {
  const parsed = fileRecordSchema.safeParse(json);
  if (!parsed.success) return null;
  const { src, content_type: contentType } = parsed.data;
  return isSupportedRasterImageMimeType(contentType) && isProfileImageBlobUri(src, owner) ? src : null;
}
