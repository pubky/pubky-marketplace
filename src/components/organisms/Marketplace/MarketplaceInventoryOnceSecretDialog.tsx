'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Input } from '@/atoms/Input/Input';
import { Typography } from '@/atoms/Typography/Typography';
import { copyToClipboard } from '@/libs/utils/utils';

export const WEBHOOK_SECRET_COPY = 'Copy this secret now. It cannot be shown again.';

export function MarketplaceInventoryOnceSecretDialog({
  open,
  secret,
  message = WEBHOOK_SECRET_COPY,
  onClose,
}: {
  open: boolean;
  secret: string;
  message?: string;
  onClose: () => void;
}) {
  const ui = useTranslations('MarketplaceInventoryOnceSecretDialog');
  const [copied, setCopied] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="border-border bg-popover"
        data-surface="inventory-studio"
        data-testid="inventory-once-secret"
      >
        <DialogHeader>
          <DialogTitle>{ui('webhookSecret')}</DialogTitle>
        </DialogHeader>
        <Typography as="p" className="text-sm text-muted-foreground">
          {message}
        </Typography>
        <Input
          theme="dashed"
          type="password"
          readOnly
          value={secret}
          aria-label={ui('webhookSecret')}
          autoComplete="off"
        />
        <DialogFooter>
          <Button
            variant="secondary"
            className="rounded-full"
            onClick={async () => {
              await copyToClipboard({ text: secret });
              setCopied(true);
            }}
          >
            {copied ? ui('copied') : ui('copySecret')}
          </Button>
          <Button className="rounded-full" onClick={onClose}>
            {ui('done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
