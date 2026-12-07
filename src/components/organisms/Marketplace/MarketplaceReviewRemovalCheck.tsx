'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Link } from '@/atoms/Link/Link';
import { CommerceController } from '@/controllers/commerce/commerce';

type RemovalCheck = Awaited<ReturnType<typeof CommerceController.fetchReviewRemovalCopy>>;

export function MarketplaceReviewRemovalCheck({
  orderId,
  listingId,
  pendingRemoval,
}: {
  orderId: string;
  listingId: string;
  pendingRemoval: boolean;
}) {
  const ui = useTranslations('MarketplaceReviewRemovalCheck');
  const [check, setCheck] = useState<RemovalCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [withdrawalFailed, setWithdrawalFailed] = useState(false);

  const inspect = async (withdraw: boolean) => {
    setBusy(true);
    setWithdrawalFailed(false);
    try {
      if (withdraw && check?.kind === 'checked') {
        setWithdrawalFailed(
          !(await CommerceController.confirmReviewWithdrawal(orderId, listingId, check.reviewUpdatedAt)),
        );
      }
      setCheck(await CommerceController.fetchReviewRemovalCopy(orderId, listingId));
    } catch {
      setCheck({ kind: 'unknown' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 grid justify-items-start gap-1">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void inspect(false)}>
        {ui('checkPublicCopy')}
      </Button>
      {check?.kind === 'changed' && <p>{ui('aDifferentVersionIsPublicNowYourEarlier')}</p>}
      {check?.kind === 'unknown' && <p>{ui('couldNotCheckThePublicCopyTryAgain')}</p>}
      {check?.kind === 'checked' && (
        <>
          {check.copy === null ? (
            <p>{ui('noPublicCopyOfThisReviewWasFound')}</p>
          ) : (
            <div className="grid gap-1 break-all">
              <p>{ui('thisReviewIsStillOnYourHomeserver')}</p>
              <blockquote>{check.copy.text}</blockquote>
              <p>{ui('toRemoveItPauseEditsOnYourOther')}</p>
              <code>{check.copy.uri}</code>
              <details>
                <summary>{ui('purchaseAttestation')}</summary>
                <code>{check.copy.attestation}</code>
              </details>
              <Link href="https://github.com/pubky/pubky-drive#readme">{ui('pubkyDriveInstructions')}</Link>
            </div>
          )}
          {withdrawalFailed && <p>{ui('theMarketplaceCouldNotConfirmThisVersionS')}</p>}
          {pendingRemoval && !check.withdrawn && (
            <Button size="sm" variant="destructive-soft" disabled={busy} onClick={() => void inspect(true)}>
              {ui('withdrawThisVersionFromTheMarketplace')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
