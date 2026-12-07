'use client';

import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';

export const REVOKE_SESSION_COPY = 'This ends the session on the service and drops the matching slot on this device.';

export function MarketplaceInventoryRevokeDialog({
  open,
  onClose,
  onConfirm,
  pending,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  pending?: boolean;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceInventoryRevokeDialog');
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
        data-testid="inventory-revoke-confirm"
      >
        <DialogHeader>
          <DialogTitle>{ui('revokeSession')}</DialogTitle>
        </DialogHeader>
        <Typography as="p" className="text-sm text-muted-foreground">
          {productText('thisEndsTheSessionOnTheServiceAndDrops')}
        </Typography>
        <DialogFooter>
          <Button variant="secondary" className="rounded-full" onClick={onClose} disabled={pending}>
            {ui('cancel')}
          </Button>
          <Button variant="destructive" className="rounded-full" onClick={onConfirm} disabled={pending}>
            <KeyRound className="size-4" />
            {ui('revoke')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
