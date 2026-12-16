'use client';

import { Check, Copy, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import type { BuyerPaykitWalletState } from '@/hooks/useBuyerPaykitWallet/useBuyerPaykitWallet';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard/useCopyToClipboard';
import { bitcoinWalletUnsupportedBody } from '@/libs/commerce/paykit-wallet';
import { BitkitDownloads } from '@/molecules/BitkitDownloads/BitkitDownloads';

type MarketplaceBuyerBitkitConnectDialogProps = {
  open: boolean;
  buyerPubky: string;
  state: BuyerPaykitWalletState;
  canPayWithPaypal: boolean;
  onOpenChange: (open: boolean) => void;
  onRecheck: () => void;
};

/** Buyer identity setup happens in Bitkit; this dialog verifies that account's payment receiver. */
export function MarketplaceBuyerBitkitConnectDialog({
  open,
  buyerPubky,
  state,
  canPayWithPaypal,
  onOpenChange,
  onRecheck,
}: MarketplaceBuyerBitkitConnectDialogProps) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceBuyerBitkitConnectDialog');
  const { copyToClipboard } = useCopyToClipboard({ kind: 'pubky' });
  const connected = state === 'payable';
  const unsupported = state === 'unsupported';
  const checking = state === 'checking';
  const unverified = state === 'unknown' || state === 'unverified';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full sm:max-w-lg" aria-describedby="buyer-bitkit-description">
        <DialogHeader>
          <DialogTitle>{ui('connectBitkit')}</DialogTitle>
          <DialogDescription id="buyer-bitkit-description">
            {ui('useYourMarketplacePubkyInBitkitToReceive')}
          </DialogDescription>
        </DialogHeader>

        {!connected && !unsupported && (
          <>
            <BitkitDownloads compact />
            <ol className="list-decimal space-y-3 pl-5 text-sm">
              <li>{ui('openBitkitOnYourPhoneAndTapYour')}</li>
              <li>{ui('tapContinueIfPromptedThenChooseThePubky')}</li>
              <li>{ui('keepBitkitOpenToFinishConnectingThenReturn')}</li>
            </ol>
          </>
        )}

        <div className="grid min-w-0 gap-2 rounded-md border px-4 pt-2 pb-4">
          <div className="flex items-center justify-between gap-3">
            <Typography as="p" className="text-xs text-muted-foreground">
              {ui('yourPubky')}
            </Typography>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui('copyPubky')}
              onClick={() => void copyToClipboard(buyerPubky)}
            >
              <Copy aria-hidden="true" />
            </Button>
          </div>
          <Typography as="p" className="font-mono text-xs break-all" data-testid="buyer-bitkit-account">
            {buyerPubky}
          </Typography>
        </div>

        {!connected && !unsupported && (
          <Typography as="p" className="text-xs text-muted-foreground">
            {ui('isYourPubkyNotListedMakeSureThis')}
          </Typography>
        )}

        {(connected || unsupported || checking || unverified) && (
          <div role="status" aria-live="polite" className="grid gap-2 text-sm">
            {connected ? (
              <Typography as="p" className="flex items-center gap-2 text-brand">
                <Check className="size-4" aria-hidden="true" />
                {ui('bitkitIsConnectedYouCanContinueCheckout')}
              </Typography>
            ) : unsupported ? (
              <>
                <Typography as="p" className="font-medium">
                  {productText('bitcoinCheckoutDoesNotSupportBitkit26Yet')}
                </Typography>
                <Typography as="p" className="text-xs text-muted-foreground">
                  {bitcoinWalletUnsupportedBody(canPayWithPaypal)}
                </Typography>
              </>
            ) : checking ? (
              <Typography as="p" className="flex items-center gap-2 text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                {ui('checkingConnection')}
              </Typography>
            ) : (
              <Typography as="p" className="text-muted-foreground">
                {ui('couldnTCheckTheConnectionTryAgain')}
              </Typography>
            )}
          </div>
        )}

        <DialogFooter>
          {!connected && !unsupported && (
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              {ui('cancel')}
            </Button>
          )}
          {connected || unsupported ? (
            <Button type="button" onClick={() => onOpenChange(false)}>
              {connected ? ui('continueCheckout') : ui('backToCheckout')}
            </Button>
          ) : (
            <Button type="button" disabled={checking || state === 'idle'} onClick={onRecheck}>
              {ui('checkConnection')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
