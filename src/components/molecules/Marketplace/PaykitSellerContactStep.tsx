'use client';

import { useTranslations } from 'next-intl';
import { QRCodeSVG } from 'qrcode.react';
import { Button, ButtonVariant } from '@/atoms/Button/Button';
import { Typography } from '@/atoms/Typography/Typography';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard/useCopyToClipboard';
import { bitkitContactDeeplink } from '@/libs/navigation/bitkit-contact-deeplink';
import { withPubkyPrefix } from '@/libs/utils/utils';
import { QR_HOVER_OPACITY } from '@/molecules/QrCodeSlot/QrCodeSlot';

/** Exported for tests (they advance fake timers by this exact duration). */
export const PAYKIT_AWAITING_STALL_AFTER_MS = 60 * 1000;

export const PAYKIT_STALL_PROMPT_COPY =
  'This purchase is still pending. Check Bitkit, or cancel this checkout to try again.';

export type PaykitSellerContactStepProps = {
  sellerPubky: string;
  stalled?: boolean;
};

/**
 * Add-contact handoff for a Paykit checkout, mirroring pubky-app's Pay to Unlock flow:
 * desktop (`lg` and up) shows a click-to-copy QR encoding `pubky<z32>`; below `lg` shows
 * an Open in Bitkit button linking to `bitkit://contact?pubky=...`.
 */
export function PaykitSellerContactStep({ sellerPubky, stalled = false }: PaykitSellerContactStepProps) {
  const ui = useTranslations('PaykitSellerContactStep');
  const { copyToClipboard } = useCopyToClipboard({ kind: 'pubky' });
  const contactPubky = withPubkyPrefix(sellerPubky);
  if (!contactPubky) return null;

  return (
    <div
      className="flex w-full flex-col gap-4 rounded-md border border-dashed border-input p-4 lg:flex-row lg:items-center lg:gap-6"
      data-testid="paykit-seller-contact"
      data-cy="paykit-seller-contact"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <Typography as="p" className="text-sm text-secondary-foreground">
          <span className="hidden lg:inline">{ui('scanToAdd')}</span>
          <span className="lg:hidden">{ui('addContact')}</span>
        </Typography>
        {/* A phone cannot scan its own screen, so mobile hands the same pubky over by deeplink. */}
        <Button
          asChild
          variant={ButtonVariant.DEFAULT}
          size="lg"
          className="w-full lg:hidden"
          data-testid="paykit-bitkit-link"
          data-cy="paykit-bitkit-link"
        >
          <a href={bitkitContactDeeplink(contactPubky)}>{ui('openInBitkit')}</a>
        </Button>
        {stalled && (
          <Typography
            as="p"
            role="status"
            className="text-sm text-muted-foreground"
            data-testid="paykit-awaiting-stalled"
            data-cy="paykit-awaiting-stalled"
          >
            {ui('stalled')}
          </Typography>
        )}
      </div>

      {/* Same affordance as the session-upgrade QR: a wallet on a device without a camera needs the value itself. */}
      <Button
        overrideDefaults
        type="button"
        onClick={() => void copyToClipboard(contactPubky)}
        aria-label={ui('copySellerPubky')}
        data-testid="paykit-handshake-qr"
        data-cy="paykit-handshake-qr"
        className="group hidden shrink-0 cursor-pointer self-center rounded-md bg-white p-2 lg:block"
      >
        <QRCodeSVG value={contactPubky} size={112} className={QR_HOVER_OPACITY} />
      </Button>
    </div>
  );
}
