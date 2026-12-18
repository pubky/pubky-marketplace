import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/libs/error/error';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { asOpaque } from '@/test-utils/type-assertions';
import { installWebLocks, removeWebLocks } from '@/test-utils/web-locks';
import {
  forgetOwnedGrant,
  hasOwnedGrantMarker,
  type MalformedOwnedGrantCache,
  pendingOwnedGrants,
  rememberOwnedGrant,
  removeOwnedDelegatedKey,
  scanPendingOwnedGrants,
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

  it('fails closed when a v1 or v2 database contains an unexpected extra object store', async () => {
    const v1Extra = await openAuthDb(1, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
      created.createObjectStore('redirectFlows', { keyPath: 'callbackUrl' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = v1Extra.transaction('delegatedGrantKeys', 'readwrite');
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'shop-key' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    v1Extra.close();

    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });
    const afterV1 = await openAuthDb();
    try {
      expect(await readStoreKeys(afterV1, 'delegatedGrantKeys')).toEqual(['shop-key']);
    } finally {
      afterV1.close();
    }

    await deleteAuthDb();
    const v2Extra = await openAuthDb(2, (created) => {
      created.createObjectStore('storedSessions', { keyPath: 'id' });
      created.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
      created.createObjectStore('redirectFlows', { keyPath: 'callbackUrl' });
      created.createObjectStore('parentGrants', { keyPath: 'id' });
    });
    await new Promise<void>((resolve, reject) => {
      const tx = v2Extra.transaction('delegatedGrantKeys', 'readwrite');
      tx.objectStore('delegatedGrantKeys').put({ keyId: 'shop-key' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    v2Extra.close();

    await expect(removeOwnedDelegatedKey('shop-key')).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });
    const afterV2 = await openAuthDb();
    try {
      expect(await readStoreKeys(afterV2, 'delegatedGrantKeys')).toEqual(['shop-key']);
    } finally {
      afterV2.close();
    }
  });

  it('closes a late IDBDatabase handle when onsuccess fires after onblocked', async () => {
    const close = vi.fn();
    const openedDb = asOpaque<IDBDatabase>({ close });
    const request: {
      result?: IDBDatabase;
      error?: DOMException | null;
      onupgradeneeded: (() => void) | null;
      onblocked: (() => void) | null;
      onerror: (() => void) | null;
      onsuccess: (() => void) | null;
    } = {
      onupgradeneeded: null,
      onblocked: null,
      onerror: null,
      onsuccess: null,
    };
    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => asOpaque<IDBOpenDBRequest>(request));
    try {
      const pending = removeOwnedDelegatedKey('shop-key');
      request.onblocked?.();
      await expect(pending).rejects.toMatchObject({ code: DatabaseErrorCode.INIT_FAILED });

      request.result = openedDb;
      request.onsuccess?.();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      openSpy.mockRestore();
    }
  });
});

describe('scanPendingOwnedGrants malformed-marker isolation', () => {
  it('returns valid obligations while preserving malformed markers, their identities, and retirement blocks', () => {
    const badJsonKey = 'shop-owned-grant-v1:key:bad-json';
    const badShapeKey = 'shop-owned-grant-v1:record:bad-shape';
    const wrongNameKey = 'shop-owned-grant-v1:key:wrong-name';
    const badRetirementKey = 'shop-owned-grant-v1:retirement:user:retiring';
    const nonCanonicalKey = 'shop-owned-grant-v1:key:non-canonical';
    localStorage.setItem(badJsonKey, '{not valid json');
    localStorage.setItem(badShapeKey, JSON.stringify({ version: 2, kind: 'record', id: 'bad-shape', expiresAt: 0 }));
    localStorage.setItem(wrongNameKey, JSON.stringify({ version: 1, kind: 'key', id: 'other-id', expiresAt: 0 }));
    localStorage.setItem(badRetirementKey, '{corrupt retirement');
    localStorage.setItem(nonCanonicalKey, '{"id":"non-canonical","kind":"key","version":1,"expiresAt":0}');
    rememberOwnedGrant('key', 'valid-key');
    rememberOwnedGrant('record', 'valid-record');
    rememberOwnedGrant('retirement', 'valid-retirement');

    const { entries, malformed, retiringIds, blockRecordDeletions } = scanPendingOwnedGrants();
    expect(entries).toEqual(
      expect.arrayContaining([
        { version: 1, kind: 'key', id: 'valid-key', expiresAt: 0 },
        { version: 1, kind: 'record', id: 'valid-record', expiresAt: 0 },
        { version: 1, kind: 'retirement', id: 'valid-retirement', expiresAt: 0 },
      ]),
    );
    expect(entries).toHaveLength(3);
    expect(malformed).toHaveLength(5);
    expect(blockRecordDeletions).toBe(false);
    expect(retiringIds).toEqual(new Set(['valid-retirement', 'user:retiring']));
    expect(malformed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: badRetirementKey,
          kind: 'retirement',
          id: 'user:retiring',
          error: expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }),
        }),
        expect.objectContaining({
          name: badJsonKey,
          kind: 'key',
          id: 'bad-json',
          error: expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }),
        }),
        expect.objectContaining({
          name: nonCanonicalKey,
          kind: 'key',
          id: 'non-canonical',
          error: expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }),
        }),
      ]),
    );
    expect(localStorage.getItem(badJsonKey)).toBe('{not valid json');
    expect(localStorage.getItem(badRetirementKey)).toBe('{corrupt retirement');
    expect(localStorage.getItem(badShapeKey)).toBe(
      JSON.stringify({ version: 2, kind: 'record', id: 'bad-shape', expiresAt: 0 }),
    );
    expect(localStorage.getItem(wrongNameKey)).toBe(
      JSON.stringify({ version: 1, kind: 'key', id: 'other-id', expiresAt: 0 }),
    );
    expect(() => pendingOwnedGrants()).toThrow(expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }));
  });

  it('sets blockRecordDeletions when a malformed marker cannot be classified by prefix', () => {
    const unknownKey = 'shop-owned-grant-v1:unknown-prefix';
    localStorage.setItem(unknownKey, '{corrupt');
    rememberOwnedGrant('record', 'user:rec');

    const { entries, malformed, blockRecordDeletions } = scanPendingOwnedGrants();
    expect(entries).toEqual([{ version: 1, kind: 'record', id: 'user:rec', expiresAt: 0 }]);
    expect(blockRecordDeletions).toBe(true);
    expect(malformed).toEqual([
      expect.objectContaining({
        name: unknownKey,
        kind: null,
        id: null,
        error: expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }),
      }),
    ]);
    expect(localStorage.getItem(unknownKey)).toBe('{corrupt');
  });

  it('ignores a marker removed concurrently between key enumeration and getItem', () => {
    rememberOwnedGrant('key', 'raced-key');
    rememberOwnedGrant('key', 'surviving-key');
    const racedName = 'shop-owned-grant-v1:key:raced-key';
    const originalGetItem = Storage.prototype.getItem;
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
      this: Storage,
      keyName: string,
    ) {
      if (keyName === racedName) return null;
      return originalGetItem.call(this, keyName);
    });
    try {
      const { entries, malformed, blockRecordDeletions } = scanPendingOwnedGrants();
      expect(entries).toEqual([{ version: 1, kind: 'key', id: 'surviving-key', expiresAt: 0 }]);
      expect(malformed).toEqual([]);
      expect(blockRecordDeletions).toBe(false);
    } finally {
      getItemSpy.mockRestore();
    }
  });

  it('treats an empty-ID retirement prefix as unclassifiable and sets blockRecordDeletions', () => {
    const emptyIdRetirementKey = 'shop-owned-grant-v1:retirement:';
    localStorage.setItem(emptyIdRetirementKey, '{corrupt');
    rememberOwnedGrant('record', 'user:rec');

    const { entries, malformed, retiringIds, blockRecordDeletions } = scanPendingOwnedGrants();
    expect(entries).toEqual([{ version: 1, kind: 'record', id: 'user:rec', expiresAt: 0 }]);
    expect(retiringIds.size).toBe(0);
    expect(blockRecordDeletions).toBe(true);
    expect(malformed).toEqual([
      expect.objectContaining({
        name: emptyIdRetirementKey,
        kind: null,
        id: null,
        error: expect.objectContaining({ code: DatabaseErrorCode.INIT_FAILED }),
      }),
    ]);
    expect(localStorage.getItem(emptyIdRetirementKey)).toBe('{corrupt');
  });

  it('reuses cached errors for unchanged malformed markers within an attempt and logs again if the marker changes', () => {
    const loggerError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const badJsonKey = 'shop-owned-grant-v1:key:bad-json';
    const badShapeKey = 'shop-owned-grant-v1:record:bad-shape';
    localStorage.setItem(badJsonKey, '{corrupt');
    localStorage.setItem(badShapeKey, JSON.stringify({ version: 99, kind: 'record', id: 'bad', expiresAt: 0 }));

    try {
      const malformedCache: MalformedOwnedGrantCache = new Map();
      const first = scanPendingOwnedGrants(malformedCache);
      const second = scanPendingOwnedGrants(malformedCache);

      expect(first.malformed).toHaveLength(2);
      expect(second.malformed).toHaveLength(2);
      expect(second.malformed[0].error).toBe(first.malformed[0].error);
      expect(second.malformed[1].error).toBe(first.malformed[1].error);
      expect(loggerError).toHaveBeenCalledTimes(2);

      // Mutating one malformed marker's payload records a new error only for the changed marker.
      localStorage.setItem(badJsonKey, '{different corrupt');
      const third = scanPendingOwnedGrants(malformedCache);
      const thirdBadJson = third.malformed.find((entry) => entry.name === badJsonKey);
      const thirdBadShape = third.malformed.find((entry) => entry.name === badShapeKey);
      const firstBadJson = first.malformed.find((entry) => entry.name === badJsonKey);
      const firstBadShape = first.malformed.find((entry) => entry.name === badShapeKey);
      expect(thirdBadJson?.error).not.toBe(firstBadJson?.error);
      expect(thirdBadShape?.error).toBe(firstBadShape?.error);
      expect(loggerError).toHaveBeenCalledTimes(3);
    } finally {
      loggerError.mockRestore();
    }
  });
});

describe('hasOwnedGrantMarker', () => {
  it('wraps raw localStorage read errors with storageFailure while preserving existing AppErrors', () => {
    const loggerError = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const rawError = new Error('storage unavailable');
    const existingAppError = Err.database(DatabaseErrorCode.QUERY_FAILED, 'existing failure', {
      service: ErrorService.Homeserver,
      operation: 'customCheck',
    });
    loggerError.mockClear();

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw rawError;
    });
    try {
      let wrapped: unknown;
      try {
        hasOwnedGrantMarker('retirement', 'user:1');
      } catch (error) {
        wrapped = error;
      }
      expect(wrapped).toBeInstanceOf(AppError);
      expect(wrapped).toMatchObject({
        category: ErrorCategory.Database,
        code: DatabaseErrorCode.INIT_FAILED,
        service: ErrorService.Homeserver,
        operation: 'ownedGrantStorage',
        cause: rawError,
      });
      expect(loggerError).toHaveBeenCalledTimes(1);

      getItemSpy.mockImplementationOnce(() => {
        throw existingAppError;
      });
      let preserved: unknown;
      try {
        hasOwnedGrantMarker('record', 'user:2');
      } catch (error) {
        preserved = error;
      }
      expect(preserved).toBe(existingAppError);
      expect(loggerError).toHaveBeenCalledTimes(1);
    } finally {
      getItemSpy.mockRestore();
      loggerError.mockRestore();
    }
  });
});
