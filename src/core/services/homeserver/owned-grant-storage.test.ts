import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { installWebLocks, removeWebLocks } from '@/test-utils/web-locks';
import {
  forgetOwnedGrant,
  pendingOwnedGrants,
  rememberOwnedGrant,
  removeOwnedDelegatedKey,
  withAbandonedOwnedGrant,
} from './owned-grant-storage';

async function deleteAuthDb(): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase('pubky-auth');
    request.onsuccess = request.onerror = () => resolve();
  });
}

async function openAuthDb(version?: number, onUpgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  return await new Promise<IDBDatabase>((resolve, reject) => {
    const request = version === undefined ? indexedDB.open('pubky-auth') : indexedDB.open('pubky-auth', version);
    if (onUpgrade) request.onupgradeneeded = () => onUpgrade(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readStoreKeys(db: IDBDatabase, storeName: string): Promise<string[]> {
  return await new Promise<string[]>((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).getAllKeys();
    request.onsuccess = () => resolve((request.result as string[]).sort());
    request.onerror = () => reject(request.error);
  });
}

beforeEach(async () => {
  localStorage.clear();
  installWebLocks();
  await deleteAuthDb();
});
afterEach(async () => {
  removeWebLocks();
  await deleteAuthDb();
});

it('does not delete a key whose approval committed after the cleanup scan', async () => {
  rememberOwnedGrant('key', 'approved-key');
  const [scanned] = pendingOwnedGrants();
  // Another tab commits its SDK record, then removes the pending key marker.
  forgetOwnedGrant('key', 'approved-key');
  const remove = vi.fn();
  await withAbandonedOwnedGrant(scanned, remove);
  expect(remove).not.toHaveBeenCalled();
});

it('does not delete a key whose ownership marker was renewed after the scan', async () => {
  rememberOwnedGrant('key', 'active-key');
  const [scanned] = pendingOwnedGrants();
  rememberOwnedGrant('key', 'active-key', Date.now() + 60_000);
  const remove = vi.fn();
  await withAbandonedOwnedGrant(scanned, remove);
  expect(remove).not.toHaveBeenCalled();
  forgetOwnedGrant('key', 'active-key');
});

describe('removeOwnedDelegatedKey schema compatibility', () => {
  it('deletes only the owned key in pubky-auth v2 and preserves other keys, sessions, and redirectFlows', async () => {
    const db = await openAuthDb(2, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
      created.createObjectStore('redirectFlows', { keyPath: 'callbackUrl' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['storedSessions', 'delegatedGrantKeys', 'redirectFlows'], 'readwrite');
      tx.objectStore('storedSessions').put({ id: 'app-session' });
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'shop-key' });
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'app-key' });
      tx.objectStore('redirectFlows').put({ callbackUrl: 'https://pubky.app/auth/callback' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    await removeOwnedDelegatedKey('shop-key');

    const after = await openAuthDb();
    try {
      expect(after.version).toBe(2);
      expect(await readStoreKeys(after, 'delegatedGrantKeys')).toEqual(['app-key']);
      expect(await readStoreKeys(after, 'storedSessions')).toEqual(['app-session']);
      expect(await readStoreKeys(after, 'redirectFlows')).toEqual(['https://pubky.app/auth/callback']);
    } finally {
      after.close();
    }
  });

  it('deletes only the owned key in pre-upgrade pubky-auth v1 without upgrading it', async () => {
    const db = await openAuthDb(1, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['storedSessions', 'delegatedGrantKeys'], 'readwrite');
      tx.objectStore('storedSessions').put({ id: 'v1-session' });
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'shop-key' });
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'other-key' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    await removeOwnedDelegatedKey('shop-key');

    const after = await openAuthDb();
    try {
      expect(after.version).toBe(1);
      expect(await readStoreKeys(after, 'delegatedGrantKeys')).toEqual(['other-key']);
      expect(await readStoreKeys(after, 'storedSessions')).toEqual(['v1-session']);
    } finally {
      after.close();
    }
  });

  it('fails closed when pubky-auth does not exist without creating an empty database', async () => {
    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });
    const databases = await indexedDB.databases();
    expect(databases.some((entry) => entry.name === 'pubky-auth')).toBe(false);
  });

  it('fails closed on unknown future schema versions (v3) without mutating keys', async () => {
    const db = await openAuthDb(3, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
      created.createObjectStore('redirectFlows', { keyPath: 'callbackUrl' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('delegatedGrantKeys', 'readwrite');
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'shop-key' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });

    const after = await openAuthDb();
    try {
      expect(await readStoreKeys(after, 'delegatedGrantKeys')).toEqual(['shop-key']);
    } finally {
      after.close();
    }
  });

  it('fails closed when a v2 database is missing redirectFlows or has an unexpected keyPath', async () => {
    const db = await openAuthDb(2, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
    });
    db.close();
    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });

    await deleteAuthDb();
    const wrongKeyPath = await openAuthDb(2, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'id' });
      created.createObjectStore('redirectFlows', { keyPath: 'callbackUrl' });
    });
    wrongKeyPath.close();
    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });
  });
});
