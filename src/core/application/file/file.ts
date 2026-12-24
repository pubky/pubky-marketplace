import { getProfileImageBlobOwner, getProfileImageFileOwner } from '@/libs/commerce/media-url';
import { Logger } from '@/libs/logger/logger';
import { CompositeIdDomain, type Pubky } from '@/models/models.types';
import { buildCompositeIdFromPubkyUri } from '@/models/models.utils';
import { profileImageBlobFromFileRecord } from '@/pipes/user/homeserver-profile';
import { MarketplaceMediaService } from '@/services/commerce/marketplace-media';
import { HomeserverService } from '@/services/homeserver/homeserver';
import { LocalFileService } from '@/services/local/file/file';
import { filesApi } from '@/services/nexus/file/file.api';
import type { NexusFileDetails, NexusFileUrls } from '@/services/nexus/nexus.types';

/** A Pubky App file record is a few hundred bytes; anything far larger is not one. */
const FILE_RECORD_MAX_BYTES = 8 * 1024;

export class FileApplication {
  private constructor() {}

  static getAvatarUrl(pubky: Pubky, version?: string | number): string {
    return filesApi.getAvatarUrl(pubky, version);
  }

  /**
   * A store's avatar source: the image blob a profile's `image` URI points at, read from the
   * owner's homeserver instead of the Nexus CDN. Social v1 image files are already direct blobs;
   * legacy Pubky App file records are dereferenced to their blob URI. Null when the record is
   * missing or is not an image blob of the same user.
   */
  static async fetchProfileImageBlobUri(fileUri: string): Promise<string | null> {
    const owner = getProfileImageFileOwner(fileUri);
    if (!owner) return null;
    if (getProfileImageBlobOwner(fileUri) === owner) return fileUri;
    const stored = await HomeserverService.getJsonIfFound<unknown>({
      url: fileUri,
      maxBytes: FILE_RECORD_MAX_BYTES,
      publicRead: true,
    });
    return stored.found ? profileImageBlobFromFileRecord(stored.json, owner) : null;
  }

  /** The bytes of a profile image blob, from its owner's homeserver. */
  static async fetchProfileImage(blobUri: string): Promise<Blob> {
    return await MarketplaceMediaService.fetchProfileImage(blobUri);
  }

  /**
   * Transforms and persists file metadata to the local database.
   * Builds composite IDs from URIs, parses URL fields, and saves them locally.
   *
   * @param fileAttachments - Array of file metadata objects already available (no HTTP fetch needed)
   */
  static async persistFiles(fileAttachments: NexusFileDetails[]) {
    if (fileAttachments.length === 0) {
      return;
    }

    const filesWithCompositeIds = fileAttachments.flatMap((file) => {
      const compositeId = buildCompositeIdFromPubkyUri({
        uri: file.uri,
        domain: CompositeIdDomain.FILES,
      });
      // A malformed remote record must not prevent valid peers from being stored.
      if (!compositeId) {
        Logger.warn('Ignoring file metadata with an invalid URI');
        return [];
      }
      let urls: NexusFileUrls;
      try {
        urls = typeof file.urls === 'string' ? (JSON.parse(file.urls) as NexusFileUrls) : file.urls;
      } catch {
        Logger.warn('Ignoring file metadata with malformed URL JSON', { fileId: compositeId });
        return [];
      }
      return [{ ...file, urls, id: compositeId }];
    });

    if (filesWithCompositeIds.length) await LocalFileService.createMany({ files: filesWithCompositeIds });
  }
}
