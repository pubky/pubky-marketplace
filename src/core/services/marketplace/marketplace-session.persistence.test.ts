import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import captured from '@/test/fixtures/auth/marketplace-grant-priv-parity.staging.json';
import { MARKETPLACE_SESSION_STORAGE_KEY, MarketplaceSessionService } from './marketplace-session';

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return {
    ...actual,
    getCommerceAdapterMode: () => 'transaction-service',
    getMarketplaceUrl: () => 'http://127.0.0.1:8080',
  };
});

const config = vi.hoisted(() => ({ grantFlow: true }));
vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>()),
  getMarketplaceGrantFlowEnabled: () => config.grantFlow,
}));

const PUBKY = 'y'.repeat(52);
const THIS_TAB = { token: 'A'.repeat(43), sessionId: '11111111-1111-4111-8111-111111111111' };
const OTHER_TAB = { token: 'B'.repeat(43), sessionId: '22222222-2222-4222-8222-222222222222' };
const parity = captured.parity_request.homeserver_verified;
const HOUR = 3_600_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** This tab holds a session expiring in `ttlMs`, persisted by its own writer. */
function thisTabHolds(ttlMs: number) {
  return MarketplaceSessionService.establishClaimedGrantSession(
    { ...THIS_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + ttlMs) },
    PUBKY,
  );
}

/** Another tab's writer leaves its newer bearer in the shared slot. */
function otherTabPersists(ttlMs: number): string {
  const blob = JSON.stringify({ ...OTHER_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + ttlMs) });
  window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, blob);
  return blob;
}

function stored(): string | null {
  return window.localStorage.getItem(MARKETPLACE_SESSION_STORAGE_KEY);
}

let fetchSpy: MockInstance<typeof fetch>;

function deletes(): string[] {
  return fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => String(url));
}

function bffDeletes(): string[] {
  return deletes().filter((url) => url.includes('/api/marketplace/session'));
}

function bffPairs(): Array<{ url: string; bearer: string; body: Record<string, unknown> }> {
  return fetchSpy.mock.calls
    .filter(([url, init]) => init?.method === 'POST' && String(url).includes('/api/marketplace/session'))
    .map(([url, init]) => ({
      url: String(url),
      bearer: String((init?.headers as Record<string, string>).authorization),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }));
}

// The deadline and the service each await the DELETE. Let its callbacks finish
// before signing out, regardless of how many microtasks those wrappers need.
function settleRevocation(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function serviceRevokes(): Array<{ url: string; bearer: string }> {
  return fetchSpy.mock.calls
    .filter(([url, init]) => init?.method === 'DELETE' && String(url).includes('/v1/auth/sessions/'))
    .map(([url, init]) => ({
      url: String(url),
      bearer: String((init?.headers as Record<string, string>).authorization),
    }));
}

describe('purchase-session persistence: a tab only removes the record it owns', () => {
  beforeEach(() => {
    config.grantFlow = true;
    MarketplaceSessionService.clearForSignOut();
    window.localStorage.clear();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
  });

  afterEach(() => {
    vi.useRealTimers();
    fetchSpy.mockRestore();
  });

  it('expiry in this tab keeps the newer bearer another tab persisted', () => {
    vi.useFakeTimers();
    thisTabHolds(HOUR);
    vi.advanceTimersByTime(30 * 60_000);
    const newer = otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();

    vi.advanceTimersByTime(30 * 60_000);
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();

    expect(stored()).toBe(newer);
    expect(bffDeletes()).toEqual([`/api/marketplace/session?session_id=${THIS_TAB.sessionId}`]);
  });

  it('adopting the newer persisted bearer while memory expires keeps it persisted', () => {
    vi.useFakeTimers();
    thisTabHolds(HOUR);
    vi.advanceTimersByTime(30 * 60_000);
    const newer = otherTabPersists(24 * HOUR);
    vi.advanceTimersByTime(30 * 60_000);

    const restored = MarketplaceSessionService.restorePersistedSession(PUBKY);

    expect(restored?.capabilities).toBe(parity);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(stored()).toBe(newer);
  });

  it('expiry still removes this tab’s own record', () => {
    vi.useFakeTimers();
    thisTabHolds(HOUR);
    vi.advanceTimersByTime(HOUR);

    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('a 401 for the bearer a request carried never clears a newer session adopted meanwhile', () => {
    thisTabHolds(HOUR);
    const newer = otherTabPersists(24 * HOUR);
    vi.useFakeTimers();
    vi.advanceTimersByTime(HOUR);
    MarketplaceSessionService.restorePersistedSession(PUBKY);

    MarketplaceSessionService.clearSessionIfBearer(THIS_TAB.token, 'rejected');

    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(stored()).toBe(newer);
  });

  it('a 401 for the current bearer removes it and only its record', () => {
    thisTabHolds(HOUR);
    MarketplaceSessionService.clearSessionIfBearer(THIS_TAB.token, 'rejected');
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('an explicit clear in this tab leaves another tab’s newer record', () => {
    thisTabHolds(HOUR);
    const newer = otherTabPersists(24 * HOUR);
    MarketplaceSessionService.clearSession('cleared');
    expect(stored()).toBe(newer);
  });

  it('a clear with nothing in memory removes nothing and unpairs nothing', () => {
    const newer = otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();
    MarketplaceSessionService.clearSession('cleared');
    expect(stored()).toBe(newer);
    expect(bffDeletes()).toEqual([]);
  });

  it('a session without an id never asks the BFF to unpair the shared cookie', () => {
    MarketplaceSessionService.establishClaimedGrantSession(
      { token: THIS_TAB.token, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + HOUR) },
      PUBKY,
    );
    fetchSpy.mockClear();
    MarketplaceSessionService.clearSession('rejected');
    expect(bffDeletes()).toEqual([]);
  });

  it('a mint that lands after another tab persisted a newer bearer does not overwrite it', () => {
    const newer = otherTabPersists(24 * HOUR);
    thisTabHolds(HOUR);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(THIS_TAB.token);
    expect(stored()).toBe(newer);
  });

  it('a mint overwrites an older record', () => {
    otherTabPersists(HOUR);
    thisTabHolds(24 * HOUR);
    expect(JSON.parse(stored()!)).toMatchObject({ token: THIS_TAB.token });
  });

  it('sign-out removes whatever bearer is at rest and unpairs the cookie unscoped', () => {
    thisTabHolds(HOUR);
    otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearForSignOut();

    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    expect(stored()).toBeNull();
    expect(bffDeletes()).toEqual(['/api/marketplace/session']);
  });

  it('sign-out revokes both the bearer in memory and the newer one another tab persisted', () => {
    thisTabHolds(HOUR);
    otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearForSignOut();

    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);
  });

  it('sign-out revokes a persisted bearer this tab never restored into memory', () => {
    otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearForSignOut();

    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);
    expect(stored()).toBeNull();
  });

  it('sign-out revokes one bearer once when memory and the slot hold the same one', () => {
    thisTabHolds(HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearForSignOut();

    expect(serviceRevokes().map(({ bearer }) => bearer)).toEqual([`Bearer ${THIS_TAB.token}`]);
  });

  it('sign-out does not call the service for a persisted bearer that has no session id or has expired', () => {
    window.localStorage.setItem(
      MARKETPLACE_SESSION_STORAGE_KEY,
      JSON.stringify({ token: OTHER_TAB.token, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + HOUR) }),
    );
    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([]);

    window.localStorage.setItem(
      MARKETPLACE_SESSION_STORAGE_KEY,
      JSON.stringify({
        ...OTHER_TAB,
        pubky: PUBKY,
        capabilities: parity,
        expiresAt: iso(Date.now() - HOUR),
      }),
    );
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([]);
  });

  it('sign-out without the grant flow still revokes at the service and leaves the BFF alone', () => {
    config.grantFlow = false;
    thisTabHolds(HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearForSignOut();

    expect(serviceRevokes()).toHaveLength(1);
    expect(bffDeletes()).toEqual([]);
  });

  it('confirmed sign-out clears local state immediately and waits for one BFF acknowledgement', async () => {
    thisTabHolds(HOUR);
    let complete!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve;
        }),
    );
    let finished = false;
    const cleanup = MarketplaceSessionService.clearForSignOut({ confirmBff: true });
    const done = Promise.resolve(cleanup).then(() => {
      finished = true;
    });
    await Promise.resolve();

    expect(stored()).toBeNull();
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    expect(bffDeletes()).toEqual(['/api/marketplace/session']);
    expect(finished).toBe(false);
    complete(new Response(null, { status: 204 }));
    await done;
    expect(finished).toBe(true);
  });

  it('confirmed sign-out rejects a failed BFF cleanup instead of acknowledging it', async () => {
    thisTabHolds(HOUR);
    fetchSpy.mockResolvedValue(new Response(null, { status: 503 }));

    await expect(MarketplaceSessionService.clearForSignOut({ confirmBff: true })).rejects.toMatchObject({
      message: 'marketplace_session_clear_failed',
    });
    expect(stored()).toBeNull();
  });

  it('old memory at its expiry margin with a newer valid record: restore adopts it and it survives the next reload', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    thisTabHolds(HOUR);
    vi.setSystemTime(Date.now() + HOUR - 30_000);
    const newer = otherTabPersists(24 * HOUR);

    expect(MarketplaceSessionService.restorePersistedSession(PUBKY)?.capabilities).toBe(parity);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(stored()).toBe(newer);

    vi.resetModules();
    const { MarketplaceSessionService: afterReload } = await import('./marketplace-session');
    expect(afterReload.restorePersistedSession(PUBKY)?.capabilities).toBe(parity);
    expect(afterReload.getActiveSession()?.token).toBe(OTHER_TAB.token);
  });

  it('an account switch drops the departed account’s bearer from memory and rest, and keeps the new account’s', () => {
    thisTabHolds(HOUR);
    MarketplaceSessionService.clearOtherAccounts('z'.repeat(52));
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    expect(stored()).toBeNull();

    const kept = otherTabPersists(HOUR);
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(stored()).toBe(kept);
  });

  it('an account switch unpairs the BFF session of the departed record, and only that one', () => {
    const departed = JSON.stringify({
      ...OTHER_TAB,
      pubky: 'z'.repeat(52),
      capabilities: parity,
      expiresAt: iso(Date.now() + 24 * HOUR),
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, departed);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearOtherAccounts(PUBKY);

    expect(stored()).toBeNull();
    expect(bffDeletes()).toEqual([`/api/marketplace/session?session_id=${OTHER_TAB.sessionId}`]);
    expect(serviceRevokes().map(({ bearer }) => bearer)).toEqual([`Bearer ${OTHER_TAB.token}`]);
  });

  it('an account switch revokes the departed account’s bearer in memory and keeps the staying account’s', () => {
    thisTabHolds(HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.clearOtherAccounts('z'.repeat(52));
    expect(serviceRevokes().map(({ bearer }) => bearer)).toEqual([`Bearer ${THIS_TAB.token}`]);

    thisTabHolds(HOUR);
    fetchSpy.mockClear();
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(serviceRevokes()).toEqual([]);
    expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: THIS_TAB.token });
  });

  it('an account switch persists the new account’s bearer that a later-expiring departed record kept out', () => {
    window.localStorage.setItem(
      MARKETPLACE_SESSION_STORAGE_KEY,
      JSON.stringify({
        ...OTHER_TAB,
        pubky: 'z'.repeat(52),
        capabilities: parity,
        expiresAt: iso(Date.now() + 48 * HOUR),
      }),
    );
    thisTabHolds(HOUR);
    expect(JSON.parse(stored()!)).toMatchObject({ token: OTHER_TAB.token });

    MarketplaceSessionService.clearOtherAccounts(PUBKY);

    expect(JSON.parse(stored()!)).toMatchObject({ token: THIS_TAB.token, pubky: PUBKY });
  });

  it('restore leaves another account’s record in place', () => {
    const foreign = JSON.stringify({
      ...OTHER_TAB,
      pubky: 'z'.repeat(52),
      capabilities: parity,
      expiresAt: iso(Date.now() + 24 * HOUR),
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, foreign);
    expect(MarketplaceSessionService.restorePersistedSession(PUBKY)).toBeNull();
    expect(stored()).toBe(foreign);
  });

  it('restore drops an expired record it read, and only that record', () => {
    vi.useFakeTimers();
    const expired = otherTabPersists(10_000);
    vi.advanceTimersByTime(20_000);
    expect(stored()).toBe(expired);
    expect(MarketplaceSessionService.restorePersistedSession(PUBKY)).toBeNull();
    expect(stored()).toBeNull();
  });

  it('pairs a claimed grant session with sessionId on the BFF and revokes its superseded predecessor', () => {
    thisTabHolds(HOUR);
    expect(bffPairs()).toEqual([
      {
        url: '/api/marketplace/session',
        bearer: `Bearer ${THIS_TAB.token}`,
        body: { pubky: PUBKY, session_id: THIS_TAB.sessionId },
      },
    ]);

    fetchSpy.mockClear();
    MarketplaceSessionService.establishClaimedGrantSession(
      { ...OTHER_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 2 * HOUR) },
      PUBKY,
    );

    // Predecessor S1 is revoked immediately at the service; replacement S2 is paired on the BFF bridge.
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
    expect(bffPairs()).toEqual([
      {
        url: '/api/marketplace/session',
        bearer: `Bearer ${OTHER_TAB.token}`,
        body: { pubky: PUBKY, session_id: OTHER_TAB.sessionId },
      },
    ]);
    expect(bffDeletes()).toEqual([]);

    // Sign-out then revokes the replacement session S2 and drops the bridge unscoped.
    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);
    expect(bffDeletes()).toEqual(['/api/marketplace/session']);
  });

  it('does not pair over another tab’s newer persisted session and only unpairs its own superseded session id', () => {
    const THIRD_TAB = { token: 'C'.repeat(43), sessionId: '33333333-3333-4333-8333-333333333333' };
    thisTabHolds(HOUR);
    const newer = otherTabPersists(48 * HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.establishClaimedGrantSession(
      { ...THIRD_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 24 * HOUR) },
      PUBKY,
    );

    expect(stored()).toBe(newer);
    expect(bffPairs()).toEqual([]);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
    expect(bffDeletes()).toEqual([`/api/marketplace/session?session_id=${THIS_TAB.sessionId}`]);
  });

  it('revokes and unpairs a predecessor with sessionId when replaced by a legacy session without one', () => {
    const LEGACY_TOKEN = 'L'.repeat(43);
    thisTabHolds(HOUR);
    fetchSpy.mockClear();

    MarketplaceSessionService.establishClaimedGrantSession(
      { token: LEGACY_TOKEN, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 2 * HOUR) },
      PUBKY,
    );

    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
    expect(bffDeletes()).toEqual([`/api/marketplace/session?session_id=${THIS_TAB.sessionId}`]);
    expect(bffPairs()).toEqual([]);
  });

  it('revokeUninstalledSession revokes a discarded bearer without touching the active session, storage, or BFF bridge', () => {
    thisTabHolds(HOUR);
    const persisted = stored();
    fetchSpy.mockClear();

    MarketplaceSessionService.revokeUninstalledSession({
      token: OTHER_TAB.token,
      sessionId: OTHER_TAB.sessionId,
      expiresAt: iso(Date.now() + HOUR),
    });

    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);
    expect(bffDeletes()).toEqual([]);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(THIS_TAB.token);
    expect(stored()).toBe(persisted);

    // Expired or malformed discarded sessions send no revocation request.
    fetchSpy.mockClear();
    MarketplaceSessionService.revokeUninstalledSession({
      token: OTHER_TAB.token,
      sessionId: OTHER_TAB.sessionId,
      expiresAt: iso(Date.now() - 1_000),
    });
    MarketplaceSessionService.revokeUninstalledSession({
      token: OTHER_TAB.token,
      sessionId: '../sessions',
      expiresAt: iso(Date.now() + HOUR),
    });
    expect(serviceRevokes()).toEqual([]);
  });

  it('keeps an already-active newer winning session and revokes the stale incoming claim instead (P1-1)', () => {
    const STALE_CLAIM = { token: 'S'.repeat(43), sessionId: '44444444-4444-4444-8444-444444444444' };
    const newerBlob = otherTabPersists(48 * HOUR);
    MarketplaceSessionService.restorePersistedSession(PUBKY);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    fetchSpy.mockClear();

    const returned = MarketplaceSessionService.establishClaimedGrantSession(
      { ...STALE_CLAIM, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 24 * HOUR) },
      PUBKY,
    );

    // Winner S2 stays in memory, localStorage, and on the BFF bridge; stale S3 is revoked.
    expect(returned.pubky).toBe(PUBKY);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(stored()).toBe(newerBlob);
    expect(bffDeletes()).toEqual([]);
    expect(bffPairs()).toEqual([]);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${STALE_CLAIM.sessionId}`,
        bearer: `Bearer ${STALE_CLAIM.token}`,
      },
    ]);
  });

  it('never revokes or unpairs a persisted previous session when a wider shorter-lived claim hits kept_newer', () => {
    const inventoryOnly = captured.previous_request.homeserver_verified;
    const WIDER_SHORTER = { token: 'W'.repeat(43), sessionId: '55555555-5555-4555-8555-555555555555' };
    const persistedInventory = JSON.stringify({
      ...OTHER_TAB,
      pubky: PUBKY,
      capabilities: inventoryOnly,
      expiresAt: iso(Date.now() + 48 * HOUR),
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, persistedInventory);
    MarketplaceSessionService.restorePersistedSession(PUBKY);
    fetchSpy.mockClear();

    MarketplaceSessionService.establishClaimedGrantSession(
      { ...WIDER_SHORTER, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 24 * HOUR) },
      PUBKY,
    );

    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(WIDER_SHORTER.token);
    expect(stored()).toBe(persistedInventory);
    expect(serviceRevokes()).toEqual([]);
    expect(bffDeletes()).toEqual([]);
    expect(bffPairs()).toEqual([]);
  });

  it('adopts a sibling tab’s newer replacement on storage event and on 401 without firing onSessionEnded', async () => {
    const ended = vi.fn();
    const replaced = vi.fn();
    const unbindEnded = MarketplaceSessionService.onSessionEnded(ended);
    const unbindReplaced = MarketplaceSessionService.onSessionReplaced(replaced);
    try {
      // Case 1: storage event adopts sibling tab's newer session directly and revokes displaced session A.
      thisTabHolds(HOUR);
      const newerBlob = otherTabPersists(24 * HOUR);
      fetchSpy.mockClear();
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob }));
      expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
      expect(replaced).toHaveBeenCalledTimes(1);
      expect(bffPairs()).toEqual([]);
      expect(serviceRevokes()).toEqual([
        {
          url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
          bearer: `Bearer ${THIS_TAB.token}`,
        },
      ]);

      // Case 2: 401 on a superseded bearer adopts the replacement in localStorage without emitting rejected.
      const THIRD_TAB = { token: 'C'.repeat(43), sessionId: '33333333-3333-4333-8333-333333333333' };
      window.localStorage.setItem(
        MARKETPLACE_SESSION_STORAGE_KEY,
        JSON.stringify({ ...THIRD_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 48 * HOUR) }),
      );
      fetchSpy.mockClear();
      MarketplaceSessionService.clearSessionIfBearer(OTHER_TAB.token, 'rejected');
      await Promise.resolve();

      expect(MarketplaceSessionService.getActiveSession()?.token).toBe(THIRD_TAB.token);
      expect(replaced).toHaveBeenCalledTimes(2);
      expect(ended).not.toHaveBeenCalled();
      expect(bffDeletes()).toEqual([]);
    } finally {
      unbindEnded();
      unbindReplaced();
    }
  });

  it('revokes displaced session A when adopting sibling session B from storage, and retains A for sign-out retry if immediate revocation fails', async () => {
    // Subcase 1 (online): two tabs mint from empty storage; Tab A saves A, Tab B persists newer B.
    // When Tab A adopts B via storage event and later signs out, both A and B are revoked at the service.
    thisTabHolds(HOUR);
    const newerBlob = otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob }));
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);

    // Flush the 204 revocation confirmation; sign-out then revokes B without duplicating A.
    await settleRevocation();
    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);

    // Subcase 2 (transient failure): immediate revocation during adoption fails (503/offline),
    // so Tab A retains A and retries revoking both B and A when signing out.
    thisTabHolds(HOUR);
    const secondBlob = otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 503 }));

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: secondBlob }));
    await vi.waitFor(() => expect(serviceRevokes()).toHaveLength(1));
    await settleRevocation();

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
  });

  it('revokes retained displaced sessions of a departed account on account switch while keeping the staying account’s', async () => {
    const OTHER_PUBKY = 'z'.repeat(52);
    thisTabHolds(HOUR);
    const newerBlob = otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();
    fetchSpy.mockRejectedValueOnce(new TypeError('offline'));

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob }));
    await vi.waitFor(() => expect(serviceRevokes()).toHaveLength(1));
    await settleRevocation();

    // Switching to the same account keeps retained displaced sessions for future sign-out.
    fetchSpy.mockClear();
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(serviceRevokes()).toEqual([]);

    // Switching to another account revokes both the active/persisted session and retained displaced session A.
    MarketplaceSessionService.clearOtherAccounts(OTHER_PUBKY);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
  });

  it('does not retain a departed account’s displaced session when its pending DELETE fails with 503 after clearOtherAccounts', async () => {
    const OTHER_PUBKY = 'z'.repeat(52);
    const ACCOUNT_B = { token: 'D'.repeat(43), sessionId: '66666666-6666-4666-8666-666666666666' };

    // Case 1: A1 displaced -> A1 DELETE pending -> switch to Account B (no B session yet) -> A1 DELETE returns 503 -> B signs out.
    thisTabHolds(HOUR);
    const newerBlob = otherTabPersists(24 * HOUR);
    let resolveA1Delete!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveA1Delete = resolve;
        }),
    );

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob }));
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);

    // Switch to Account B while A1's DELETE is still pending: A2 is cleared and revoked immediately.
    fetchSpy.mockClear();
    MarketplaceSessionService.clearOtherAccounts(OTHER_PUBKY);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);

    // A1's in-flight DELETE resolves late with 503: must NOT be put back into memory for Account B.
    resolveA1Delete(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([]);

    // Case 2: Account B establishes its own session B1 before A1's late 503 resolves -> B sign-out revokes only B1.
    thisTabHolds(HOUR);
    const newerBlob2 = otherTabPersists(24 * HOUR);
    let resolveA1Delete2!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveA1Delete2 = resolve;
        }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob2 }));
    MarketplaceSessionService.clearOtherAccounts(OTHER_PUBKY);
    MarketplaceSessionService.establishClaimedGrantSession(
      { ...ACCOUNT_B, pubky: OTHER_PUBKY, capabilities: parity, expiresAt: iso(Date.now() + HOUR) },
      OTHER_PUBKY,
    );

    resolveA1Delete2(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${ACCOUNT_B.sessionId}`,
        bearer: `Bearer ${ACCOUNT_B.token}`,
      },
    ]);

    // Case 3: Account A -> B -> A round-trip while A1's pre-departure DELETE is pending -> late 503 still ignored.
    thisTabHolds(HOUR);
    const newerBlob3 = otherTabPersists(24 * HOUR);
    let resolveA1Delete3!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveA1Delete3 = resolve;
        }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob3 }));
    MarketplaceSessionService.clearOtherAccounts(OTHER_PUBKY);
    MarketplaceSessionService.clearOtherAccounts(PUBKY);

    resolveA1Delete3(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([]);
  });

  it('retains a staying account’s pending displaced DELETE 503 across clearOtherAccounts(keepPubky) and invalidates pending callbacks on clearForSignOut', async () => {
    // Subcase 1: clearOtherAccounts(keepPubky) preserves pending displaced revocations for keepPubky.
    thisTabHolds(HOUR);
    const newerBlob = otherTabPersists(24 * HOUR);
    let resolveA1Delete!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveA1Delete = resolve;
        }),
    );

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob }));
    expect(serviceRevokes()).toHaveLength(1);

    // Same account stays across clearOtherAccounts(PUBKY).
    fetchSpy.mockClear();
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(serviceRevokes()).toEqual([]);

    // Late 503 for keepPubky's displaced session A1 IS retained and retried on keepPubky's sign-out.
    resolveA1Delete(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);

    // Subcase 2: clearForSignOut() invalidates all pending displaced DELETE callbacks so a late 503 never restores them.
    thisTabHolds(HOUR);
    const newerBlob2 = otherTabPersists(24 * HOUR);
    let resolveA1Delete2!: (response: Response) => void;
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveA1Delete2 = resolve;
        }),
    );

    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: newerBlob2 }));
    MarketplaceSessionService.clearForSignOut();

    resolveA1Delete2(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([]);
  });

  it('revokes an older same-account persisted session overwritten from empty memory and on live restore displacement', async () => {
    // Tab B starts with empty memory and overwrites Tab A's older same-account record in localStorage.
    otherTabPersists(HOUR);
    fetchSpy.mockClear();
    fetchSpy.mockImplementationOnce(async (url) => {
      if (String(url).includes('/v1/auth/sessions/')) throw new TypeError('offline');
      return new Response(null, { status: 204 });
    });

    thisTabHolds(24 * HOUR);
    await vi.waitFor(() =>
      expect(serviceRevokes()).toEqual([
        {
          url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
          bearer: `Bearer ${OTHER_TAB.token}`,
        },
      ]),
    );
    await settleRevocation();

    // Because immediate revocation failed, sign-out retries the overwritten persisted session too.
    fetchSpy.mockClear();
    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${OTHER_TAB.sessionId}`,
        bearer: `Bearer ${OTHER_TAB.token}`,
      },
    ]);

    // restorePersistedSession replacing a live distinct same-account session in memory also revokes the displaced session.
    thisTabHolds(HOUR);
    otherTabPersists(24 * HOUR);
    fetchSpy.mockClear();
    MarketplaceSessionService.restorePersistedSession(PUBKY);
    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(OTHER_TAB.token);
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
  });

  it('clears orphaned approval fence records on sign-out and cross-account switch (P3-1)', () => {
    window.localStorage.setItem(
      MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY,
      JSON.stringify({ token: 'fence-1', pubky: PUBKY, authEpoch: 0 }),
    );
    MarketplaceSessionService.clearForSignOut();
    expect(window.localStorage.getItem(MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY)).toBeNull();

    const foreignFence = JSON.stringify({ token: 'fence-2', pubky: 'z'.repeat(52), authEpoch: 0 });
    window.localStorage.setItem(MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY, foreignFence);
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(window.localStorage.getItem(MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY)).toBeNull();

    const ownFence = JSON.stringify({ token: 'fence-3', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY, ownFence);
    MarketplaceSessionService.clearOtherAccounts(PUBKY);
    expect(window.localStorage.getItem(MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY)).toBe(ownFence);
  });

  it('adopts a newer valid persisted bearer by opaque sessionRef without BFF/remote calls or onSessionEnded', async () => {
    vi.useFakeTimers();
    const ended = vi.fn();
    const replaced = vi.fn();
    const unbindEnded = MarketplaceSessionService.onSessionEnded(ended);
    const unbindReplaced = MarketplaceSessionService.onSessionReplaced(replaced);
    try {
      const stale = thisTabHolds(HOUR);
      const staleRef = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
      expect(staleRef).not.toContain(THIS_TAB.token);
      const newerBlob = otherTabPersists(2 * HOUR);
      fetchSpy.mockClear();

      expect(MarketplaceSessionService.adoptNewerSession('z'.repeat(52), staleRef)).toBeNull();
      expect(MarketplaceSessionService.adoptNewerSession(PUBKY, 'unknown-ref')).toBeNull();

      const adopted = MarketplaceSessionService.adoptNewerSession(PUBKY, staleRef);
      expect(adopted).not.toBeNull();
      expect(adopted?.adoptedFromStorage).toBe(true);
      expect(adopted?.session.pubky).toBe(PUBKY);
      expect(Date.parse(adopted!.session.issuedAt)).toBeGreaterThan(Date.parse(stale.issuedAt));
      expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: OTHER_TAB.token, pubky: PUBKY });
      const newerRef = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
      expect(newerRef).not.toBe(staleRef);
      expect(MarketplaceSessionService.adoptNewerSession(PUBKY, newerRef)).toBeNull();
      expect(stored()).toBe(newerBlob);
      expect(replaced).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Flush queueMicrotask listeners before asserting onSessionEnded was not emitted.
      await Promise.resolve();
      expect(ended).not.toHaveBeenCalled();
    } finally {
      unbindEnded();
      unbindReplaced();
      vi.useRealTimers();
    }
  });

  it.each(['sign-out', 'account switch'])('revokes a memory-only bearer displaced by claim recovery on %s', (exit) => {
    const newerBlob = otherTabPersists(2 * HOUR);
    thisTabHolds(HOUR);
    const ref = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    fetchSpy.mockClear();

    expect(MarketplaceSessionService.adoptNewerSession(PUBKY, ref)?.adoptedFromStorage).toBe(true);
    expect(stored()).toBe(newerBlob);
    expect(fetchSpy).not.toHaveBeenCalled();

    if (exit === 'sign-out') MarketplaceSessionService.clearForSignOut();
    else MarketplaceSessionService.clearOtherAccounts('z'.repeat(52));
    expect(
      serviceRevokes()
        .map(({ bearer }) => bearer)
        .sort(),
    ).toEqual([`Bearer ${THIS_TAB.token}`, `Bearer ${OTHER_TAB.token}`]);
  });

  it('retains the bearer cleared for a claim retry until sign-out', () => {
    thisTabHolds(HOUR);
    const ref = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    fetchSpy.mockClear();
    expect(MarketplaceSessionService.clearSessionIfRef(ref, 'cleared')).toBe(true);
    expect(serviceRevokes()).toEqual([]);

    MarketplaceSessionService.clearForSignOut();
    expect(serviceRevokes()).toEqual([
      {
        url: `http://127.0.0.1:8080/v1/auth/sessions/${THIS_TAB.sessionId}`,
        bearer: `Bearer ${THIS_TAB.token}`,
      },
    ]);
  });

  it('ignores expired persisted records in adoptNewerSession', () => {
    vi.useFakeTimers();
    try {
      thisTabHolds(HOUR);
      const ref = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
      otherTabPersists(10_000);
      vi.advanceTimersByTime(20_000);

      expect(MarketplaceSessionService.adoptNewerSession(PUBKY, ref)).toBeNull();
      expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: THIS_TAB.token });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to downgrade a broader active bearer to a longer-lived narrower persisted bearer', () => {
    thisTabHolds(HOUR);
    const ref = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    window.localStorage.setItem(
      MARKETPLACE_SESSION_STORAGE_KEY,
      JSON.stringify({
        ...OTHER_TAB,
        pubky: PUBKY,
        capabilities: '/pub/pubky.app/marketplace-service/v1/:rw',
        expiresAt: iso(Date.now() + 4 * HOUR),
      }),
    );

    expect(MarketplaceSessionService.adoptNewerSession(PUBKY, ref)).toBeNull();
    expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: THIS_TAB.token });
  });

  it('clears only the matching session via clearSessionIfRef and drops remembered refs on sign-out', () => {
    thisTabHolds(HOUR);
    const refA = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    const refB = (() => {
      MarketplaceSessionService.establishClaimedGrantSession(
        { ...OTHER_TAB, pubky: PUBKY, capabilities: parity, expiresAt: iso(Date.now() + 2 * HOUR) },
        PUBKY,
      );
      return MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    })();

    // Old ref does not clear the newer active session.
    expect(MarketplaceSessionService.clearSessionIfRef(refA, 'cleared')).toBe(false);
    expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: OTHER_TAB.token });

    // Current ref clears it.
    expect(MarketplaceSessionService.clearSessionIfRef(refB, 'cleared')).toBe(true);
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();

    // Sign-out forgets prior refs so adoptNewerSession fails closed on stale refs.
    thisTabHolds(HOUR);
    const refBeforeSignOut = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    MarketplaceSessionService.clearForSignOut();
    otherTabPersists(2 * HOUR);
    expect(MarketplaceSessionService.adoptNewerSession(PUBKY, refBeforeSignOut)).toBeNull();
    expect(MarketplaceSessionService.adoptNewerSession(PUBKY, null)).not.toBeNull();
  });
});
