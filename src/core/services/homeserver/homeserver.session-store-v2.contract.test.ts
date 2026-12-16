// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://pubky.app/"}
import { randomUUID, webcrypto } from 'node:crypto';
import { AuthFlowKind, ChildGrantRequest, GrantAuthFlow, Keypair, Pubky } from '@synonymdev/pubky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApplication } from '@/application/auth/auth';
import { CAPABILITIES, SHOP_GRANT_CLIENT_ID } from '@/config/app';
import { AuthErrorCode } from '@/libs/error/error.codes';
import { isAppError, isAuthError } from '@/libs/error/error.utils';
import { useAuthStore } from '@/stores/auth/auth.store';
import { installWebLocks, removeWebLocks } from '@/test-utils/web-locks';
import { handleError } from './error.utils';
import { HomeserverService } from './homeserver';
import { delegatedKeyId, removeOwnedDelegatedKey } from './owned-grant-storage';

// Signed public PKARR packets for the deterministic synthetic zero-key user and
// its synthetic homeserver (https://legacy-cookie.test), matching
// src/test/e2e/launch-critical.synthetic.mjs.
const USER_SECRET = new Uint8Array(32);
const USER_PUBKY = '8pinxxgqs41n4aididenw5apqp1urfmzdztr8jt4abrkdn435ewo';
const HOMESERVER_PUBKY = 'tkrq8zmwb8a3m9k15csu3q17qmfgqnp9dskbrg9uq1rydpyxp7qy';
const HOMESERVER_ORIGIN = 'https://legacy-cookie.test';
const RELAY_ORIGIN = 'https://contract-relay.test';
const RELAY_BASE = `${RELAY_ORIGIN}/inbox/`;
const APP_CLIENT_ID = 'pubky.app';
const PARENT_APP_URL = 'https://account.pubky.app/authorize';
const APP_CALLBACK_URL = 'https://pubky.app/auth/callback';

const PKARR_PACKETS: Record<string, string> = {
  [USER_PUBKY]:
    'XTDocF4Xf6HpVOBIowal9ggCGKv383XHTY9OHqmQRvRPd+0uJDBTxrKwIUzoaERgl/4+DWme0M3YTe3XfM1wBAAGZRcomIAAAACAAAAAAAEAAAAABl9wdWJreTQ4cGlueHhncXM0MW40YWlkaWRlbnc1YXBxcDF1cmZtemR6dHI4anQ0YWJya2RuNDM1ZXdvAABBAAEAAA4QADgAADR0a3JxOHptd2I4YTNtOWsxNWNzdTNxMTdxbWZncW5wOWRza2JyZzl1cTFyeWRweXhwN3F5AA==',
  [HOMESERVER_PUBKY]:
    'FSgcCvQf4IDHyAtpTkQvSSCN3RsLYv7QC1vNT3qOf9nhNFbL89xLKYGT7LAfAeBLX723CTWU1v5jzB2PCWZnDwAGZRcomIAAAACAAAAAAAEAAAAANHRrcnE4em13YjhhM205azE1Y3N1M3ExN3FtZmdxbnA5ZHNrYnJnOXVxMXJ5ZHB5eHA3cXkAAEEAAQAADhAAFgABDWxlZ2FjeS1jb29raWUEdGVzdAA=',
};

vi.mock('@/config/network', async (original) => ({
  ...(await original<object>()),
  getHomeserver: () => HOMESERVER_PUBKY,
  getPkarrRelays: () => ['https://pkarr.pubky.app', 'https://pkarr.pubky.org'],
  getTestnet: () => false,
  isStagingHomeserverDeploy: () => false,
}));

function responseWithUrl(url: string, body: BodyInit | null, init?: ResponseInit): Response {
  const response = new Response(body, init);
  Object.defineProperty(response, 'url', { value: url, configurable: true });
  return response;
}

function installSyntheticNetwork() {
  const relayPackets = new Map<string, Uint8Array<ArrayBuffer>>();
  const relayWaiters = new Map<string, Array<(bytes: Uint8Array<ArrayBuffer>) => void>>();
  const sessions = new Map<string, Record<string, unknown>>();

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (['pkarr.pubky.app', 'pkarr.pubky.org'].includes(url.hostname) && method === 'GET') {
      const packet = PKARR_PACKETS[url.pathname.slice(1)];
      if (!packet) return responseWithUrl(request.url, null, { status: 404 });
      return responseWithUrl(request.url, new Uint8Array(Buffer.from(packet, 'base64')), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    }

    if (url.origin === RELAY_ORIGIN && url.pathname.startsWith('/inbox/')) {
      if (method === 'POST') {
        const bytes = new Uint8Array(await request.arrayBuffer());
        relayPackets.set(url.href, bytes);
        for (const resolve of relayWaiters.get(url.href) ?? []) resolve(bytes);
        relayWaiters.delete(url.href);
        return responseWithUrl(request.url, '', { status: 200 });
      }
      if (method === 'DELETE') {
        relayPackets.delete(url.href);
        return responseWithUrl(request.url, null, { status: 204 });
      }
      if (method === 'GET') {
        const signal = init?.signal ?? request.signal;
        const existing = relayPackets.get(url.href);
        if (existing) {
          return responseWithUrl(request.url, existing, {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
          });
        }
        const bytes = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
          const onAbort = () => reject(new DOMException('The fixture relay was canceled', 'AbortError'));
          if (signal?.aborted) return onAbort();
          signal?.addEventListener('abort', onAbort, { once: true });
          const waiting = relayWaiters.get(url.href) ?? [];
          waiting.push((payload) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(payload);
          });
          relayWaiters.set(url.href, waiting);
        });
        return responseWithUrl(request.url, bytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
    }

    if (url.origin === HOMESERVER_ORIGIN) {
      if (url.pathname === '/info' && method === 'GET') {
        return responseWithUrl(request.url, JSON.stringify({ features: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname === '/auth/grant/session') {
        if (method === 'POST') {
          const payload = (await request.json()) as { grant: string };
          const claims = JSON.parse(Buffer.from(payload.grant.split('.')[1], 'base64url').toString('utf8')) as {
            iss: string;
            client_id: string;
            caps: string[];
            jti: string;
            iat: number;
            exp: number;
          };
          const token = `synthetic-bearer-${randomUUID()}`;
          const info = {
            homeserver: HOMESERVER_PUBKY,
            pubky: claims.iss,
            client_id: claims.client_id,
            capabilities: claims.caps,
            grant_id: claims.jti,
            token_expires_at: Math.floor(Date.now() / 1000) + 3600,
            grant_expires_at: claims.exp,
            created_at: claims.iat,
          };
          sessions.set(token, info);
          return responseWithUrl(request.url, JSON.stringify({ token, session: info }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const bearer = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
        const info = sessions.get(bearer);
        if (!info) return responseWithUrl(request.url, null, { status: 401 });
        if (method === 'GET') {
          return responseWithUrl(request.url, JSON.stringify(info), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (method === 'DELETE') {
          sessions.delete(bearer);
          return responseWithUrl(request.url, null, { status: 204 });
        }
      }
    }

    throw new Error(`Unexpected network request in contract test: ${method} ${request.url}`);
  });

  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, sessions };
}

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = () => resolve();
  });
}

async function openDatabase(name: string): Promise<IDBDatabase> {
  return await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readRecord<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return await new Promise<T | undefined>((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

describe('SDK 0.20 same-origin pubky-auth v2 session restore contract (real SDK)', () => {
  beforeEach(async () => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('isSecureContext', true);
    installWebLocks();
    localStorage.clear();
    useAuthStore.getState().reset();
    window.history.replaceState({}, '', '/');
    await deleteDatabase('pubky-auth');
    await deleteDatabase('pubky-delegated-auth');
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    useAuthStore.getState().reset();
    window.history.replaceState({}, '', '/');
    removeWebLocks();
    vi.unstubAllGlobals();
    await deleteDatabase('pubky-auth');
    await deleteDatabase('pubky-delegated-auth');
  });

  it('restores a same-origin App direct grant from pubky-auth v2 and signs inbox custom proofs', async () => {
    installSyntheticNetwork();
    const appSdk = new Pubky();
    const signer = appSdk.signer(Keypair.fromSecret(USER_SECRET));

    const flow = await appSdk.startGrantAuthFlow(CAPABILITIES, AuthFlowKind.signin(), {
      clientId: APP_CLIENT_ID,
      approvalFormat: 'bareGrant',
      relay: RELAY_BASE,
    });
    const approving = flow.awaitApproval();
    await signer.approveAuthRequest(flow.authorizationUrl);
    const appSession = await approving;
    const saved = await appSdk.browserSessionStore.save(appSession);
    appSession.free();

    const db = await openDatabase('pubky-auth');
    try {
      expect(db.version).toBe(2);
      expect(Array.from(db.objectStoreNames).sort()).toEqual(['delegatedGrantKeys', 'redirectFlows', 'storedSessions']);
      const rawRecord = await readRecord<{ version: string; id: string }>(db, 'storedSessions', saved.id);
      expect(rawRecord?.version).toBe('pubky-session-v1');
    } finally {
      db.close();
    }

    const restored = await AuthApplication.restoreHostSession({
      pubky: USER_PUBKY,
      sessionStoreId: saved.id,
      clientId: APP_CLIENT_ID,
      grantId: saved.grantId,
    });
    try {
      expect(restored.info.publicKey.z32()).toBe(USER_PUBKY);
      const info = await restored.grant!.sessionInfo();
      expect(info.clientId).toBe(APP_CLIENT_ID);
      expect(info.grantId).toBe(saved.grantId);

      useAuthStore.getState().setSession(restored);
      const proof = await HomeserverService.createInboxCredentials({
        type: 'pubky-inbox-session-v1',
        audience: 'https://inbox.test',
      });
      expect(proof).toMatchObject({ grant: expect.any(String), pop: expect.any(String) });
    } finally {
      useAuthStore.getState().setSession(null);
      restored.free();
    }
  });

  it('restores a same-origin App child grant (pubky-session-v3) from pubky-auth v2 and handles child-grant custom proof limits', async () => {
    installSyntheticNetwork();
    const appSdk = new Pubky();
    const signer = appSdk.signer(Keypair.fromSecret(USER_SECRET));

    // 1. Issue a genuine ParentGrant via the real SDK 0.20 flow.
    const parentFlow = await appSdk.startGrantAuthFlow('/pub/:rwe,/priv/:rwe', AuthFlowKind.signin(), {
      clientId: 'account.pubky.app',
      relay: RELAY_BASE,
      parentGrant: true,
    });
    const awaitingParent = parentFlow.awaitParentGrant();
    await signer.approveAuthRequest(parentFlow.authorizationUrl);
    const parent = await awaitingParent;

    // 2. Run the real SDK 0.20 redirect child-grant flow for App on this origin.
    const redirectRequest = await appSdk.startRedirectAuthFlow(CAPABILITIES, {
      parentAppUrl: PARENT_APP_URL,
      callbackUrl: APP_CALLBACK_URL,
      clientId: APP_CLIENT_ID,
    });
    const parsedRequest = ChildGrantRequest.parse(redirectRequest.authorizationUrl, APP_CLIENT_ID, APP_CALLBACK_URL);
    const callbackWithApproval = await parent.issueChild(parsedRequest);
    parsedRequest.free();
    parent.free();
    redirectRequest.free();

    const callbackUrl = new URL(callbackWithApproval);
    window.history.replaceState({}, '', `${callbackUrl.pathname}${callbackUrl.search}${callbackUrl.hash}`);

    const completed = await appSdk.completeRedirectAuthFlow();
    const stored = completed.storedSession;
    completed.session.free();

    // 3. Confirm pubky-auth v2 holds a genuine pubky-session-v3 child record.
    const db = await openDatabase('pubky-auth');
    try {
      expect(db.version).toBe(2);
      const rawRecord = await readRecord<{ version: string; storageMode: string; signedApproval?: string }>(
        db,
        'storedSessions',
        stored.id,
      );
      expect(rawRecord?.version).toBe('pubky-session-v3');
      expect(rawRecord?.storageMode).toBe('delegated');
      expect(typeof rawRecord?.signedApproval).toBe('string');
    } finally {
      db.close();
    }

    // 4. Restore the App-owned child grant via Shop's same-origin host restore path.
    const restored = await AuthApplication.restoreHostSession({
      pubky: USER_PUBKY,
      sessionStoreId: stored.id,
      clientId: APP_CLIENT_ID,
      grantId: stored.grantId,
    });
    try {
      expect(restored.info.publicKey.z32()).toBe(USER_PUBKY);
      const info = await restored.grant!.sessionInfo();
      expect(info.clientId).toBe(APP_CLIENT_ID);
      expect(info.grantId).toBe(stored.grantId);

      // SDK 0.20 rejects createCustomPop on child grants with AuthenticationError (InvalidGrant),
      // so marketplace falls back to interactive approval and inbox disables cleanly.
      await expect(restored.grant!.createCustomPop({ purpose: 'child-grant-check' })).rejects.toMatchObject({
        name: 'AuthenticationError',
        data: { reason: 'InvalidGrant' },
      });

      useAuthStore.getState().setSession(restored);
      await expect(
        HomeserverService.createInboxCredentials({
          type: 'pubky-inbox-session-v1',
          audience: 'https://inbox.test',
        }),
      ).resolves.toBeNull();
    } finally {
      useAuthStore.getState().setSession(null);
      restored.free();
    }

    // 5. Removing an owned Shop pending delegated key in pubky-auth v2 preserves App's v3 session & redirectFlows.
    const shopFlow = await GrantAuthFlow.startDelegated(CAPABILITIES, AuthFlowKind.signin(), {
      clientId: SHOP_GRANT_CLIENT_ID,
      approvalFormat: 'bareGrant',
      relay: RELAY_BASE,
    });
    const shopKeyId = delegatedKeyId(shopFlow.saveDelegated());
    shopFlow.free();
    await removeOwnedDelegatedKey(shopKeyId);

    const restoredAgain = await AuthApplication.restoreHostSession({
      pubky: USER_PUBKY,
      sessionStoreId: stored.id,
      clientId: APP_CLIENT_ID,
      grantId: stored.grantId,
    });
    restoredAgain.free();
  });

  it('migrates a pre-upgrade pubky-auth v1 database to v2 and restores its stored grant session', async () => {
    installSyntheticNetwork();
    const sdk = new Pubky();
    const signer = sdk.signer(Keypair.fromSecret(USER_SECRET));

    // Create a genuine v1 session record & delegated key, snapshot both, then seed a pure v1 DB.
    const flow = await sdk.startGrantAuthFlow(CAPABILITIES, AuthFlowKind.signin(), {
      clientId: APP_CLIENT_ID,
      approvalFormat: 'bareGrant',
      relay: RELAY_BASE,
    });
    const approving = flow.awaitApproval();
    await signer.approveAuthRequest(flow.authorizationUrl);
    const createdSession = await approving;
    const saved = await sdk.browserSessionStore.save(createdSession);
    createdSession.free();

    const v2Db = await openDatabase('pubky-auth');
    const sessionRecord = await readRecord<Record<string, unknown>>(v2Db, 'storedSessions', saved.id);
    const credential = JSON.parse(String(sessionRecord?.credential)) as { keyId: string };
    const keyRecord = await readRecord<Record<string, unknown>>(v2Db, 'delegatedGrantKeys', credential.keyId);
    v2Db.close();
    expect(sessionRecord).toBeDefined();
    expect(keyRecord).toBeDefined();

    await deleteDatabase('pubky-auth');
    const v1Db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pubky-auth', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('storedSessions', { keyPath: 'id' });
        request.result.createObjectStore('delegatedGrantKeys', { keyPath: 'keyId' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = v1Db.transaction(['storedSessions', 'delegatedGrantKeys'], 'readwrite');
      tx.objectStore('storedSessions').put(sessionRecord);
      tx.objectStore('delegatedGrantKeys').put(keyRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    v1Db.close();

    // Restoring through HomeserverService on SDK 0.20 upgrades pubky-auth v1 -> v2 in place.
    const restored = await HomeserverService.restoreGrantSession(saved.id);
    restored.free();

    const upgraded = await openDatabase('pubky-auth');
    try {
      expect(upgraded.version).toBe(2);
      expect(upgraded.objectStoreNames.contains('redirectFlows')).toBe(true);
      expect(await readRecord(upgraded, 'storedSessions', saved.id)).toBeDefined();
    } finally {
      upgraded.close();
    }
  });

  it('maps missing record and SDK 0.20 CredentialRefreshError outcomes accurately', async () => {
    await expect(HomeserverService.restoreGrantSession('missing-v2-record')).rejects.toMatchObject({
      code: AuthErrorCode.SESSION_EXPIRED,
      context: { reason: 'missing-local-grant' },
    });

    const refresh401 = Object.assign(new Error('Credential refresh failed: Grant credential refresh request failed'), {
      name: 'CredentialRefreshError',
      data: { statusCode: 401 },
    });
    expect(() => handleError({ error: refresh401, additionalContext: { operation: 'test' } })).toThrow(
      expect.objectContaining({ code: AuthErrorCode.SESSION_EXPIRED }),
    );

    const refresh503 = Object.assign(new Error('Credential refresh failed: Grant credential refresh request failed'), {
      name: 'CredentialRefreshError',
      data: { statusCode: 503 },
    });
    let mapped503: unknown;
    try {
      handleError({ error: refresh503, additionalContext: { operation: 'test' } });
    } catch (error) {
      mapped503 = error;
    }
    expect(isAppError(mapped503)).toBe(true);
    expect(isAppError(mapped503) && isAuthError(mapped503)).toBe(false);

    const refreshOversized = Object.assign(
      new Error('Credential refresh failed: Grant credential refresh response exceeds the 65536-byte limit'),
      { name: 'CredentialRefreshError', data: { reason: 'Oversized' } },
    );
    let mappedOversized: unknown;
    try {
      handleError({ error: refreshOversized, additionalContext: { operation: 'test' } });
    } catch (error) {
      mappedOversized = error;
    }
    expect(isAppError(mappedOversized)).toBe(true);
    expect(isAppError(mappedOversized) && isAuthError(mappedOversized)).toBe(false);
  });
});
