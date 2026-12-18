import { shopStorageKey } from '@/libs/storage-namespace/storage-namespace';

// A cleanup boundary only: this public identity cannot restore any session.
export const HOST_IDENTITY_STORAGE_KEY = shopStorageKey('host-last-identity-v1');
export function readHostIdentity(): string | null {
  return globalThis.localStorage?.getItem(HOST_IDENTITY_STORAGE_KEY) || null;
}
export function writeHostIdentity(pubky: string | null): void {
  if (pubky) globalThis.localStorage?.setItem(HOST_IDENTITY_STORAGE_KEY, pubky);
  else globalThis.localStorage?.removeItem(HOST_IDENTITY_STORAGE_KEY);
}
