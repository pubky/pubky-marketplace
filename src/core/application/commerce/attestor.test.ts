import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commerceConfig from '@/config/commerce';
import {
  MARKETPLACE_ATTESTOR_ANNOTATIONS_BATCH_MAX,
  MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS,
  MARKETPLACE_ATTESTOR_PROFILE_TTL_MS,
  MARKETPLACE_ATTESTOR_PROFILE_WAIT_MS,
  marketplaceTrustedAttestors,
} from '@/config/commerce';
import { attestorProfileKeyWindows } from '@/libs/commerce/attestor-key-windows';
import { reviewOutcomeKey } from '@/libs/commerce/attestor-records';
import { Logger } from '@/libs/logger/logger';
import type { MarketplaceTrustedAttestor } from '@/libs/runtime-config/runtime-config.schema';
import { NexusMarketplaceService } from '@/services/nexus/marketplace/marketplace';
import {
  createAttestorTestKey,
  servedAttestorAnnotation,
  servedAttestorProfile,
  signedAttestorAnnotation,
  signedAttestorProfile,
} from '@/test/fixtures/commerce/attestor-records';
import { setStoreSeller } from '@/test-utils/store-mode';
import { CommerceAttestorApplication } from './attestor';

const trusted = vi.hoisted(() => ({ entries: [] as MarketplaceTrustedAttestor[] }));

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return { ...actual, getMarketplaceTrustedAttestors: () => trusted.entries };
});

const FROM = '2026-01-01T00:00:00Z';
const refOf = (index: number) => index.toString(16).padStart(64, '0');

const attestor = createAttestorTestKey();

function trust(...keys: { pubky: string }[]) {
  trusted.entries = keys.map(({ pubky }) => ({ pubky, label: 'Pubky Market', validFrom: FROM }));
}

describe('CommerceAttestorApplication.loadKeyWindows', () => {
  beforeEach(() => {
    CommerceAttestorApplication.resetSession();
    trust(attestor);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('records the verified profile windows, which narrow the effective trust list', async () => {
    const profile = signedAttestorProfile(attestor, [
      { pubky: attestor.pubky, validFrom: FROM, compromisedFrom: '2026-05-01T00:00:00Z' },
    ]);
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockResolvedValue(
      servedAttestorProfile(attestor.pubky, profile),
    );

    await CommerceAttestorApplication.loadKeyWindows();

    expect(marketplaceTrustedAttestors().find(({ pubky }) => pubky === attestor.pubky)?.validUntil).toBe(
      '2026-05-01T00:00:00.000Z',
    );
  });

  it('leaves the configured windows when the profile does not verify', async () => {
    const profile = signedAttestorProfile(attestor, [
      { pubky: attestor.pubky, validFrom: FROM, compromisedFrom: '2026-05-01T00:00:00Z' },
    ]);
    const forged = {
      ...profile,
      keys: [{ pubky: attestor.pubky, validFrom: FROM, validUntil: '2026-02-01T00:00:00Z' }],
    };
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockResolvedValue(
      servedAttestorProfile(attestor.pubky, forged),
    );

    await CommerceAttestorApplication.loadKeyWindows();

    expect(attestorProfileKeyWindows()).toEqual([]);
    expect(marketplaceTrustedAttestors().find(({ pubky }) => pubky === attestor.pubky)?.validUntil).toBeUndefined();
  });

  it('leaves the configured windows, without throwing, when the profile read fails or is missing', async () => {
    const read = vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile');

    read.mockRejectedValueOnce(new Error('offline'));
    await expect(CommerceAttestorApplication.loadKeyWindows()).resolves.toBeUndefined();
    expect(attestorProfileKeyWindows()).toEqual([]);

    CommerceAttestorApplication.resetSession();
    const warn = vi.spyOn(Logger, 'warn');
    read.mockResolvedValue(null);
    await expect(CommerceAttestorApplication.loadKeyWindows()).resolves.toBeUndefined();
    expect(attestorProfileKeyWindows()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads once per session while fresh, shares a read in flight, and asks a failed one again later', async () => {
    vi.useFakeTimers();
    const profile = signedAttestorProfile(attestor, [{ pubky: attestor.pubky, validFrom: FROM }]);
    let failNext = true;
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorProfile')
      .mockImplementation(async ({ attestor_id }) => {
        if (attestor_id === attestor.pubky && failNext) {
          failNext = false;
          throw new Error('offline');
        }
        return servedAttestorProfile(attestor_id, profile);
      });
    const reads = () => read.mock.calls.filter(([params]) => params.attestor_id === attestor.pubky).length;

    await Promise.all([CommerceAttestorApplication.loadKeyWindows(), CommerceAttestorApplication.loadKeyWindows()]);
    expect(reads()).toBe(1);

    await CommerceAttestorApplication.loadKeyWindows();
    expect(reads()).toBe(1);

    vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);
    await CommerceAttestorApplication.loadKeyWindows();
    expect(reads()).toBe(2);

    vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);
    await CommerceAttestorApplication.loadKeyWindows();
    expect(reads()).toBe(2);

    vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
    await CommerceAttestorApplication.loadKeyWindows();
    expect(reads()).toBe(3);
  });

  it('stops waiting for a slow index after the bounded wait, and still applies the profile that arrives later', async () => {
    vi.useFakeTimers();
    const profile = signedAttestorProfile(attestor, [
      { pubky: attestor.pubky, validFrom: FROM, compromisedFrom: '2026-05-01T00:00:00Z' },
    ]);
    let answer: (value: ReturnType<typeof servedAttestorProfile>) => void = () => undefined;
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const loading = CommerceAttestorApplication.loadKeyWindows();
    await vi.advanceTimersByTimeAsync(MARKETPLACE_ATTESTOR_PROFILE_WAIT_MS);
    await loading;
    expect(attestorProfileKeyWindows()).toEqual([]);

    answer(servedAttestorProfile(attestor.pubky, profile));
    await vi.advanceTimersByTimeAsync(0);

    expect(marketplaceTrustedAttestors().find(({ pubky }) => pubky === attestor.pubky)?.validUntil).toBe(
      '2026-05-01T00:00:00.000Z',
    );
  });

  it('does not list an attestor with verified profile windows as unconfirmed', async () => {
    const profile = signedAttestorProfile(attestor, [{ pubky: attestor.pubky, validFrom: FROM }]);
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) =>
      attestor_id === attestor.pubky ? servedAttestorProfile(attestor.pubky, profile) : null,
    );

    await CommerceAttestorApplication.loadKeyWindows();

    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
  });

  it('does not list an attestor whose profile is absent as unconfirmed', async () => {
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockResolvedValue(null);

    await CommerceAttestorApplication.loadKeyWindows();

    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
  });

  it('lists an attestor whose profile read rejects as unconfirmed', async () => {
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) => {
      if (attestor_id === attestor.pubky) throw new Error('offline');
      return null;
    });

    await CommerceAttestorApplication.loadKeyWindows();

    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
  });

  it('lists an attestor whose profile does not verify as unconfirmed', async () => {
    const profile = signedAttestorProfile(attestor, [{ pubky: attestor.pubky, validFrom: FROM }]);
    const changed = {
      ...profile,
      keys: [{ pubky: attestor.pubky, validFrom: FROM, validUntil: '2026-02-01T00:00:00Z' }],
    };
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) =>
      attestor_id === attestor.pubky ? servedAttestorProfile(attestor.pubky, changed) : null,
    );

    await CommerceAttestorApplication.loadKeyWindows();

    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
  });

  it('keeps verified windows but lists the attestor as unconfirmed when a later profile read fails', async () => {
    vi.useFakeTimers();
    const profile = signedAttestorProfile(attestor, [{ pubky: attestor.pubky, validFrom: FROM }]);
    let fail = false;
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorProfile')
      .mockImplementation(async ({ attestor_id }) => {
        if (attestor_id === attestor.pubky) {
          if (fail) throw new Error('offline');
          return servedAttestorProfile(attestor.pubky, profile);
        }
        return null;
      });
    await CommerceAttestorApplication.loadKeyWindows();
    vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
    fail = true;
    const warn = vi.spyOn(Logger, 'warn');

    await CommerceAttestorApplication.loadKeyWindows();

    expect(read.mock.calls.filter(([params]) => params.attestor_id === attestor.pubky)).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(
      'An attestor profile could not be read; the configured trust windows stay',
      expect.objectContaining({ attestorId: attestor.pubky }),
    );
    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
    expect(attestorProfileKeyWindows()).toContainEqual(expect.objectContaining({ pubky: attestor.pubky }));
  });

  it('keeps verified windows when a later profile does not verify', async () => {
    vi.useFakeTimers();
    const profile = signedAttestorProfile(attestor, [
      { pubky: attestor.pubky, validFrom: FROM, compromisedFrom: '2026-05-01T00:00:00Z' },
    ]);
    const changed = {
      ...profile,
      keys: [{ pubky: attestor.pubky, validFrom: FROM, validUntil: '2026-02-01T00:00:00Z' }],
    };
    let serveChanged = false;
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorProfile')
      .mockImplementation(async ({ attestor_id }) => {
        if (attestor_id !== attestor.pubky) return null;
        return servedAttestorProfile(attestor.pubky, serveChanged ? changed : profile);
      });
    await CommerceAttestorApplication.loadKeyWindows();
    vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
    serveChanged = true;
    const warn = vi.spyOn(Logger, 'warn');

    await CommerceAttestorApplication.loadKeyWindows();

    expect(read.mock.calls.filter(([params]) => params.attestor_id === attestor.pubky)).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(
      'An attestor profile did not verify; the configured trust windows stay',
      expect.objectContaining({ attestorId: attestor.pubky }),
    );
    expect(attestorProfileKeyWindows()).toContainEqual(expect.objectContaining({ pubky: attestor.pubky }));
    expect(marketplaceTrustedAttestors().find(({ pubky }) => pubky === attestor.pubky)?.validUntil).toBe(
      '2026-05-01T00:00:00.000Z',
    );
    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
  });

  describe('when a verified profile is later absent', () => {
    const CUTOFF = '2026-05-01T00:00:00Z';
    type Served = ReturnType<typeof servedAttestorProfile> | null | Error;

    /** The test key answers each read with the next queued answer (the last one repeats); other keys are absent. */
    function serveInTurn(...answers: Served[]) {
      let reads = 0;
      vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) => {
        if (attestor_id !== attestor.pubky) return null;
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer instanceof Error) throw answer;
        return answer ?? null;
      });
      return { reads: () => reads };
    }

    const served = (keys: Parameters<typeof signedAttestorProfile>[1]) =>
      servedAttestorProfile(attestor.pubky, signedAttestorProfile(attestor, keys));
    const cutoffProfile = () => served([{ pubky: attestor.pubky, validFrom: FROM, compromisedFrom: CUTOFF }]);
    const untilOf = (pubky: string) => marketplaceTrustedAttestors().find((entry) => entry.pubky === pubky)?.validUntil;

    async function loadAfter(ms: number) {
      vi.advanceTimersByTime(ms);
      await CommerceAttestorApplication.loadKeyWindows();
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('lists a cutoff kept from a verified profile that now answers 404, not as confirmed absence', async () => {
      const { reads } = serveInTurn(cutoffProfile(), null);
      await CommerceAttestorApplication.loadKeyWindows();
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      expect(reads()).toBe(2);
      expect(untilOf(attestor.pubky)).toBe('2026-05-01T00:00:00.000Z');
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([attestor.pubky]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('keeps listing the kept cutoff while later reads still answer 404', async () => {
      const { reads } = serveInTurn(cutoffProfile(), null);
      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);

      expect(reads()).toBe(3);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([attestor.pubky]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('treats a 404 as confirmed absence when no profile was verified before', async () => {
      serveInTurn(null);

      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);

      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
      expect(untilOf(attestor.pubky)).toBeUndefined();
    });

    it('treats a 404 as confirmed absence when the earlier verified profile narrowed nothing', async () => {
      trusted.entries = [{ pubky: attestor.pubky, label: 'Pubky Market', validFrom: FROM, validUntil: CUTOFF }];
      serveInTurn(
        served([{ pubky: attestor.pubky, validFrom: FROM, validUntil: '2026-09-01T00:00:00Z' }]),
        served([{ pubky: attestor.pubky, validFrom: FROM }]),
        null,
      );
      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      expect(attestorProfileKeyWindows()).toContainEqual(expect.objectContaining({ pubky: attestor.pubky }));

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      expect(untilOf(attestor.pubky)).toBe(CUTOFF);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('lists a kept cutoff that a now-absent profile set on another configured key', async () => {
      const other = createAttestorTestKey();
      trust(attestor, other);
      serveInTurn(
        served([
          { pubky: attestor.pubky, validFrom: FROM },
          { pubky: other.pubky, validFrom: FROM, compromisedFrom: CUTOFF },
        ]),
        null,
      );
      await CommerceAttestorApplication.loadKeyWindows();

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      expect(untilOf(attestor.pubky)).toBeUndefined();
      expect(untilOf(other.pubky)).toBe('2026-05-01T00:00:00.000Z');
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([attestor.pubky]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('lists the attestor as unconfirmed, not as a kept cutoff, while a re-read after the 404 is pending', async () => {
      let answer: (value: ReturnType<typeof servedAttestorProfile>) => void = () => undefined;
      let reads = 0;
      vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) => {
        if (attestor_id !== attestor.pubky) return null;
        reads += 1;
        if (reads === 1) return cutoffProfile();
        if (reads === 2) return null;
        return new Promise((resolve) => {
          answer = resolve;
        });
      });
      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);
      const loading = CommerceAttestorApplication.loadKeyWindows();
      await vi.advanceTimersByTimeAsync(MARKETPLACE_ATTESTOR_PROFILE_WAIT_MS);
      await loading;

      expect(reads).toBe(3);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);

      answer(cutoffProfile());
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
    });

    it('lists the attestor as unconfirmed, with the cutoff still in use, when a read after the 404 fails', async () => {
      serveInTurn(cutoffProfile(), null, new Error('offline'));
      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);

      expect(untilOf(attestor.pubky)).toBe('2026-05-01T00:00:00.000Z');
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
    });

    it('confirms the windows again once a profile verifies after the 404', async () => {
      serveInTurn(cutoffProfile(), null, served([{ pubky: attestor.pubky, validFrom: FROM }]));
      await CommerceAttestorApplication.loadKeyWindows();
      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([attestor.pubky]);

      await loadAfter(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);

      expect(untilOf(attestor.pubky)).toBeUndefined();
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });
  });

  describe('when several profiles cut the same keys and some are later absent', () => {
    const FEB = '2026-02-01T00:00:00Z';
    const MAY = '2026-05-01T00:00:00Z';
    const SEP = '2026-09-01T00:00:00Z';
    const first = createAttestorTestKey();
    const second = createAttestorTestKey();
    const third = createAttestorTestKey();
    type TestKey = typeof first;
    type Served = ReturnType<typeof servedAttestorProfile> | null;

    /** A verified profile signed by `signer` that ends each listed key's window at its cutoff. */
    function profileOf(signer: TestKey, cutoffs: [TestKey, string][]) {
      const entries = [
        ...(cutoffs.some(([key]) => key === signer) ? [] : [{ pubky: signer.pubky, validFrom: FROM }]),
        ...cutoffs.map(([key, compromisedFrom]) => ({ pubky: key.pubky, validFrom: FROM, compromisedFrom })),
      ];
      return servedAttestorProfile(signer.pubky, signedAttestorProfile(signer, entries));
    }

    /** Each attestor answers its reads in turn (its last answer repeats); an attestor without answers is absent. */
    function serve(answers: Map<TestKey, Served[]>) {
      const reads = new Map<string, number>();
      vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) => {
        const queue = [...answers].find(([key]) => key.pubky === attestor_id)?.[1];
        if (queue === undefined) return null;
        const count = reads.get(attestor_id) ?? 0;
        reads.set(attestor_id, count + 1);
        return queue[Math.min(count, queue.length - 1)] ?? null;
      });
    }

    /** The first read verifies every profile; the read after the TTL finds some of them absent. */
    async function verifyThenRefresh(answers: Map<TestKey, Served[]>) {
      serve(answers);
      await CommerceAttestorApplication.loadKeyWindows();
      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      await CommerceAttestorApplication.loadKeyWindows();
    }

    const untilOf = (key: TestKey) =>
      marketplaceTrustedAttestors().find(({ pubky }) => pubky === key.pubky)?.validUntil;
    const iso = (at: string) => new Date(at).toISOString();

    beforeEach(() => {
      vi.useFakeTimers();
      trust(first, second, third);
    });

    it('does not list an absent profile whose cutoff a verified profile beats', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[first, MAY]]), null]],
          [second, [profileOf(second, [[first, FEB]])]],
        ]),
      );

      expect(untilOf(first)).toBe(iso(FEB));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('does not list an absent profile whose cutoff a verified profile matches', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[first, MAY]]), null]],
          [second, [profileOf(second, [[first, MAY]])]],
        ]),
      );

      expect(untilOf(first)).toBe(iso(MAY));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
    });

    it('lists an absent profile whose cutoff is earlier than the configured bounds and every verified profile', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[first, MAY]]), null]],
          [second, [profileOf(second, [[first, SEP]])]],
        ]),
      );

      expect(untilOf(first)).toBe(iso(MAY));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([first.pubky]);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('lists an absent profile when only one of its cutoffs is still earlier than a verified profile', async () => {
      await verifyThenRefresh(
        new Map([
          [
            first,
            [
              profileOf(first, [
                [first, MAY],
                [third, MAY],
              ]),
              null,
            ],
          ],
          [second, [profileOf(second, [[first, FEB]])]],
        ]),
      );

      expect(untilOf(first)).toBe(iso(FEB));
      expect(untilOf(third)).toBe(iso(MAY));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([first.pubky]);
    });

    it('lists only the absent profile that still narrows a key when a verified profile beats the other', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[first, MAY]]), null]],
          [second, [profileOf(second, [[second, MAY]]), null]],
          [third, [profileOf(third, [[first, FEB]])]],
        ]),
      );

      expect(untilOf(first)).toBe(iso(FEB));
      expect(untilOf(second)).toBe(iso(MAY));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([second.pubky]);
    });

    it('lists only the absent profile whose cutoff applies when two absent profiles cut one key', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[third, FEB]]), null]],
          [second, [profileOf(second, [[third, MAY]]), null]],
        ]),
      );

      expect(untilOf(third)).toBe(iso(FEB));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([first.pubky]);
    });

    it('lists both absent profiles when they cut one key at the same time', async () => {
      await verifyThenRefresh(
        new Map([
          [first, [profileOf(first, [[third, MAY]]), null]],
          [second, [profileOf(second, [[third, MAY]]), null]],
        ]),
      );

      expect(untilOf(third)).toBe(iso(MAY));
      expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([first.pubky, second.pubky]);
    });
  });

  describe('while a profile refresh is pending past the bounded wait', () => {
    type ServedProfile = ReturnType<typeof servedAttestorProfile> | null;

    const cutoffProfile = () =>
      signedAttestorProfile(attestor, [
        { pubky: attestor.pubky, validFrom: FROM, compromisedFrom: '2026-05-01T00:00:00Z' },
      ]);

    /** The test key answers its first read with `first`, then each later read with a promise the test settles. */
    function serveFirstThenPending(first: ServedProfile) {
      const pending: { resolve: (value: ServedProfile) => void; reject: (error: unknown) => void }[] = [];
      let reads = 0;
      vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile').mockImplementation(async ({ attestor_id }) => {
        if (attestor_id !== attestor.pubky) return null;
        reads += 1;
        if (reads === 1) return first;
        return new Promise<ServedProfile>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      });
      return {
        reads: () => reads,
        settle: (value: ServedProfile) => pending.shift()?.resolve(value),
        fail: (error: unknown) => pending.shift()?.reject(error),
      };
    }

    async function loadPastTheWait() {
      const loading = CommerceAttestorApplication.loadKeyWindows();
      await vi.advanceTimersByTimeAsync(MARKETPLACE_ATTESTOR_PROFILE_WAIT_MS);
      await loading;
    }

    const effectiveUntil = () =>
      marketplaceTrustedAttestors().find(({ pubky }) => pubky === attestor.pubky)?.validUntil;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('lists an attestor whose refresh of an expired absent profile is still pending as unconfirmed', async () => {
      const served = serveFirstThenPending(null);
      await CommerceAttestorApplication.loadKeyWindows();
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      await loadPastTheWait();

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
      expect(attestorProfileKeyWindows()).toEqual([]);
      expect(effectiveUntil()).toBeUndefined();

      served.settle(servedAttestorProfile(attestor.pubky, cutoffProfile()));
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
      expect(attestorProfileKeyWindows()).toContainEqual(expect.objectContaining({ pubky: attestor.pubky }));
      expect(effectiveUntil()).toBe('2026-05-01T00:00:00.000Z');
    });

    it('lists an attestor whose refresh of an expired verified profile is still pending as unconfirmed', async () => {
      const served = serveFirstThenPending(
        servedAttestorProfile(
          attestor.pubky,
          signedAttestorProfile(attestor, [{ pubky: attestor.pubky, validFrom: FROM }]),
        ),
      );
      await CommerceAttestorApplication.loadKeyWindows();
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      await loadPastTheWait();

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
      expect(effectiveUntil()).toBeUndefined();

      served.settle(servedAttestorProfile(attestor.pubky, cutoffProfile()));
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
      expect(effectiveUntil()).toBe('2026-05-01T00:00:00.000Z');
    });

    it('lists an attestor as confirmed again when its pending refresh settles absent', async () => {
      const served = serveFirstThenPending(null);
      await CommerceAttestorApplication.loadKeyWindows();

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      await loadPastTheWait();
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);

      served.settle(null);
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('keeps an attestor unconfirmed, with its recorded windows in use, when the refresh of an expired verified profile fails', async () => {
      const served = serveFirstThenPending(servedAttestorProfile(attestor.pubky, cutoffProfile()));
      await CommerceAttestorApplication.loadKeyWindows();

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS);
      await loadPastTheWait();
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);

      served.fail(new Error('index timeout'));
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([attestor.pubky]);
      expect(effectiveUntil()).toBe('2026-05-01T00:00:00.000Z');

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS);
      await loadPastTheWait();
      served.settle(servedAttestorProfile(attestor.pubky, cutoffProfile()));
      await vi.advanceTimersByTimeAsync(0);

      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('neither re-reads nor lists an absent profile one millisecond before its outcome expires', async () => {
      const served = serveFirstThenPending(null);
      await CommerceAttestorApplication.loadKeyWindows();

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_RETRY_MS - 1);
      await loadPastTheWait();

      expect(served.reads()).toBe(1);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });

    it('neither re-reads nor lists a verified profile one millisecond before its outcome expires', async () => {
      const served = serveFirstThenPending(servedAttestorProfile(attestor.pubky, cutoffProfile()));
      await CommerceAttestorApplication.loadKeyWindows();

      vi.advanceTimersByTime(MARKETPLACE_ATTESTOR_PROFILE_TTL_MS - 1);
      await loadPastTheWait();

      expect(served.reads()).toBe(1);
      expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    });
  });

  it('lists no unconfirmed profile attestors in sandbox mode', async () => {
    vi.spyOn(commerceConfig, 'getCommerceAdapterMode').mockReturnValue('sandbox');
    const read = vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile');

    await CommerceAttestorApplication.loadKeyWindows();

    expect(CommerceAttestorApplication.unconfirmedProfileAttestors()).toEqual([]);
    expect(CommerceAttestorApplication.retainedCutoffProfileAttestors()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('CommerceAttestorApplication.fetchOutcomes', () => {
  beforeEach(() => {
    CommerceAttestorApplication.resetSession();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const annotation = (orderRef: string, outcomes: { kind: 'refunded' | 'returned'; on: string }[]) =>
    servedAttestorAnnotation(attestor.pubky, orderRef, signedAttestorAnnotation(attestor, orderRef, outcomes));

  it('reads the outcomes of each order, keyed by attestor and order, and leaves an order with none out', async () => {
    const [a, b, c] = [refOf(1), refOf(2), refOf(3)];
    const read = vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockResolvedValue([
      annotation(a, [{ kind: 'refunded', on: '2026-10-14' }]),
      null,
      annotation(c, [
        { kind: 'returned', on: '2026-10-12' },
        { kind: 'refunded', on: '2026-10-20' },
      ]),
    ]);

    const outcomes = await CommerceAttestorApplication.fetchOutcomes(
      [a, b, c].map((orderRef) => ({ attestorId: attestor.pubky, orderRef })),
    );

    expect(read).toHaveBeenCalledWith({ attestor_id: attestor.pubky, order_refs: [a, b, c] });
    expect(outcomes.get(reviewOutcomeKey(attestor.pubky, a))).toEqual([{ kind: 'refunded', on: '2026-10-14' }]);
    expect(outcomes.has(reviewOutcomeKey(attestor.pubky, b))).toBe(false);
    expect(outcomes.get(reviewOutcomeKey(attestor.pubky, c))).toEqual([
      { kind: 'refunded', on: '2026-10-20' },
      { kind: 'returned', on: '2026-10-12' },
    ]);
  });

  it('asks for each order once, and in requests of at most 100 order refs, aligned to the answers', async () => {
    const count = MARKETPLACE_ATTESTOR_ANNOTATIONS_BATCH_MAX * 2 + 5;
    const refs = Array.from({ length: count }, (_, index) => refOf(index + 1));
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations')
      .mockImplementation(async ({ order_refs }) =>
        order_refs.map((orderRef) =>
          orderRef === refs[count - 1] || orderRef === refs[0]
            ? annotation(orderRef, [{ kind: 'refunded', on: '2026-10-14' }])
            : null,
        ),
      );

    const outcomes = await CommerceAttestorApplication.fetchOutcomes([
      ...refs.map((orderRef) => ({ attestorId: attestor.pubky, orderRef })),
      { attestorId: attestor.pubky, orderRef: refs[0] as string },
    ]);

    expect(read.mock.calls.map(([params]) => params.order_refs.length)).toEqual([100, 100, 5]);
    expect(read.mock.calls.flatMap(([params]) => params.order_refs)).toEqual(refs);
    expect([...outcomes.keys()].sort()).toEqual(
      [
        reviewOutcomeKey(attestor.pubky, refs[0] as string),
        reviewOutcomeKey(attestor.pubky, refs[count - 1] as string),
      ].sort(),
    );
  });

  it('sends exactly 100 order refs in one request', async () => {
    const refs = Array.from({ length: 100 }, (_, index) => refOf(index + 1));
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations')
      .mockImplementation(async ({ order_refs }) => order_refs.map(() => null));

    await CommerceAttestorApplication.fetchOutcomes(refs.map((orderRef) => ({ attestorId: attestor.pubky, orderRef })));

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('groups the orders of each attestor into its own requests', async () => {
    const other = createAttestorTestKey();
    const read = vi
      .spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations')
      .mockImplementation(async ({ order_refs }) => order_refs.map(() => null));

    await CommerceAttestorApplication.fetchOutcomes([
      { attestorId: attestor.pubky, orderRef: refOf(1) },
      { attestorId: other.pubky, orderRef: refOf(2) },
      { attestorId: attestor.pubky, orderRef: refOf(3) },
    ]);

    expect(read.mock.calls.map(([params]) => params)).toEqual([
      { attestor_id: attestor.pubky, order_refs: [refOf(1), refOf(3)] },
      { attestor_id: other.pubky, order_refs: [refOf(2)] },
    ]);
  });

  it('shows no note for an annotation that does not verify, or one signed by another attestor', async () => {
    const other = createAttestorTestKey();
    const [a, b] = [refOf(1), refOf(2)];
    const forged = {
      ...annotation(a, [{ kind: 'returned', on: '2026-10-12' }]),
    };
    forged.record = {
      ...(forged.record as Record<string, unknown>),
      outcomes: [{ kind: 'refunded', on: '2026-10-12' }],
    };
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockResolvedValue([
      forged,
      servedAttestorAnnotation(
        attestor.pubky,
        b,
        signedAttestorAnnotation(other, b, [{ kind: 'refunded', on: '2026-10-12' }]),
      ),
    ]);

    const outcomes = await CommerceAttestorApplication.fetchOutcomes([
      { attestorId: attestor.pubky, orderRef: a },
      { attestorId: attestor.pubky, orderRef: b },
    ]);

    expect(outcomes.size).toBe(0);
  });

  it('shows no notes from an answer that is not aligned with the request', async () => {
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockResolvedValue([
      annotation(refOf(1), [{ kind: 'refunded', on: '2026-10-14' }]),
    ]);

    const outcomes = await CommerceAttestorApplication.fetchOutcomes([
      { attestorId: attestor.pubky, orderRef: refOf(1) },
      { attestorId: attestor.pubky, orderRef: refOf(2) },
    ]);

    expect(outcomes.size).toBe(0);
  });

  it('answers an empty map on a 404 without an error, and does not ask an index without the route again', async () => {
    const warn = vi.spyOn(Logger, 'warn');
    const read = vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockResolvedValue(null);
    const orders = [{ attestorId: attestor.pubky, orderRef: refOf(1) }];

    await expect(CommerceAttestorApplication.fetchOutcomes(orders)).resolves.toEqual(new Map());
    await expect(CommerceAttestorApplication.fetchOutcomes(orders)).resolves.toEqual(new Map());

    expect(read).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers an empty map when every entry is null (an attestor that has published nothing)', async () => {
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockResolvedValue([null, null]);

    const outcomes = await CommerceAttestorApplication.fetchOutcomes([
      { attestorId: attestor.pubky, orderRef: refOf(1) },
      { attestorId: attestor.pubky, orderRef: refOf(2) },
    ]);

    expect(outcomes.size).toBe(0);
  });

  it('loses only the failed request: the other chunks still show their notes', async () => {
    const count = MARKETPLACE_ATTESTOR_ANNOTATIONS_BATCH_MAX + 1;
    const refs = Array.from({ length: count }, (_, index) => refOf(index + 1));
    vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations').mockImplementation(async ({ order_refs }) => {
      if (order_refs.length === 1) throw new Error('offline');
      return order_refs.map((orderRef) => annotation(orderRef, [{ kind: 'returned', on: '2026-10-12' }]));
    });

    const outcomes = await CommerceAttestorApplication.fetchOutcomes(
      refs.map((orderRef) => ({ attestorId: attestor.pubky, orderRef })),
    );

    expect(outcomes.size).toBe(MARKETPLACE_ATTESTOR_ANNOTATIONS_BATCH_MAX);
    expect(outcomes.has(reviewOutcomeKey(attestor.pubky, refs[count - 1] as string))).toBe(false);
  });

  it('asks nothing for no orders', async () => {
    const read = vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations');

    await expect(CommerceAttestorApplication.fetchOutcomes([])).resolves.toEqual(new Map());

    expect(read).not.toHaveBeenCalled();
  });
});

describe('CommerceAttestorApplication in a store', () => {
  beforeEach(() => {
    CommerceAttestorApplication.resetSession();
    trust(attestor);
    setStoreSeller('y'.repeat(52));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setStoreSeller(undefined);
  });

  it('reads no attestor profile or annotation, and answers nothing', async () => {
    const profile = vi.spyOn(NexusMarketplaceService, 'fetchAttestorProfile');
    const annotations = vi.spyOn(NexusMarketplaceService, 'fetchAttestorAnnotations');

    await CommerceAttestorApplication.loadKeyWindows();
    await expect(
      CommerceAttestorApplication.fetchOutcomes([{ attestorId: attestor.pubky, orderRef: refOf(1) }]),
    ).resolves.toEqual(new Map());

    expect(profile).not.toHaveBeenCalled();
    expect(annotations).not.toHaveBeenCalled();
  });
});
