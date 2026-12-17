'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getCommerceAdapterMode, isLocksPaykitCommerceMode, isLocksPaymentAvailable } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { MARKETPLACE_FAILURE_MESSAGES, marketplaceFailureMessage } from '@/libs/commerce/failure-messages';
import { LOCKS_REGISTRATION_GRACE_SECONDS } from '@/libs/commerce/locks-cancel-paused';
import type { LocksAdmissionView } from '@/libs/commerce/locks-lifecycle';
import { locksSubmitRefusalMessage } from '@/libs/commerce/locks-submit-refusal';
import type { CommerceDigitalLock } from '@/libs/commerce/marketplace-records';
import { getAdaptiveOrderPollIntervalMs } from '@/libs/commerce/polling';
import { isMarketplaceRevisionConflict } from '@/libs/commerce/transaction-commands';
import type { CommerceLocksCorrelationModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

/**
 * Bound for the Lock Server task poll when a registered correlation has no
 * marketplace payment window, and for each explicit resume ("Check again").
 * The task poll never runs unbounded: it stops here at the latest and the
 * user resumes it explicitly.
 */
const LOCKS_POLL_FALLBACK_BOUND_MS = 15 * 60 * 1_000;

/** A payment window is minutes to hours long; a saved window ending later than this is not trusted. */
const LOCKS_POLL_MAX_WINDOW_MS = 24 * 60 * 60 * 1_000;

/** The end of the registration grace, or null when the saved window is missing, not a date, or implausibly far away. */
function graceEndAt(windowExpiresAt: string | null | undefined): number | null {
  if (!windowExpiresAt) return null;
  const windowEnd = Date.parse(windowExpiresAt);
  if (!Number.isFinite(windowEnd) || windowEnd > Date.now() + LOCKS_POLL_MAX_WINDOW_MS) return null;
  const graceEnd = windowEnd + LOCKS_REGISTRATION_GRACE_SECONDS * 1_000;
  return Number.isNaN(new Date(graceEnd).getTime()) ? null : graceEnd;
}

export interface MarketplaceLocksDelivery {
  objectUrl: string;
  fileName: string;
  byteSize: number;
}

/**
 * The buyer's side of a real Locks/Paykit payment for one order
 * (`locks-paykit` mode).
 *
 * - `start` submits the proof bundle to the Lock Server (which requests the
 *   real Paykit invoice and privately delivers the Payment Request to the
 *   buyer's wallet) and registers the correlation with the transaction
 *   service via `payment.register_locks`, sourcing `expected_revision` from a
 *   freshly-read payment projection. A revision conflict refetches and asks
 *   the user to retry — never a blind resubmit.
 * - While the request is in flight the hook also polls the Lock Server task
 *   (`verification-task-lookups`) for the buyer-facing admission state:
 *   "Reader wallet setup needed" while the reader's Paykit wallet is set up,
 *   a stalled task past `admission_deadline_at`, or a terminal admission
 *   failure. It only reads: the bundle is never submitted again, whatever the
 *   task says (pubky/locks#72). Once the marketplace marks the payment
 *   expired it reads the task one last time, for the Lock Server's terminal
 *   reason.
 * - Payment status comes only from the order projection the surface already
 *   reloads (`useMarketplaceOrders`), passed in as `payment`; this hook adds
 *   no status poll of its own. THE CLIENT NEVER ADVANCES THE PAYMENT: the
 *   service's worker independently verifies the Locks lifecycle and confirms
 *   exactly once, including a confirmation that lands while the service holds
 *   the order past its window for a live Lock Server task. The correlation is
 *   persisted, so a reload re-reads the durable state and picks up where the
 *   buyer left off.
 * - `unlock` redeems a confirmed payment for the guarded digital content and
 *   verifies its BLAKE3 hash before offering it to the buyer.
 */
export function useMarketplaceLocksPayment({
  order,
  payment,
  digitalLock,
  isBuyer,
  onPaymentChanged,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment | null;
  digitalLock: CommerceDigitalLock | null;
  isBuyer: boolean;
  onPaymentChanged: () => void | Promise<void>;
}) {
  const ui = useTranslations('useMarketplaceLocksPayment');
  const adapterMode = getCommerceAdapterMode();
  const canReadCorrelation =
    isLocksPaykitCommerceMode(adapterMode) &&
    isBuyer &&
    payment !== null &&
    (Boolean(digitalLock) || payment.adapter === 'locks');
  const enabled = canReadCorrelation && isLocksPaymentAvailable(adapterMode);

  const [correlation, setCorrelation] = useState<CommerceLocksCorrelationModelSchema | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [delivery, setDelivery] = useState<MarketplaceLocksDelivery | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An explicit resume starts a new read window for this payment only.
  const [pollResume, setPollResume] = useState<{ paymentId: string; boundAt: number } | null>(null);
  const [admission, setAdmission] = useState<LocksAdmissionView | null>(null);
  const paymentId = payment?.id ?? null;
  const deliveryRef = useRef<MarketplaceLocksDelivery | null>(null);
  const mountedRef = useRef(true);
  const activePaymentIdRef = useRef<string | null>(paymentId);
  const unlockGenerationRef = useRef(0);

  const loadCorrelation = useCallback(async () => {
    if (!canReadCorrelation || !paymentId) {
      setCorrelation(null);
      return;
    }
    const targetPaymentId = paymentId;
    try {
      const next = (await CommerceController.getMarketplaceLocksCorrelation(targetPaymentId)) ?? null;
      if (mountedRef.current && activePaymentIdRef.current === targetPaymentId) {
        setCorrelation(next);
      }
    } catch {
      if (mountedRef.current && activePaymentIdRef.current === targetPaymentId) {
        setCorrelation(null);
      }
    }
  }, [canReadCorrelation, paymentId]);

  useEffect(() => {
    void loadCorrelation();
  }, [loadCorrelation]);

  // Bounded polling of the Lock Server task while the request is in flight.
  // It stops at the first terminal answer and never resubmits the bundle.
  useEffect(() => {
    if (!enabled || !payment || !correlation?.registered) {
      setAdmission(null);
      return;
    }
    const settled = payment.state === 'expired';
    if (!settled && payment.state !== 'awaiting_entitlement' && payment.state !== 'detected') return;
    const boundAt =
      pollResume?.paymentId === payment.id
        ? pollResume.boundAt
        : (graceEndAt(correlation.window_expires_at) ?? Date.now() + LOCKS_POLL_FALLBACK_BOUND_MS);
    let active = true;
    let timer: number | undefined;
    let reading = false;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const stopPolling = () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
    const read = async () => {
      // Serialize reads so an older pending response cannot erase a terminal result.
      if (!active || reading || isHidden()) return;
      reading = true;
      try {
        const next = await CommerceController.fetchMarketplaceLocksAdmission(payment.id);
        if (!active) return;
        setAdmission(next);
        if (next && next.kind !== 'in_flight') {
          stopPolling();
        }
      } catch {
        // The order projection stays the source of payment progress.
      } finally {
        reading = false;
      }
    };
    const onVisibilityChange = () => {
      if (!active || isHidden()) return;
      if (!settled && Date.now() > boundAt) {
        stopPolling();
        return;
      }
      void read();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (!isHidden()) {
      void read();
    }
    if (settled) {
      return stopPolling;
    }
    timer = window.setInterval(() => {
      if (!active || isHidden()) return;
      if (Date.now() > boundAt) {
        stopPolling();
        return;
      }
      void read();
    }, getAdaptiveOrderPollIntervalMs(true));
    return stopPolling;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- track primitive payment/correlation fields so polling does not restart when parent refreshes return new object identities
  }, [
    enabled,
    payment?.id,
    payment?.state,
    correlation?.id,
    correlation?.registered,
    correlation?.window_expires_at,
    pollResume,
  ]);

  useEffect(() => {
    activePaymentIdRef.current = payment?.id ?? null;
    unlockGenerationRef.current += 1;
    setIsUnlocking(false);
    setError(null);
    if (deliveryRef.current) {
      URL.revokeObjectURL(deliveryRef.current.objectUrl);
      deliveryRef.current = null;
      setDelivery(null);
    }
  }, [payment?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unlockGenerationRef.current += 1;
      if (deliveryRef.current) {
        URL.revokeObjectURL(deliveryRef.current.objectUrl);
        deliveryRef.current = null;
      }
    };
  }, []);

  const start = async (): Promise<boolean> => {
    if (!enabled || !payment || !digitalLock) return false;
    setIsStarting(true);
    setError(null);
    try {
      // Fresh read so expected_revision reflects the current aggregate, not a
      // possibly stale list render.
      const freshOrder = await CommerceController.getMarketplaceOrder(order.id);
      const freshPayment = freshOrder?.payment ?? payment;
      const response = await CommerceController.beginMarketplaceLocksPayment({
        order: freshOrder ?? order,
        payment: freshPayment,
        digitalLock,
      });
      await loadCorrelation();
      if (!response.ok) {
        if (isMarketplaceRevisionConflict(response)) {
          await onPaymentChanged();
          toast({
            variant: 'error',
            description: ui('thisPaymentChangedSinceYouLoadedItThe'),
          });
          return false;
        }
        setError(marketplaceFailureMessage(response.error.code, MARKETPLACE_FAILURE_MESSAGES.locksPayment));
        return false;
      }
      await onPaymentChanged();
      return true;
    } catch (error) {
      setError(
        locksSubmitRefusalMessage(
          error,
          'The payment request could not be created. Nothing was charged; you can retry.',
        ),
      );
      return false;
    } finally {
      setIsStarting(false);
    }
  };

  const unlock = async (): Promise<boolean> => {
    if (!enabled || !payment) return false;
    const targetPaymentId = payment.id;
    const generation = (unlockGenerationRef.current += 1);
    setIsUnlocking(true);
    setError(null);
    const isCurrent = () =>
      mountedRef.current &&
      activePaymentIdRef.current === targetPaymentId &&
      unlockGenerationRef.current === generation;
    try {
      const { bytes, contentPath } = await CommerceController.unlockMarketplaceLocksContent(targetPaymentId);
      if (!isCurrent()) return false;
      // The download link can also be opened in a tab, so the seller's bytes
      // are typed to be saved, never rendered on this origin.
      const objectUrl = URL.createObjectURL(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
      );
      if (!isCurrent()) {
        URL.revokeObjectURL(objectUrl);
        return false;
      }
      const nextDelivery: MarketplaceLocksDelivery = {
        objectUrl,
        fileName: contentPath.split('/').filter(Boolean).at(-1) ?? contentPath,
        byteSize: bytes.byteLength,
      };
      if (deliveryRef.current) URL.revokeObjectURL(deliveryRef.current.objectUrl);
      deliveryRef.current = nextDelivery;
      setDelivery(nextDelivery);
      return true;
    } catch {
      if (isCurrent()) setError('The content could not be unlocked or failed its integrity check.');
      return false;
    } finally {
      if (isCurrent()) setIsUnlocking(false);
    }
  };

  const resumePolling = () => {
    if (!enabled || !payment) return;
    setPollResume({ paymentId: payment.id, boundAt: Date.now() + LOCKS_POLL_FALLBACK_BOUND_MS });
  };

  return {
    correlation,
    isStarting,
    isUnlocking,
    delivery,
    error,
    admission,
    start,
    unlock,
    resumePolling,
  };
}
