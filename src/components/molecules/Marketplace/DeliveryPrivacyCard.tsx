'use client';

import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SellerDeliveryKeyStatus } from '@/application/commerce/delivery-keys';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import { formatDeliveryKeyFingerprint } from '@/libs/commerce/delivery-envelope';

export type DeliveryPrivacyCardProps = {
  status: SellerDeliveryKeyStatus | null;
  isWorking: boolean;
  loadFailed: boolean;
  onCreate: () => Promise<boolean>;
  onPublish: () => Promise<boolean>;
};

const CUSTODY_COPY =
  'The key is created in this browser and its private half stays on this device. Buyers encrypt their delivery ' +
  'address to it, and only this device can open it: the marketplace service never can. If you lose this device or ' +
  "clear this browser's site data, addresses already sent to you cannot be opened, and you would ask the buyer to " +
  'send it again.';

/** Get Paid, Delivery privacy: create, publish and rotate the seller's delivery key. */
export function DeliveryPrivacyCard({ status, isWorking, loadFailed, onCreate, onPublish }: DeliveryPrivacyCardProps) {
  const ui = useTranslations('DeliveryPrivacyCard');
  const [confirming, setConfirming] = useState(false);
  const local = status?.local ?? null;
  const published = status?.publication === 'matches';
  const rotating = local !== null;

  const confirm = async () => {
    const created = await onCreate();
    if (created) setConfirming(false);
  };

  return (
    <Card className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-4 p-6">
        <div>
          <div className="flex items-center gap-2">
            <Typography as="h2" className="text-xl font-semibold">
              {ui('deliveryPrivacy')}
            </Typography>
            {published && <Badge variant="secondary">{ui('published')}</Badge>}
            {local && !published && <Badge variant="secondary">{ui('notPublished')}</Badge>}
          </div>
          <Typography as="p" className="mt-1 text-sm text-muted-foreground">
            {ui('buyersEncryptTheirDeliveryAddressToYourDelivery')}
          </Typography>
        </div>

        {loadFailed && (
          <Typography as="p" role="alert" className="text-sm text-destructive">
            {ui('couldNotReadYourDeliveryKeyStatusCheck')}
          </Typography>
        )}

        {local ? (
          <div className="grid gap-1 text-sm">
            <Typography as="p" className="font-medium">
              {ui('keyFingerprintPublicSafeToShare')}
            </Typography>
            <Typography as="p" className="font-mono break-all" data-testid="delivery-key-fingerprint">
              {formatDeliveryKeyFingerprint(local.keyId)}
            </Typography>
            <Typography as="p" className="text-muted-foreground">
              {ui('created')} {new Date(local.createdAt).toLocaleDateString()} {ui('onThisDevice')}
            </Typography>
            {status?.publication === 'different' && (
              <Typography as="p" className="text-muted-foreground">
                {ui('yourHomeserverPublishesADifferentKeyPublishThis')}
              </Typography>
            )}
          </div>
        ) : status?.publication === 'different' ? (
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('aDeliveryKeyIsPublishedForYourPubky')}
          </Typography>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {local && !published && (
            <Button className="rounded-full" disabled={isWorking} onClick={() => void onPublish()}>
              {ui('publishKey')}
            </Button>
          )}
          <Button
            className="rounded-full"
            variant={local && !published ? 'secondary' : 'default'}
            disabled={isWorking || status === null}
            onClick={() => setConfirming(true)}
          >
            <KeyRound className="size-4" />
            {rotating ? ui('rotateKey') : ui('createDeliveryKey')}
          </Button>
        </div>
      </CardContent>

      <Dialog open={confirming} onOpenChange={(open) => !isWorking && setConfirming(open)}>
        <DialogContent hiddenTitle={rotating ? 'Rotate delivery key' : 'Create delivery key'}>
          <DialogHeader>
            <DialogTitle>{rotating ? ui('rotateYourDeliveryKey') : ui('createYourDeliveryKey')}</DialogTitle>
            <DialogDescription>{CUSTODY_COPY}</DialogDescription>
          </DialogHeader>
          {rotating && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('newOrdersUseTheNewKeyThisDevice')}
            </Typography>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={isWorking} onClick={() => setConfirming(false)}>
              {ui('cancel')}
            </Button>
            <Button disabled={isWorking} onClick={() => void confirm()}>
              {rotating ? ui('rotateKey') : ui('createKey')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
