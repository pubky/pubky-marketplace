import { FileApplication } from '@/application/file/file';
import type { Pubky } from '@/models/models.types';

export class FileController {
  private constructor() {}

  static getAvatarUrl(pubky: Pubky, version?: string | number): string {
    return FileApplication.getAvatarUrl(pubky, version);
  }

  /** A store's avatar source: the image blob a profile's file record points at, from its owner's homeserver. */
  static async fetchProfileImageBlobUri(fileUri: string): Promise<string | null> {
    return await FileApplication.fetchProfileImageBlobUri(fileUri);
  }

  /** The bytes of a profile image blob, from its owner's homeserver. */
  static async fetchProfileImage(blobUri: string): Promise<Blob> {
    return await FileApplication.fetchProfileImage(blobUri);
  }
}
