'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Bitcoin,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  HandCoins,
  LoaderCircle,
  RefreshCw,
  Save,
} from 'lucide-react';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/atoms/Collapsible/Collapsible';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Heading } from '@/atoms/Heading/Heading';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Switch } from '@/atoms/Switch/Switch';
import { Typography } from '@/atoms/Typography/Typography';
import { getPaykitServerApi } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useGrantSigner } from '@/hooks/useGrantSigner/useGrantSigner';
import { useMarketplaceSellerPaymentConfig } from '@/hooks/useMarketplaceSellerPaymentConfig/useMarketplaceSellerPaymentConfig';
import { useUsdtPaymentsCapability } from '@/hooks/useUsdtPaymentsCapability/useUsdtPaymentsCapability';
import { Tether } from '@/icons';
import { isValidPaypalMerchantEmail, type SellerPaymentConfigOwnView } from '@/libs/commerce/payment-methods';
import { deriveUsdtSellerReadiness } from '@/libs/commerce/usdt-seller-setup';
import { truncateMiddle } from '@/libs/utils/utils';
import { BitkitDownloads } from '@/molecules/BitkitDownloads/BitkitDownloads';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceSessionConnectDialog } from '@/organisms/Marketplace/MarketplaceSessionConnectDialog';
import { MarketplaceUsdtSellerSetup } from '@/organisms/Marketplace/MarketplaceUsdtSellerSetup';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  BITCOIN_TOGGLE_BLOCKER_COPY,
  canOfferBitkitSetup,
  deriveBitcoinStatus,
  deriveBitcoinToggleBlocker,
  derivePaypalStatus,
  deriveUsdtStatus,
  PAYMENT_METHOD_STATUS_LABELS,
  type PaymentMethodStatus,
} from './MarketplaceGetPaidSettings.utils';

type MarketplaceGetPaidSettingsProps = {
  onSaved?: (config: SellerPaymentConfigOwnView) => void;
};

type PaykitSetupStatus =
  | 'idle'
  | 'error'
  | 'mismatch'
  | 'unconfirmed'
  | 'verifying'
  | 'timeout'
  | 'usdt-missing'
  /** A reconnect timed out and Paykit no longer holds the creator it held earlier: only a fresh setup can work. */
  | 'creator-gone';

/** What stays under the Bitkit step after the setup dialog closes without a connection. */
type PaykitSetupProblem = 'mismatch' | 'unconfirmed' | 'error';

/**
 * `setup` opens `/setup` (Bitcoin account, optional USDT address); `reconnect` adds a USDT address to an existing
 * account; `bitcoin-reconnect` re-approves an account Paykit already holds, which upstream `/setup` refuses.
 */
type PaykitSetupMode = 'setup' | 'reconnect' | 'bitcoin-reconnect';

const PAYKIT_SETUP_TIMEOUT_MS = 6 * 60 * 1_000;
/** paykit-server ends a setup flow this long after it starts. */
const PAYKIT_FLOW_LIFETIME_MS = 5 * 60 * 1_000;

/**
 * How a setup attempt ended. paykit-server expires a flow after five minutes and deletes a completed flow with it, so
 * a tab that was suspended while the seller approved in Bitkit polls after expiry and gets an error even though the
 * setup finished. `error` and `timeout` are therefore only claims; the service's own setup status decides.
 */
type PaykitSetupOutcome = 'finished' | 'error' | 'timeout';

/**
 * Why a first setup failed. `expired` is paykit-server's five-minute flow ending, which a fresh setup fixes; `held`
 * means Paykit already holds the creator and refuses `/setup`, which only a reconnect fixes; `unknown` is anything
 * else, including a creator-held check that could not answer (429, 503): that says nothing about the creator. Expiry
 * needs `reason: expired` or the five-minute flow lifetime having passed: a restarted Paykit loses a live flow (404),
 * and the callback cannot tell that from an expiry (410).
 */
type PaykitSetupFailure = 'expired' | 'held' | 'unknown';

/**
 * Reads the failure from the callback's `reason` (pubky/paykit-server#146) when it has one; without one, from
 * whether Paykit holds the creator and whether the flow's five-minute lifetime has passed (`flowElapsed`), since a
 * restarted Paykit loses a live flow (404) and the callback reads the same as an expiry (410). Never throws.
 */
async function classifyPaykitSetupFailure(
  reason: string | undefined,
  creator: string,
  flowElapsed: boolean,
): Promise<PaykitSetupFailure> {
  if (reason === 'expired') return 'expired';
  if (reason === 'creator_held') return 'held';
  if (reason) return 'unknown';
  try {
    if (await CommerceController.isPaykitCreatorHeld(creator)) return 'held';
    return flowElapsed ? 'expired' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function paykitKeyLabel(pubky: string | null): string {
  return pubky ? ` (${truncateMiddle(pubky, 16)})` : '';
}

/** Bitkit approved, but not for the Pubky key this Shop session is signed in with. */
function paykitMismatchMessage(pubky: string | null): string {
  return `Bitkit approved a different pubky than the one you're signed in with here${paykitKeyLabel(pubky)}. In Bitkit, switch to that pubky, then try again.`;
}

/** A setup that finished but that the service's Paykit lookup could not confirm; the seller re-checks, not re-approves. */
const PAYKIT_UNCONFIRMED_COPY = "We couldn't confirm Bitkit's approval just now. Check again in a moment.";

function paykitTimeoutMessage(pubky: string | null): string {
  return `No approval received. If you approved in Bitkit, check that Bitkit holds the pubky you're signed in with here${paykitKeyLabel(pubky)}, then try again.`;
}

/**
 * A seller who has never saved has no payment-config row. The service
 * returns null for that read. Save uses this empty start so the first
 * write can store PayPal or bitcoin. It is not used while the read is in
 * flight or has failed.
 */
const UNSAVED_SELLER_PAYMENT_CONFIG: SellerPaymentConfigOwnView = {
  bitcoinEnabled: false,
  paypalMerchantEmail: null,
  updatedAt: '',
};
const PAYPAL_EMAIL_INVALID_COPY = 'Enter a valid email address.';
const PAYKIT_RECONNECT_EXPLANATION =
  'Scan the code with Bitkit, or open this page on your phone and tap Continue with Bitkit, to share a USDT address.';
const PAYKIT_BITCOIN_RECONNECT_EXPLANATION =
  "Paykit already has a Bitkit setup for this pubky. Approve it again in Bitkit to reconnect. Bitkit gives Paykit a new Bitcoin account, which can cancel a buyer's pending Bitcoin request that has not been accepted yet.";
/** Upstream `/setup` refuses an account Paykit already holds (for example one set up for Locks); reconnect re-approves it. */
const PAYKIT_SETUP_FAILED_COPY =
  'Bitkit setup failed. If this pubky already has a Paykit setup, for example from Locks or another Shop, reconnect it instead.';
/**
 * A failed first setup that really expired: the callback says `expired`, or it gives no reason and Paykit does not
 * hold the creator. Reconnecting cannot help because Paykit has no account to reconnect.
 */
const PAYKIT_SETUP_EXPIRED_COPY =
  'The Bitkit setup request ran out of time, so nothing was set up yet. Connect Bitkit to start again, and approve it in Bitkit within 5 minutes.';
const PAYKIT_RECONNECT_FAILED_COPY = 'Reconnecting Bitkit failed. Try again.';
/**
 * Paykit held the creator when a first setup was refused, but has lost it since: `/setup/reconnect` answers 400
 * before serving its page, so the reconnect only times out, and a fresh setup is what works now.
 */
const PAYKIT_CREATOR_GONE_COPY =
  'Paykit no longer has a Bitkit setup for this pubky, so there is nothing to reconnect. Connect Bitkit to set it up again.';

function createPaykitSetupState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function StatusPill({ status, testId }: { status: PaymentMethodStatus; testId: string }) {
  const variant = status === 'connected' ? 'secondary' : status === 'needs_attention' ? 'destructive' : 'outline';
  return (
    <Badge variant={variant} role="status" data-testid={testId} className="shrink-0">
      {PAYMENT_METHOD_STATUS_LABELS[status]}
    </Badge>
  );
}

function MethodCard({
  icon: Icon,
  title,
  promise,
  status,
  statusTestId,
  headerContent,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  promise: string;
  /** Null while the status is still being read: no pill rather than a guess. */
  status: PaymentMethodStatus | null;
  statusTestId: string;
  headerContent?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-center gap-x-3">
            <Icon className="size-6 shrink-0 text-brand" />
            <Heading level={2} size="md">
              {title}
            </Heading>
            <Typography as="p" className="col-start-2 text-sm text-muted-foreground">
              {promise}
            </Typography>
          </div>
          {status && <StatusPill status={status} testId={statusTestId} />}
        </div>
        {headerContent}

        <SettingsSectionContent>{children}</SettingsSectionContent>
      </CardContent>
    </Card>
  );
}

/**
 * The seller's "How you get paid" methods: PayPal, then bitcoin. Card
 * payments are paused, so a stored card configuration is not shown and is
 * written back unchanged when another rail is saved. Bitcoin settles to the
 * seller's own claimed watch-only account. PayPal settles into the seller's
 * own account. This marketplace never receives funds on any rail.
 */
type PaymentCard = 'paypal' | 'bitcoin' | 'usdt';

export function MarketplaceGetPaidSettings({ onSaved }: MarketplaceGetPaidSettingsProps) {
  const [savingCard, setSavingCard] = useState<PaymentCard | null>(null);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const grantSigner = useGrantSigner();
  const payments = useMarketplaceSellerPaymentConfig();
  const refreshPaymentConfig = payments.refresh;
  const commitAccountClaimed = payments.commitAccountClaimed;
  const refreshOwnConfig = payments.refreshOwnConfig;
  const { status: usdtCapability, recheck: recheckUsdtCapability } = useUsdtPaymentsCapability();
  // An unreadable `/health` keeps the card, in its "can't be checked right now"
  // state, instead of hiding USDT from a seller who may have it.
  const showUsdtCard = usdtCapability === 'available' || usdtCapability === 'unreadable';
  const paykitIframeRef = useRef<HTMLIFrameElement>(null);
  const paykitSetupGenerationRef = useRef<string | null>(null);
  const paykitSetupOutcomeRef = useRef<PaykitSetupOutcome>('finished');
  /** The `reason` of the last failure callback, when paykit-server sends one. */
  const paykitSetupReasonRef = useRef<string | undefined>(undefined);
  /** When the current setup was opened, by the Shop's clock, to tell an expired flow from a lost one. */
  const paykitSetupStartedAtRef = useRef(0);
  /**
   * Whether the flow's five minutes had passed when its failure callback arrived. Measured on arrival, so a slow
   * readiness read or a later Check again cannot turn a failure that came in time into an expiry.
   */
  const paykitSetupFlowElapsedRef = useRef(false);
  const [paykitSetupOpen, setPaykitSetupOpen] = useState(false);
  const [paykitSetupUrl, setPaykitSetupUrl] = useState<string | null>(null);
  const [paykitSetupState, setPaykitSetupState] = useState<string | null>(null);
  const [paykitSetupCreator, setPaykitSetupCreator] = useState<string | null>(null);
  const [paykitSetupStatus, setPaykitSetupStatus] = useState<PaykitSetupStatus>('idle');
  const [paykitSetupMode, setPaykitSetupMode] = useState<PaykitSetupMode>('setup');
  /**
   * Paykit's own answer on whether it holds a creator: `true` after it refused a first setup as held, `false` after a
   * recheck found it gone. Kept across attempts until the page reloads, and it outranks the service's reconnect
   * history, which only records that Paykit held the seller once.
   */
  const [paykitCreatorHeld, setPaykitCreatorHeld] = useState<{ creator: string; held: boolean } | null>(null);
  const [paykitSetupProblemState, setPaykitSetupProblem] = useState<{
    problem: PaykitSetupProblem;
    pubky: string | null;
    /** The flow that failed, for an `error` problem. */
    failedMode?: PaykitSetupMode;
    /** Why a first setup failed, for an `error` problem on upstream Paykit. */
    failure?: PaykitSetupFailure;
  } | null>(null);
  const [isRetryingUsdt, setIsRetryingUsdt] = useState(false);
  const [paypalTouched, setPaypalTouched] = useState(false);

  const [railDraft, setRailDraft] = useState<{
    bitcoin: boolean | null;
    paypal: string | null;
    usdt: boolean | null;
  }>({ bitcoin: null, paypal: null, usdt: null });
  const [draftBaseline, setDraftBaseline] = useState<string | null>(null);

  function closePaykitSetup() {
    paykitSetupGenerationRef.current = null;
    setPaykitSetupOpen(false);
    setPaykitSetupUrl(null);
    setPaykitSetupState(null);
    setPaykitSetupCreator(null);
    setPaykitSetupStatus('idle');
    setPaykitSetupMode('setup');
  }

  const serverConfig =
    payments.config ?? (!payments.isLoading && !payments.loadError ? UNSAVED_SELLER_PAYMENT_CONFIG : null);
  const serverBaseline = serverConfig
    ? `${serverConfig.updatedAt}\0${serverConfig.bitcoinEnabled}\0${serverConfig.paypalMerchantEmail ?? ''}\0${serverConfig.usdtEnabled ?? ''}`
    : null;
  if (serverBaseline !== draftBaseline) {
    setDraftBaseline(serverBaseline);
    setRailDraft({ bitcoin: null, paypal: null, usdt: null });
  }

  function showSetupFailure(outcome: 'error' | 'timeout', failure?: PaykitSetupFailure) {
    setPaykitSetupStatus(outcome);
    if (outcome === 'error') {
      setPaykitSetupProblem({ problem: 'error', pubky: currentUserPubky, failedMode: paykitSetupMode, failure });
    }
  }

  /**
   * A reconnect (Bitcoin or USDT) of a creator Paykit said it held, timed out with no callback: Paykit may have lost
   * the creator since and refused the page (400). Asks again and returns `true` when it did; only a definite no leaves
   * the reconnect for a fresh setup, and a check that cannot answer keeps the reconnect.
   */
  function recheckHeldCreatorOnTimeout(state: string): boolean {
    if (
      getPaykitServerApi() !== 'upstream' ||
      !currentUserPubky ||
      paykitCreatorHeld?.creator !== currentUserPubky ||
      !paykitCreatorHeld.held
    ) {
      return false;
    }
    const creator = currentUserPubky;
    void CommerceController.isPaykitCreatorHeld(creator)
      .then(
        (held) => held,
        () => true,
      )
      .then((held) => {
        if (paykitSetupGenerationRef.current !== state) return;
        if (held) {
          showSetupFailure('timeout');
          return;
        }
        setPaykitCreatorHeld({ creator, held: false });
        setPaykitSetupStatus('creator-gone');
      });
    return true;
  }

  /**
   * Confirms a Bitcoin setup against a fresh read; an unknown answer is re-read, never re-authorized. A callback that
   * reported an error or an expiry is believed only when the service also says the account is not set up.
   */
  function confirmBitcoinSetup(state: string, outcome: PaykitSetupOutcome) {
    paykitSetupOutcomeRef.current = outcome;
    setPaykitSetupStatus('verifying');
    void refreshPaymentConfig().then((claimed) => {
      if (paykitSetupGenerationRef.current !== state) return;
      if (claimed === true) {
        commitAccountClaimed(true);
        setPaykitSetupProblem(null);
        closePaykitSetup();
        toast({ title: paykitSetupMode === 'bitcoin-reconnect' ? 'Bitkit reconnected' : 'Bitkit setup connected' });
        return;
      }
      // `false` is a definite answer. After a finished setup it means Bitkit approved a different key; after an error
      // or an expiry it means the setup really did not complete. `null` is no answer, which must not accuse the seller
      // of a wrong key or of a failed setup.
      if (claimed === false && outcome !== 'finished') {
        // A refused first setup and an expired one look the same to the iframe; tell them apart before offering a
        // fresh setup (which Paykit refuses for a creator it holds) or a reconnect (which it refuses otherwise).
        if (
          outcome === 'error' &&
          paykitSetupMode === 'setup' &&
          getPaykitServerApi() === 'upstream' &&
          currentUserPubky
        ) {
          const creator = currentUserPubky;
          void classifyPaykitSetupFailure(
            paykitSetupReasonRef.current,
            creator,
            paykitSetupFlowElapsedRef.current,
          ).then((failure) => {
            if (paykitSetupGenerationRef.current !== state) return;
            if (failure === 'held') setPaykitCreatorHeld({ creator, held: true });
            showSetupFailure('error', failure);
          });
          return;
        }
        if (outcome === 'timeout' && paykitSetupMode === 'bitcoin-reconnect' && recheckHeldCreatorOnTimeout(state)) {
          return;
        }
        showSetupFailure(outcome);
        return;
      }
      const problem = claimed === false ? 'mismatch' : 'unconfirmed';
      setPaykitSetupStatus(problem);
      setPaykitSetupProblem({ problem, pubky: currentUserPubky });
    });
  }

  /** The USDT reconnect succeeded when the service now reports the seller's USDT setup as ready. */
  function confirmUsdtSetup(state: string, outcome: PaykitSetupOutcome) {
    paykitSetupOutcomeRef.current = outcome;
    setPaykitSetupStatus('verifying');
    void refreshOwnConfig().then((next) => {
      if (paykitSetupGenerationRef.current !== state) return;
      if (next && deriveUsdtSellerReadiness(next) === 'ready') {
        closePaykitSetup();
        toast({ title: 'USDT is ready' });
        return;
      }
      if (outcome === 'finished') setPaykitSetupStatus('usdt-missing');
      else if (outcome !== 'timeout' || !recheckHeldCreatorOnTimeout(state)) showSetupFailure(outcome);
    });
  }

  /**
   * Every end of a setup attempt re-reads the service before any failure is shown. An account that was already
   * connected when the attempt ended proves nothing about this attempt, so an error there is taken as it is.
   */
  function settleSetupAttempt(state: string, outcome: PaykitSetupOutcome) {
    if (paykitSetupMode === 'reconnect') {
      confirmUsdtSetup(state, outcome);
      return;
    }
    if (outcome !== 'finished' && payments.accountClaimed === true) {
      showSetupFailure(outcome);
      return;
    }
    confirmBitcoinSetup(state, outcome);
  }
  const onSetupSettled = useEffectEvent(settleSetupAttempt);

  useEffect(() => {
    if (!paykitSetupOpen || !paykitSetupUrl || !paykitSetupState) return;
    const setupOrigin = new URL(paykitSetupUrl).origin;
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== setupOrigin ||
        event.source !== paykitIframeRef.current?.contentWindow ||
        event.data?.type !== 'paykit-setup-callback' ||
        event.data.state !== paykitSetupState
      ) {
        return;
      }
      if (event.data.error === 'identity-mismatch') {
        setPaykitSetupStatus('mismatch');
        setPaykitSetupProblem({ problem: 'mismatch', pubky: currentUserPubky });
        return;
      }
      paykitSetupReasonRef.current = typeof event.data.reason === 'string' ? event.data.reason : undefined;
      paykitSetupFlowElapsedRef.current = Date.now() - paykitSetupStartedAtRef.current >= PAYKIT_FLOW_LIFETIME_MS;
      onSetupSettled(event.data.state, event.data.error ? 'error' : 'finished');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [currentUserPubky, paykitSetupOpen, paykitSetupState, paykitSetupUrl]);

  useEffect(() => {
    if (!paykitSetupOpen || !paykitSetupUrl || !paykitSetupState || paykitSetupStatus !== 'idle') return;
    const timeout = window.setTimeout(() => onSetupSettled(paykitSetupState, 'timeout'), PAYKIT_SETUP_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [paykitSetupOpen, paykitSetupState, paykitSetupStatus, paykitSetupUrl]);

  useEffect(() => {
    if (paykitSetupOpen && (!marketplaceSession || !currentUserPubky || currentUserPubky !== paykitSetupCreator)) {
      closePaykitSetup();
    }
  }, [currentUserPubky, marketplaceSession, paykitSetupCreator, paykitSetupOpen]);

  const openPaykitSetup = (mode: PaykitSetupMode) => {
    if (!marketplaceSession || !currentUserPubky) return;
    const state = createPaykitSetupState();
    const url =
      mode === 'setup'
        ? CommerceController.getPaykitSetupUrl(window.location.href, state, currentUserPubky)
        : CommerceController.getPaykitReconnectUrl(
            window.location.href,
            state,
            currentUserPubky,
            mode === 'reconnect' ? 'USDT' : undefined,
          );
    paykitSetupGenerationRef.current = state;
    paykitSetupReasonRef.current = undefined;
    paykitSetupStartedAtRef.current = Date.now();
    paykitSetupFlowElapsedRef.current = false;
    setPaykitSetupMode(mode);
    setPaykitSetupState(state);
    setPaykitSetupUrl(url);
    setPaykitSetupCreator(currentUserPubky);
    setPaykitSetupStatus('idle');
    setPaykitSetupProblem(null);
    setPaykitSetupOpen(true);
  };

  const onSave = async (card: PaymentCard) => {
    if (!serverConfig || payments.isLoading || serverBaseline !== draftBaseline) return;
    setSavingCard(card);
    const saved = await payments.save({
      bitcoinEnabled: railDraft.bitcoin ?? serverConfig.bitcoinEnabled,
      paypalMerchantEmail: railDraft.paypal ?? serverConfig.paypalMerchantEmail ?? '',
      // The service accepts the field only while its USDT flag is on, and it
      // reports `usdt_enabled` on the own config exactly then. Sending it on
      // any other signal would make a service without it refuse the whole save,
      // PayPal and Bitcoin included. Sending the stored value keeps those saves
      // from resetting the consent.
      ...(serverConfig.usdtEnabled !== undefined ? { usdtEnabled: railDraft.usdt ?? serverConfig.usdtEnabled } : {}),
    });
    setSavingCard(null);
    if (saved) onSaved?.(saved);
  };

  const paypalValue = railDraft.paypal ?? serverConfig?.paypalMerchantEmail ?? '';
  const paypalInvalid = !isValidPaypalMerchantEmail(paypalValue);
  const showPaypalError = paypalInvalid && paypalTouched;
  const saveReady =
    Boolean(serverConfig) &&
    !payments.isLoading &&
    !payments.loadError &&
    serverBaseline === draftBaseline &&
    !paypalInvalid;

  // Each card has its own button: only the one that started the save spins,
  // and the others stay disabled while it runs.
  const saveButton = (card: PaymentCard) => (
    <Button className="w-fit rounded-full" disabled={payments.isSaving || !saveReady} onClick={() => void onSave(card)}>
      {payments.isSaving && savingCard === card ? (
        <LoaderCircle className="size-4 animate-spin" />
      ) : (
        <Save className="size-4" />
      )}
      Save changes
    </Button>
  );

  const paypalStatus = derivePaypalStatus(payments.config);
  const upstreamPaykit = getPaykitServerApi() === 'upstream';
  // What Paykit itself said about this seller since the page loaded: `true` held, `false` gone, `undefined` not asked.
  const paykitHeldPerPaykit =
    currentUserPubky !== null && paykitCreatorHeld?.creator === currentUserPubky ? paykitCreatorHeld.held : undefined;
  // `usdt_setup_action: reconnect` is the same history as Bitcoin's: Paykit saying it no longer holds the creator
  // outranks it, since `/setup/reconnect?asset=USDT` answers 400 for it. The fresh setup adds the USDT address too.
  const serviceUsdtReadiness = deriveUsdtSellerReadiness(serverConfig ?? {});
  const usdtReadiness =
    serviceUsdtReadiness === 'reconnect' && upstreamPaykit && paykitHeldPerPaykit === false
      ? 'setup'
      : serviceUsdtReadiness;
  // Upstream Paykit refuses a second initial setup for an account it holds. A connected wallet reconnects, and so
  // does a seller the service says Paykit holds (`bitcoin_setup_action`): their reconnect stopped after Paykit
  // stored the credentials, so every rail reads as not set up until it completes. Paykit saying it no longer holds the
  // creator outranks that history: `/setup/reconnect` answers 400 for it.
  const bitcoinNeedsReconnect =
    upstreamPaykit &&
    payments.accountClaimed === false &&
    payments.config?.bitcoinSetupAction === 'reconnect' &&
    paykitHeldPerPaykit !== false;
  // Before a session there is no read: the pill matches PayPal and USDT and the
  // Enable selling card is the next step. A reload keeps a known answer; with
  // none yet, nothing is claimed until the read returns.
  const bitkitRead: 'no-session' | 'checking' | 'known' | 'unknown' = canOfferBitkitSetup(payments.accountClaimed)
    ? 'known'
    : !marketplaceSession
      ? 'no-session'
      : payments.isLoading
        ? 'checking'
        : 'unknown';
  const bitcoinStatus: PaymentMethodStatus | null =
    bitkitRead === 'no-session'
      ? 'not_set_up'
      : bitkitRead === 'checking'
        ? null
        : deriveBitcoinStatus(payments.accountClaimed, bitcoinNeedsReconnect);
  // Until the first read returns there is no readiness to show; deriving it
  // from no config would fail closed to `unavailable` and flash Needs attention.
  const usdtStatus: PaymentMethodStatus | null =
    payments.isLoading && !payments.config ? null : deriveUsdtStatus(usdtReadiness);
  const usdtValue = railDraft.usdt ?? serverConfig?.usdtEnabled ?? false;
  const serverBitcoin = serverConfig?.bitcoinEnabled ?? false;
  const bitcoinValue = railDraft.bitcoin ?? serverBitcoin;
  const paykitSetupProblem =
    paykitSetupProblemState && paykitSetupProblemState.pubky === currentUserPubky
      ? paykitSetupProblemState.problem
      : null;
  const paykitCodeExpired =
    paykitSetupStatus === 'error' || paykitSetupStatus === 'timeout' || paykitSetupStatus === 'creator-gone';
  const setupFailure = paykitSetupProblem === 'error' ? paykitSetupProblemState?.failure : undefined;
  // Paykit itself said it holds the creator after a first setup failed, in this attempt or an earlier one since the page
  // loaded: only a reconnect can work.
  const paykitHoldsSellerPerPaykit = upstreamPaykit && (setupFailure === 'held' || paykitHeldPerPaykit === true);
  const step2Mode: PaykitSetupMode =
    upstreamPaykit && (payments.accountClaimed === true || bitcoinNeedsReconnect || paykitHoldsSellerPerPaykit)
      ? 'bitcoin-reconnect'
      : 'setup';
  // The service's `reconnect` is its record that Paykit once held the seller. A Paykit that no longer holds the creator
  // refuses `/setup/reconnect` before serving its page, so nothing calls back and the reconnect only expires; an expired
  // one falls back to initial setup. An `error` callback means Paykit found the creator, so it keeps the reconnect.
  // Paykit's own recheck outranks the history either way.
  const paykitHoldsSellerPerService =
    upstreamPaykit &&
    payments.accountClaimed === false &&
    paykitHeldPerPaykit !== false &&
    (payments.config?.bitcoinSetupAction === 'reconnect' || payments.config?.usdtSetupAction === 'reconnect');
  // A failed initial setup offers Reconnect Bitkit only for a seller Paykit holds: the service or Paykit says so, or the
  // wallet is already connected. Otherwise Paykit has no account to reconnect (`/setup/reconnect` answers 400). Only a
  // real expiry gets the ran-out-of-time copy and a fresh setup; any other failure says it failed and offers Retry.
  const reconnectFixesFailedSetup =
    payments.accountClaimed === true || paykitHoldsSellerPerService || paykitHoldsSellerPerPaykit;
  const setupDialogFailed = upstreamPaykit && paykitSetupStatus === 'error' && paykitSetupMode === 'setup';
  const failedSetupInDialog = setupDialogFailed && reconnectFixesFailedSetup;
  const expiredSetupInDialog =
    setupDialogFailed && !reconnectFixesFailedSetup && payments.accountClaimed === false && setupFailure === 'expired';
  const expiredSetupOnCard = upstreamPaykit && step2Mode === 'setup' && setupFailure === 'expired';
  // Only an expiry ran out of time; a failed first setup's code was refused or lost.
  const paykitCodeUnusable = (setupDialogFailed && setupFailure !== 'expired') || paykitSetupStatus === 'creator-gone';
  // The history alone may be stale, so an expired reconnect also offers a fresh setup; not when Paykit itself said it
  // holds the seller (a recheck that could not answer keeps that), since `/setup` would only be refused.
  const expiredServiceReconnectInDialog =
    paykitHoldsSellerPerService &&
    !paykitHoldsSellerPerPaykit &&
    paykitSetupMode !== 'setup' &&
    paykitSetupStatus === 'timeout';
  // Only the missing-step reason is explained here; without a session the
  // card's "Enable selling" prompt already says why the switch is off.
  const bitcoinToggleBlocker =
    marketplaceSession && !payments.isLoading && !payments.loadError && !bitcoinValue && bitcoinStatus !== 'connected'
      ? deriveBitcoinToggleBlocker(payments.accountClaimed, bitcoinNeedsReconnect)
      : null;

  // Stored rails need the marketplace session and the loaded config; the
  // bitcoin connect steps above them render outside this gate.
  const renderStoredRailBody = (children: React.ReactNode) => {
    if (!marketplaceSession) {
      return (
        <Typography as="p" className="text-sm text-muted-foreground">
          Enable selling above to set this up.
        </Typography>
      );
    }
    if (payments.isLoading) {
      return (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          Loading payment settings…
        </div>
      );
    }
    if (payments.loadError) {
      return (
        <Typography as="p" role="alert" className="text-sm text-warning-foreground">
          {payments.loadError}
        </Typography>
      );
    }
    return children;
  };

  return (
    <section aria-label="Payment methods" className="flex flex-col gap-6" data-surface="marketplace-get-paid">
      {!marketplaceSession && (
        <Card className="rounded-md p-0 shadow-lg" data-testid="enable-selling-card">
          <CardContent className="grid gap-6 p-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="grid gap-1">
              <Heading level={2} size="md">
                Enable selling
              </Heading>
              <Typography as="p" className="text-sm text-muted-foreground">
                Enable selling to save your payment methods.
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                You approve once, with the same app you signed in with.
              </Typography>
            </div>
            <MarketplaceSessionConnectDialog triggerLabel="Enable selling" intent="sell" />
          </CardContent>
        </Card>
      )}

      <MethodCard
        icon={HandCoins}
        title="PayPal"
        promise="Get paid directly to your PayPal account."
        status={paypalStatus}
        statusTestId="payment-method-status-paypal"
      >
        {renderStoredRailBody(
          <>
            <div className="grid gap-3">
              <div>
                <Label htmlFor="get-paid-paypal" className="font-medium">
                  PayPal email
                </Label>
              </div>
              <Input
                theme="dashed"
                id="get-paid-paypal"
                type="email"
                value={paypalValue}
                onChange={(event) => setRailDraft((draft) => ({ ...draft, paypal: event.target.value }))}
                placeholder="you@example.com"
                autoComplete="off"
                className="max-w-md"
                aria-label="PayPal merchant email"
                onBlur={() => setPaypalTouched(true)}
                aria-invalid={showPaypalError || undefined}
                aria-describedby={showPaypalError ? 'get-paid-paypal-error' : undefined}
              />
              {showPaypalError && (
                <Typography as="p" id="get-paid-paypal-error" role="alert" className="text-sm text-warning-foreground">
                  {PAYPAL_EMAIL_INVALID_COPY}
                </Typography>
              )}
            </div>
            {saveButton('paypal')}
          </>,
        )}
      </MethodCard>

      <MethodCard
        icon={Bitcoin}
        title="Bitcoin"
        promise="Connect your Bitkit wallet to accept bitcoin."
        status={bitcoinStatus}
        statusTestId="payment-method-status-bitcoin"
        headerContent={getPaykitServerApi() === 'upstream' ? <BitkitDownloads compact label="Get Bitkit" /> : undefined}
      >
        <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div>
            <Typography as="h3" className="text-sm font-semibold">
              {bitkitRead === 'checking' || bitkitRead === 'unknown' ? '1. Bitkit wallet' : '1. Connect Bitkit'}
            </Typography>
            {bitkitRead === 'checking' ? (
              <Typography
                as="p"
                className="flex items-center gap-2 text-sm text-muted-foreground"
                data-testid="bitkit-setup-checking"
              >
                <LoaderCircle className="size-4 animate-spin" />
                Checking Bitkit…
              </Typography>
            ) : bitkitRead === 'unknown' ? (
              <Typography
                as="p"
                id="get-paid-bitkit-unknown"
                role="status"
                className="text-sm text-warning-foreground"
                data-testid="bitkit-setup-unknown"
              >
                {BITCOIN_TOGGLE_BLOCKER_COPY['bitkit-unknown']}
              </Typography>
            ) : (
              <Typography as="p" className="text-sm text-muted-foreground">
                Approve payment setup in Bitkit to receive bitcoin.
              </Typography>
            )}
            {payments.accountClaimed === true && (
              <Typography as="p" className="mt-2 flex items-center gap-2 text-sm text-brand">
                <CheckCircle2 className="size-4" />
                Wallet connected.
              </Typography>
            )}
            {payments.accountClaimed !== true && !paykitSetupOpen && paykitSetupProblem && (
              <Typography
                as="p"
                role="alert"
                className="mt-2 text-sm text-warning-foreground"
                data-testid="paykit-setup-problem"
              >
                {paykitSetupProblem === 'mismatch'
                  ? paykitMismatchMessage(currentUserPubky)
                  : paykitSetupProblem === 'unconfirmed'
                    ? PAYKIT_UNCONFIRMED_COPY
                    : expiredSetupOnCard
                      ? PAYKIT_SETUP_EXPIRED_COPY
                      : step2Mode === 'bitcoin-reconnect'
                        ? paykitSetupProblemState?.failedMode === 'setup'
                          ? PAYKIT_SETUP_FAILED_COPY
                          : PAYKIT_RECONNECT_FAILED_COPY
                        : 'Bitkit setup failed. Try again.'}
              </Typography>
            )}
          </div>
          {bitkitRead === 'unknown' ? (
            <Button variant="secondary" className="w-fit" onClick={() => void refreshPaymentConfig()}>
              <RefreshCw className="size-4" />
              Check again
            </Button>
          ) : bitkitRead === 'checking' ? null : (
            <div className="flex flex-wrap gap-2">
              <Button
                // The step the card exists for: the main action until the wallet is connected.
                variant={payments.accountClaimed === true ? 'secondary' : 'default'}
                className="w-fit"
                disabled={!marketplaceSession || !currentUserPubky}
                onClick={() => openPaykitSetup(step2Mode)}
                data-testid="get-paid-connect-bitkit"
              >
                {step2Mode === 'bitcoin-reconnect'
                  ? 'Reconnect Bitkit'
                  : paykitSetupProblem && payments.accountClaimed !== true && !expiredSetupOnCard
                    ? 'Try again'
                    : 'Connect Bitkit'}
                <ExternalLink className="size-4" />
              </Button>
            </div>
          )}
        </div>

        <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div>
            <Typography as="label" htmlFor="get-paid-bitcoin" className="block text-sm font-semibold">
              2. Accept bitcoin
            </Typography>
            <Typography as="p" className="text-sm text-muted-foreground">
              Offer bitcoin payment option at checkout.
            </Typography>
            {(bitcoinToggleBlocker === 'bitkit' || bitcoinToggleBlocker === 'bitkit-reconnect') && (
              <Typography
                as="p"
                id="get-paid-bitcoin-blocker"
                className="mt-2 text-sm text-muted-foreground"
                data-testid="bitcoin-toggle-blocker"
              >
                {BITCOIN_TOGGLE_BLOCKER_COPY[bitcoinToggleBlocker]}{' '}
                <Button
                  variant="link"
                  className="h-auto p-0"
                  disabled={!currentUserPubky}
                  onClick={() => openPaykitSetup(step2Mode)}
                >
                  {step2Mode === 'bitcoin-reconnect' ? 'Reconnect now' : 'Connect now'}
                </Button>
              </Typography>
            )}
          </div>
          <Switch
            id="get-paid-bitcoin"
            aria-describedby={
              bitcoinToggleBlocker === 'bitkit' || bitcoinToggleBlocker === 'bitkit-reconnect'
                ? 'get-paid-bitcoin-blocker'
                : bitkitRead === 'unknown' && !bitcoinValue
                  ? 'get-paid-bitkit-unknown'
                  : undefined
            }
            checked={bitcoinValue}
            onCheckedChange={(enabled) => {
              if (enabled && bitcoinStatus !== 'connected') return;
              setRailDraft((draft) => ({ ...draft, bitcoin: enabled }));
            }}
            disabled={
              !marketplaceSession ||
              payments.isLoading ||
              Boolean(payments.loadError) ||
              (!bitcoinValue && bitcoinStatus !== 'connected')
            }
            aria-label="Accept bitcoin"
          />
        </div>

        {renderStoredRailBody(
          <>
            <Collapsible>
              <CollapsibleTrigger className="group flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
                <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                Technical details
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-3 pt-4 text-sm text-muted-foreground data-[state=closed]:hidden">
                <Typography as="p" className="text-sm text-muted-foreground">
                  Bitkit keeps your spending keys private and shares a watch-only account with Paykit to generate
                  payment addresses. Payments go directly to your wallet through private payment requests, without
                  exposing your identity secret to Shop.
                  {payments.accountClaimed !== true &&
                    (payments.accountClaimed === null
                      ? ' Your wallet status is currently unavailable.'
                      : ' Connect Bitkit to finish wallet setup.')}
                </Typography>
              </CollapsibleContent>
            </Collapsible>

            {saveButton('bitcoin')}
          </>,
        )}
      </MethodCard>

      {showUsdtCard && (
        <MethodCard
          icon={Tether}
          title="USDT"
          promise="Get paid in USDT, directly to your Bitkit wallet."
          status={usdtStatus}
          statusTestId="payment-method-status-usdt"
        >
          {renderStoredRailBody(
            <>
              <MarketplaceUsdtSellerSetup
                readiness={usdtReadiness}
                enabled={usdtValue}
                onEnabledChange={(enabled) => {
                  if (enabled && usdtReadiness !== 'ready') return;
                  setRailDraft((draft) => ({ ...draft, usdt: enabled }));
                }}
                onSetup={() => openPaykitSetup('setup')}
                onReconnect={() => openPaykitSetup('reconnect')}
                onRetry={() => {
                  setIsRetryingUsdt(true);
                  void Promise.all([refreshOwnConfig(), recheckUsdtCapability()]).finally(() =>
                    setIsRetryingUsdt(false),
                  );
                }}
                isRetrying={isRetryingUsdt}
                canOpenBitkit={Boolean(marketplaceSession && currentUserPubky)}
                signer={grantSigner}
              />
              {saveButton('usdt')}
            </>,
          )}
        </MethodCard>
      )}

      <Dialog open={paykitSetupOpen} onOpenChange={(open) => (open ? setPaykitSetupOpen(true) : closePaykitSetup())}>
        <DialogContent className="w-full max-w-lg" centered>
          <DialogHeader>
            <DialogTitle>
              {paykitSetupMode === 'reconnect'
                ? 'Add USDT in Bitkit'
                : paykitSetupMode === 'bitcoin-reconnect'
                  ? 'Reconnect Bitkit'
                  : 'Connect Bitkit'}
            </DialogTitle>
          </DialogHeader>
          {paykitSetupStatus !== 'idle' && (
            <div role="alert" className="grid gap-3 rounded-md border border-amber-500/40 p-3 text-sm">
              <Typography as="p">
                {paykitSetupStatus === 'error'
                  ? failedSetupInDialog
                    ? PAYKIT_SETUP_FAILED_COPY
                    : expiredSetupInDialog
                      ? PAYKIT_SETUP_EXPIRED_COPY
                      : paykitSetupMode === 'bitcoin-reconnect'
                        ? PAYKIT_RECONNECT_FAILED_COPY
                        : 'Bitkit setup failed. Try again.'
                  : paykitSetupStatus === 'mismatch'
                    ? paykitMismatchMessage(currentUserPubky)
                    : paykitSetupStatus === 'unconfirmed'
                      ? PAYKIT_UNCONFIRMED_COPY
                      : paykitSetupStatus === 'verifying'
                        ? paykitSetupMode === 'reconnect'
                          ? 'Confirming your USDT address…'
                          : 'Confirming your pubky…'
                        : paykitSetupStatus === 'usdt-missing'
                          ? 'Bitkit did not confirm a USDT address. Try again.'
                          : paykitSetupStatus === 'creator-gone'
                            ? PAYKIT_CREATOR_GONE_COPY
                            : paykitTimeoutMessage(currentUserPubky)}
              </Typography>
              {expiredServiceReconnectInDialog && (
                <Typography as="p">If Bitkit never showed a request, Connect Bitkit starts the setup again.</Typography>
              )}
              <div className="flex flex-wrap gap-2">
                {failedSetupInDialog && (
                  <Button
                    variant="secondary"
                    className="w-fit rounded-full"
                    onClick={() => openPaykitSetup('bitcoin-reconnect')}
                  >
                    <RefreshCw className="size-4" />
                    Reconnect Bitkit
                  </Button>
                )}
                {expiredServiceReconnectInDialog && (
                  <Button variant="secondary" className="w-fit rounded-full" onClick={() => openPaykitSetup('setup')}>
                    <RefreshCw className="size-4" />
                    Connect Bitkit
                  </Button>
                )}
                {(expiredSetupInDialog || paykitSetupStatus === 'creator-gone') && (
                  <Button variant="default" className="w-fit rounded-full" onClick={() => openPaykitSetup('setup')}>
                    <RefreshCw className="size-4" />
                    Connect Bitkit
                  </Button>
                )}
                {paykitSetupStatus === 'unconfirmed' ? (
                  <Button
                    variant="secondary"
                    className="w-fit rounded-full"
                    onClick={() => {
                      if (paykitSetupGenerationRef.current) {
                        confirmBitcoinSetup(paykitSetupGenerationRef.current, paykitSetupOutcomeRef.current);
                      }
                    }}
                  >
                    <RefreshCw className="size-4" />
                    Check again
                  </Button>
                ) : (
                  !expiredSetupInDialog &&
                  paykitSetupStatus !== 'creator-gone' && (
                    <Button
                      variant="secondary"
                      className="w-fit rounded-full"
                      // Paykit refuses `/setup` for a creator it holds, so a held seller retries the reconnect.
                      onClick={() => openPaykitSetup(failedSetupInDialog ? 'bitcoin-reconnect' : paykitSetupMode)}
                    >
                      <RefreshCw className="size-4" />
                      Retry
                    </Button>
                  )
                )}
              </div>
            </div>
          )}
          {/* Paykit has nothing to reconnect, so the reconnect instructions would contradict the alert above. */}
          {paykitSetupStatus !== 'creator-gone' && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {paykitSetupMode === 'reconnect' ? (
                PAYKIT_RECONNECT_EXPLANATION
              ) : paykitSetupMode === 'bitcoin-reconnect' ? (
                PAYKIT_BITCOIN_RECONNECT_EXPLANATION
              ) : (
                <>
                  <span className="[@media(hover:none)_and_(pointer:coarse)]:hidden">Scan the code with Bitkit</span>
                  <span className="hidden [@media(hover:none)_and_(pointer:coarse)]:inline">
                    Tap Continue with Bitkit
                  </span>
                </>
              )}
            </Typography>
          )}
          {paykitSetupUrl && paykitCodeExpired ? (
            <div
              data-testid="paykit-setup-qr-expired"
              className="flex h-40 w-full items-center justify-center rounded-md bg-muted/40 p-6 text-center text-sm text-muted-foreground"
            >
              {paykitCodeUnusable ? 'This code can no longer be used.' : 'This code expired.'}
            </div>
          ) : (
            paykitSetupUrl && (
              <iframe
                ref={paykitIframeRef}
                key={paykitSetupUrl}
                src={`${paykitSetupUrl}#embed`}
                title={
                  paykitSetupMode === 'reconnect'
                    ? 'Add USDT in Bitkit'
                    : paykitSetupMode === 'bitcoin-reconnect'
                      ? 'Reconnect Bitkit'
                      : 'Connect Bitkit'
                }
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-top-navigation-to-custom-protocols"
                allow="clipboard-write"
                referrerPolicy="no-referrer"
                className={
                  // Upstream Paykit's page is only its 192px QR panel (a 60px Bitkit button on touch screens).
                  upstreamPaykit
                    ? 'h-48 w-full [@media(hover:none)_and_(pointer:coarse)]:h-15'
                    : 'h-[40rem] w-full rounded-lg border bg-popover'
                }
              />
            )
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={closePaykitSetup}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
