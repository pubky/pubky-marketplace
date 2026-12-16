'use client';

import { useTranslations } from 'next-intl';
import { QRCodeSVG } from 'qrcode.react';
import type { MouseEvent } from 'react';
import { Button, ButtonVariant } from '@/atoms/Button/Button';
import { Typography } from '@/atoms/Typography/Typography';
import { isShopEmbedded } from '@/config/embedded';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard/useCopyToClipboard';
import { useIsTouchDevice } from '@/hooks/useIsTouchDevice/useIsTouchDevice';
import { bitkitContactDeeplink } from '@/libs/navigation/bitkit-contact-deeplink';
import { navigateTop } from '@/libs/navigation/navigate-top';
import { withPubkyPrefix } from '@/libs/utils/utils';
import { QR_HOVER_OPACITY } from '@/molecules/QrCodeSlot/QrCodeSlot';

/** Exported for tests (they advance fake timers by this exact duration). */
export const PAYKIT_AWAITING_STALL_AFTER_MS = 60 * 1000;

export const PAYKIT_STALL_PROMPT_COPY = 'This purchase is still pending. Check Bitkit.';

type PaykitSellerContactStepProps = {
  sellerPubky: string;
  stalled?: boolean;
};

/**
 * Add-contact handoff for a Paykit checkout, mirroring pubky-app's Pay to Unlock flow:
 * keeps the click-to-copy QR encoding `pubky<z32>` available at every width, and shows
 * the Open in Bitkit deeplink button on touch devices (routing through `navigateTop`
 * when embedded so iOS Safari honours the custom-scheme navigation within the tap).
 */
export function PaykitSellerContactStep({ sellerPubky, stalled = false }: PaykitSellerContactStepProps) {
  const ui = useTranslations('PaykitSellerContactStep');
  const { copyToClipboard } = useCopyToClipboard({ kind: 'pubky' });
  const isTouchDevice = useIsTouchDevice();
  const contactPubky = withPubkyPrefix(sellerPubky);
  if (!contactPubky) return null;

  const deeplink = bitkitContactDeeplink(contactPubky);

  const handleOpenInBitkit = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isShopEmbedded()) return;
    event.preventDefault();
    navigateTop(deeplink);
  };

  return (
    <div
      className="flex w-full flex-col gap-4 rounded-md border border-dashed border-input p-4 lg:flex-row lg:items-center lg:gap-6"
      data-testid="paykit-seller-contact"
      data-cy="paykit-seller-contact"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <Typography as="p" className="text-sm text-secondary-foreground">
          {isTouchDevice ? ui('addContact') : ui('scanToAdd')}
        </Typography>
        {isTouchDevice && (
          <Button
            asChild
            variant={ButtonVariant.DEFAULT}
            size="lg"
            className="w-full"
            data-testid="paykit-bitkit-link"
            data-cy="paykit-bitkit-link"
          >
            <a href={deeplink} onClick={handleOpenInBitkit}>
              {ui('openInBitkit')}
            </a>
          </Button>
        )}
        <Typography
          as="p"
          role="status"
          className={stalled ? 'text-sm text-muted-foreground' : 'sr-only'}
          data-testid="paykit-awaiting-stalled"
          data-cy="paykit-awaiting-stalled"
        >
          {stalled ? ui('stalled') : ''}
        </Typography>
      </div>

      {/* Same affordance as the session-upgrade QR: a wallet on a device without a camera needs the value itself. */}
      <Button
        overrideDefaults
        type="button"
        onClick={() => void copyToClipboard(contactPubky)}
        aria-label={ui('copySellerPubky')}
        data-testid="paykit-handshake-qr"
        data-cy="paykit-handshake-qr"
        className="group shrink-0 cursor-pointer self-center rounded-md bg-white p-2"
      >
        <QRCodeSVG value={contactPubky} size={112} className={QR_HOVER_OPACITY} />
      </Button>
    </div>
  );
}
