import type { Pubky } from '@/models/models.types';
import { userDetailsFromHomeserverProfile } from '@/pipes/user/homeserver-profile';
import { SocialProfileService } from '@/services/homeserver/social-profile';
import type { NexusUserDetails } from '@/services/nexus/nexus.types';

/** Well above a profile at every Pubky App / Social v1 limit, so only a hostile record is refused. */
const PROFILE_RECORD_MAX_BYTES = 16 * 1024;

export class UserHomeserverService {
  private constructor() {}

  /**
   * `userId`'s public profile (Social v1 first, legacy `profile.json` fallback on 404) from their
   * own homeserver, in the shape a Nexus read returns. Null when the user has no usable profile.
   * Network failures throw.
   */
  static async fetchDetails(userId: Pubky): Promise<NexusUserDetails | null> {
    const stored = await SocialProfileService.read(userId, { maxBytes: PROFILE_RECORD_MAX_BYTES });
    if (stored.epoch === 'missing') return null;
    return userDetailsFromHomeserverProfile(stored.json, userId, Date.now());
  }
}
