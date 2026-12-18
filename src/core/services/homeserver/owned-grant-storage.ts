import type { GrantAuthFlow } from '@synonymdev/pubky';
import { BROWSER_STORAGE_BLOCKED_MESSAGE } from '@/libs/auth/sign-in-error-copy';
import { AppError } from '@/libs/error/error';
import { DatabaseErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';

// Public identifiers only. Each entry has its own key so concurrent tabs cannot
// overwrite another tab's cleanup obligations with a read/modify/write race.
const PREFIX = 'shop-owned-grant-v1:';
export type OwnedGrantKind = 'key' | 'record' | 'retirement';
type Obligation = { version: 1; kind: OwnedGrantKind; id: string; expiresAt: number };
const active = new Set<string>();
const releases = new Map<string, () => void>();
const key = (kind: OwnedGrantKind, id: string) => `${PREFIX}${kind}:${id}`;

function storageFailure(cause?: unknown) {
  return Err.database(DatabaseErrorCode.INIT_FAILED, BROWSER_STORAGE_BLOCKED_MESSAGE, {
    service: ErrorService.Homeserver,
    operation: 'ownedGrantStorage',
    cause,
  });
}

/** Check before creating a delegated key so blocked storage cannot strand a new key. */
export function assertOwnedGrantStorageAvailable(): void {
  const probe = `shop-grant-storage-probe:${crypto.randomUUID()}`;
  try {
    localStorage.setItem(probe, '1');
    if (localStorage.getItem(probe) !== '1') throw storageFailure();
    localStorage.removeItem(probe);
  } catch (error) {
    throw storageFailure(error);
  }
}

/** A live flow keeps a browser-owned lease; closing the tab releases it automatically. */
export async function holdOwnedGrant(kind: Obligation['kind'], id: string): Promise<void> {
  const name = key(kind, id);
  if (releases.has(name) || !globalThis.navigator?.locks) return;
  let entered!: () => void;
  let failed!: (error: unknown) => void;
  const acquired = new Promise<void>((resolve, reject) => {
    entered = resolve;
    failed = reject;
  });
  const held = new Promise<void>((resolve) => releases.set(name, resolve));
  void navigator.locks
    .request(name, async () => {
      entered();
      await held;
    })
    .catch(failed);
  try {
    await acquired;
  } catch (error) {
    releases.delete(name);
    throw storageFailure(error);
  }
}

/** An expired marker alone cannot prove a flow in another tab was abandoned. */
export async function withAbandonedOwnedGrant(entry: Obligation, clean: () => Promise<void>): Promise<void> {
  const name = key(entry.kind, entry.id);
  const recheck = async () => {
    // A successful approval can remove its marker between the scan and lock
    // acquisition. Its key now belongs to the saved session, not this cleanup.
    if (active.has(name) || localStorage.getItem(name) !== JSON.stringify(entry)) return;
    await clean();
  };
  if (!globalThis.navigator?.locks) return await recheck();
  await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
    if (lock) await recheck();
  });
}

export function releaseOwnedGrantLease(kind: Obligation['kind'], id: string): void {
  releaseOwnedGrant(key(kind, id));
}

function releaseOwnedGrant(name: string): void {
  releases.get(name)?.();
  releases.delete(name);
}

export function rememberOwnedGrant(kind: Obligation['kind'], id: string, expiresAt = 0): void {
  const entry: Obligation = { version: 1, kind, id, expiresAt };
  const name = key(kind, id);
  try {
    localStorage.setItem(name, JSON.stringify(entry));
    if (localStorage.getItem(name) !== JSON.stringify(entry)) throw storageFailure();
    if (expiresAt) active.add(name);
  } catch (error) {
    throw storageFailure(error);
  }
}

export function forgetOwnedGrant(kind: Obligation['kind'], id: string): void {
  const name = key(kind, id);
  try {
    localStorage.removeItem(name);
  } finally {
    active.delete(name);
    releaseOwnedGrant(name);
  }
}

export function retireOwnedGrant(kind: Obligation['kind'], id: string): void {
  try {
    rememberOwnedGrant(kind, id);
  } finally {
    active.delete(key(kind, id));
    releaseOwnedGrant(key(kind, id));
  }
}

export function hasOwnedGrantMarker(kind: OwnedGrantKind, id: string): boolean {
  try {
    return localStorage.getItem(key(kind, id)) !== null;
  } catch (error) {
    throw error instanceof AppError ? error : storageFailure(error);
  }
}

type MarkerKeyInfo = { kind: Obligation['kind']; id: string };

function parseOwnedGrantKeyName(name: string): MarkerKeyInfo | null {
  if (!name.startsWith(PREFIX)) return null;
  const rest = name.slice(PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0) return null;
  const kind = rest.slice(0, colon);
  const id = rest.slice(colon + 1);
  if ((kind !== 'key' && kind !== 'record' && kind !== 'retirement') || !id) return null;
  return { kind, id };
}

type MarkerParseResult = { ok: true; entry: Obligation } | { ok: false; cause?: unknown };

function tryParseOwnedGrantMarker(name: string, raw: string): MarkerParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, cause: error };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length !== 4) {
    return { ok: false };
  }
  const entry = parsed as Partial<Obligation>;
  if (
    entry.version !== 1 ||
    (entry.kind !== 'key' && entry.kind !== 'record' && entry.kind !== 'retirement') ||
    typeof entry.id !== 'string' ||
    !entry.id ||
    typeof entry.expiresAt !== 'number' ||
    !Number.isFinite(entry.expiresAt) ||
    key(entry.kind, entry.id) !== name
  ) {
    return { ok: false };
  }
  const canonical: Obligation = { version: 1, kind: entry.kind, id: entry.id, expiresAt: entry.expiresAt };
  if (raw !== JSON.stringify(canonical)) return { ok: false };
  return { ok: true, entry: canonical };
}

export type MalformedOwnedGrantMarker = {
  name: string | null;
  kind: Obligation['kind'] | null;
  id: string | null;
  error: AppError;
};

export type MalformedOwnedGrantCache = Map<string | null, { raw: string | null; error: AppError }>;

export type PendingOwnedGrantScan = {
  entries: Obligation[];
  malformed: MalformedOwnedGrantMarker[];
  /** Grant record IDs with any present retirement marker (valid or malformed). */
  retiringIds: Set<string>;
  /** True when an unclassifiable marker or storage read error makes record deletion unsafe. */
  blockRecordDeletions: boolean;
};

/**
 * Scans all pending Shop cleanup markers independently so one malformed entry
 * cannot starve unrelated obligations. Malformed entries are left in place and
 * reported with their parsed key identity so retirement precedence fails closed.
 * Pass a per-attempt `malformedCache` across rescans to reuse errors for
 * unchanged malformed markers instead of logging duplicate failures.
 */
export function scanPendingOwnedGrants(malformedCache?: MalformedOwnedGrantCache): PendingOwnedGrantScan {
  const entries: Obligation[] = [];
  const malformed: MalformedOwnedGrantMarker[] = [];
  const retiringIds = new Set<string>();
  let blockRecordDeletions = false;
  const names: string[] = [];
  const resolveMalformedError = (name: string | null, raw: string | null, cause?: unknown): AppError => {
    if (cause instanceof AppError) {
      malformedCache?.delete(name);
      return cause;
    }
    const cached = malformedCache?.get(name);
    if (cached && cached.raw === raw) return cached.error;
    const error = storageFailure(cause);
    malformedCache?.set(name, { raw, error });
    return error;
  };
  const recordMalformed = (name: string, raw: string | null, cause?: unknown) => {
    const keyInfo = parseOwnedGrantKeyName(name);
    if (keyInfo?.kind === 'retirement') retiringIds.add(keyInfo.id);
    else if (!keyInfo) blockRecordDeletions = true;
    malformed.push({
      name,
      kind: keyInfo?.kind ?? null,
      id: keyInfo?.id ?? null,
      error: resolveMalformedError(name, raw, cause),
    });
  };
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name?.startsWith(PREFIX)) continue;
      if (active.has(name)) {
        const keyInfo = parseOwnedGrantKeyName(name);
        if (keyInfo?.kind === 'retirement') retiringIds.add(keyInfo.id);
        continue;
      }
      names.push(name);
    }
  } catch (error) {
    malformed.push({
      name: null,
      kind: null,
      id: null,
      error: resolveMalformedError(null, null, error),
    });
    return { entries, malformed, retiringIds, blockRecordDeletions: true };
  }
  malformedCache?.delete(null);
  if (malformedCache) {
    const presentNames = new Set(names);
    for (const cachedName of malformedCache.keys()) {
      if (cachedName !== null && !presentNames.has(cachedName)) malformedCache.delete(cachedName);
    }
  }
  const now = Date.now();
  for (const name of names) {
    let raw: string | null;
    try {
      raw = localStorage.getItem(name);
    } catch (error) {
      recordMalformed(name, null, error);
      continue;
    }
    // Another tab removed this marker between key enumeration and read.
    if (raw === null) {
      malformedCache?.delete(name);
      continue;
    }
    const parsed = tryParseOwnedGrantMarker(name, raw);
    if (!parsed.ok) {
      recordMalformed(name, raw, parsed.cause);
      continue;
    }
    malformedCache?.delete(name);
    if (parsed.entry.kind === 'retirement') retiringIds.add(parsed.entry.id);
    if (parsed.entry.expiresAt <= now) entries.push(parsed.entry);
  }
  return { entries, malformed, retiringIds, blockRecordDeletions };
}

export function pendingOwnedGrants(): Obligation[] {
  const { entries, malformed } = scanPendingOwnedGrants();
  if (malformed.length > 0) throw malformed[0].error;
  return entries;
}

function expectedAuthDbStores(version: number): readonly string[] | undefined {
  if (version === 1) return ['delegatedGrantKeys', 'storedSessions'];
  if (version === 2) return ['delegatedGrantKeys', 'redirectFlows', 'storedSessions'];
  return undefined;
}

function hasPinnedAuthSchema(db: IDBDatabase): boolean {
  const expected = expectedAuthDbStores(db.version);
  if (!expected) return false;
  const actual = Array.from(db.objectStoreNames).sort();
  return actual.length === expected.length && actual.every((name, index) => name === expected[index]);
}

/**
 * SDK 0.20 has no public per-flow key removal API. This compatibility adapter
 * deletes ONLY a key ID obtained from this Shop flow's saveDelegated(). It
 * never enumerates key records, credentials, or App sessions. Accepts the
 * exact pinned SDK 0.20 v2 schema (storedSessions, delegatedGrantKeys,
 * redirectFlows) and pre-upgrade v1 (storedSessions, delegatedGrantKeys);
 * unknown database versions/schemas fail closed and keep the cleanup marker.
 */
export async function removeOwnedDelegatedKey(id: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const fail = (cause?: unknown) => {
      if (settled) return;
      settled = true;
      reject(storageFailure(cause));
    };
    const request = indexedDB.open('pubky-auth');
    request.onupgradeneeded = () => {
      request.transaction?.abort();
    };
    request.onblocked = () => fail();
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      const opened = request.result;
      if (settled) {
        opened.close();
        return;
      }
      settled = true;
      opened.onversionchange = () => opened.close();
      resolve(opened);
    };
  });
  try {
    if (!hasPinnedAuthSchema(db)) throw storageFailure();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('delegatedGrantKeys', 'readwrite');
      const store = tx.objectStore('delegatedGrantKeys');
      if (store.keyPath !== 'keyId') {
        tx.abort();
        reject(storageFailure());
        return;
      }
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(storageFailure(tx.error));
    });
  } finally {
    db.close();
  }
}

/**
 * Where the SDK holds a Shop flow's proof-of-possession key. `delegated`: a
 * non-extractable WebCrypto key under `keyId` in IndexedDB. `localSecret`: the
 * SDK's own key for browsers without WebCrypto Ed25519, held only by the flow
 * and, once saved, inside its stored session record (bearer-equivalent).
 */
export type OwnedGrantKey = { storage: 'delegated'; keyId: string } | { storage: 'localSecret' };
export type OwnedGrantFlow = OwnedGrantKey & { saved: string };

const NOT_DELEGATED_FLOW = 'This grant auth flow is not delegated.';

/** Saved state to resume a pending Shop flow, tagged with how its key is held. */
export function saveOwnedGrantFlow(flow: Pick<GrantAuthFlow, 'saveDelegated' | 'saveLocal'>): OwnedGrantFlow {
  let saved: string;
  try {
    saved = flow.saveDelegated();
  } catch (error) {
    if (!(error instanceof Error && error.name === 'ClientStateError' && error.message === NOT_DELEGATED_FLOW))
      throw error;
    saved = flow.saveLocal();
    assertLocalSecretFlowState(saved);
    return { storage: 'localSecret', saved };
  }
  return { storage: 'delegated', keyId: delegatedKeyId(saved), saved };
}

/**
 * Removes the browser-held key of one Shop flow. A localSecret flow has no
 * separate key entry: its key goes with the stored session record, which
 * `removeGrantSession` deletes.
 */
export async function removeOwnedGrantKey(key: OwnedGrantKey): Promise<void> {
  if (key.storage === 'localSecret') return;
  await removeOwnedDelegatedKey(key.keyId);
}

function assertLocalSecretFlowState(saved: string): void {
  const state: unknown = JSON.parse(saved);
  if (!state || typeof state !== 'object') throw storageFailure();
  const value = state as { key_id?: unknown; client_key_secret?: unknown; authorization_url?: unknown };
  // Pinned SDK 0.20 local pending-flow schema.
  if (
    value.key_id !== undefined ||
    typeof value.authorization_url !== 'string' ||
    !value.client_key_secret ||
    typeof value.client_key_secret !== 'object'
  ) {
    throw storageFailure();
  }
}

export function delegatedKeyId(saved: string): string {
  const state: unknown = JSON.parse(saved);
  if (!state || typeof state !== 'object') throw storageFailure();
  const value = state as { key_id?: unknown; client_pk?: unknown; authorization_url?: unknown };
  // Pinned SDK 0.20 pending-flow schema (not the stored credential schema).
  if (
    typeof value.key_id !== 'string' ||
    !value.key_id ||
    typeof value.client_pk !== 'string' ||
    typeof value.authorization_url !== 'string'
  ) {
    throw storageFailure();
  }
  return value.key_id;
}
