'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import { useStoreClaim } from '@/hooks/useStoreClaim/useStoreClaim';
import { STORE_CLAIM_FORM_FIELDS } from '@/hooks/useStoreClaim/useStoreClaim.types';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import { copyToClipboard } from '@/libs/utils/utils';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { StoreSecureContextScreen } from '@/molecules/StoreSecureContextScreen/StoreSecureContextScreen';
import { toast } from '@/molecules/Toaster/toast';
import { AvatarWithFallback } from '@/organisms/AvatarWithFallback/AvatarWithFallback';
import { SignInContent } from '@/organisms/SignIn/SignIn';

export function StoreClaimFlow() {
  const ui = useTranslations('StoreClaim');
  const productText = useTranslations('ProductCopy');
  const flow = useStoreClaim();
  const [copied, setCopied] = useState(false);

  if (flow.insecureContext) return <StoreSecureContextScreen />;

  const claimDisabled =
    !flow.hydrated ||
    !flow.pubky ||
    !flow.validCode ||
    flow.busy ||
    flow.retryDisabled ||
    flow.notice?.refusal ||
    flow.notice?.retry === 'mint';

  const copyIdentity = async () => {
    if (!flow.pubky) return;
    try {
      await copyToClipboard({ text: flow.pubky });
      setCopied(true);
      toast({ variant: 'info', description: ui('identityCopied') });
    } catch {
      toast({ variant: 'error', description: ui('identityCopyFailed') });
    }
  };

  return (
    <main
      className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10"
      data-surface="store-claim-flow"
      data-testid="store-claim-flow"
    >
      <div>
        <Typography as="h1" size="lg" className="text-3xl font-bold">
          {ui('title')}
        </Typography>
        <Typography as="p" className="mt-2 text-muted-foreground">
          {ui('intro')}
        </Typography>
      </div>

      <div className="flex flex-col gap-6">
        <Card className="rounded-md p-0">
          <CardContent className="flex flex-col gap-4 p-6">
            <div className="sentry-block">
              <ControlledInputField
                name={STORE_CLAIM_FORM_FIELDS.CODE}
                control={flow.form.control}
                label={ui('setupCode')}
                autoComplete="off"
                spellCheck={false}
                variant="default"
                size="md"
                disabled={!flow.hydrated || flow.submitting || flow.signingOut || flow.claimed}
              />
            </div>
            <div className="text-sm text-muted-foreground">
              <Typography as="p" className="font-medium text-foreground">
                {ui('findCode')}
              </Typography>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>{ui('deploymentCode', { variable: 'STORE_CLAIM_TOKEN' })}</li>
                <li>{ui('selfHostedCode', { command: './solo claim-link' })}</li>
                <li>{ui('umbrelCode')}</li>
              </ul>
            </div>
          </CardContent>
        </Card>

        {flow.notice && (
          <div role="alert" className="rounded-md border border-border bg-muted/40 p-4">
            <Typography as="p">{flow.notice.message}</Typography>
            {flow.notice.capability && (
              <Typography as="p" className="mt-2 text-sm text-muted-foreground">
                {ui('capabilityHint')}
              </Typography>
            )}
            {flow.notice.retry && (
              <Button
                type="button"
                className="mt-4"
                variant="secondary"
                disabled={
                  !flow.pubky || flow.retryDisabled || flow.busy || (flow.notice.retry === 'claim' && !flow.validCode)
                }
                onClick={() => void (flow.notice?.retry === 'mint' ? flow.retryMint() : flow.submit())}
              >
                {ui('tryAgain')}
              </Button>
            )}
          </div>
        )}

        {flow.claimed ? (
          <Card className="rounded-md p-0">
            <CardContent className="flex flex-col gap-4 p-6" role="status">
              <Typography as="h2" className="text-xl font-semibold">
                {ui(flow.pollFinished ? 'claimedPending' : 'claimed')}
              </Typography>
              {flow.pollFinished && (
                <Button type="button" onClick={flow.continueToStudio}>
                  {ui('continue')}
                </Button>
              )}
            </CardContent>
          </Card>
        ) : flow.pubky ? (
          <Card className="rounded-md p-0">
            <CardContent className="flex flex-col gap-5 p-6">
              <div className="flex items-center gap-4">
                <AvatarWithFallback
                  avatarUrl={flow.profileImage ?? undefined}
                  name={flow.profileName ?? flow.pubky}
                  fallbackSeed={flow.pubky}
                  alt={ui('profile')}
                />
                <div className="min-w-0">
                  {flow.profileName && (
                    <Typography as="p" className="font-semibold">
                      {flow.profileName}
                    </Typography>
                  )}
                  <code className="text-sm break-all" data-testid="grouped-identity">
                    {groupPubky(flow.pubky)}
                  </code>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => void copyIdentity()}>
                  {productText(copied ? 'copied' : 'copy')}
                </Button>
              </div>
              <Typography as="p">
                {ui.rich('confirmOwner', {
                  name: flow.profileName || groupPubky(flow.pubky),
                  hasName: flow.profileName ? 'yes' : 'no',
                  pubky: groupPubky(flow.pubky),
                  identity: (chunks) => <b>{chunks}</b>,
                })}
              </Typography>
              <div className="flex flex-wrap gap-3">
                <Button type="button" disabled={claimDisabled} onClick={() => void flow.submit()}>
                  {ui(flow.busy ? 'wait' : 'title')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={flow.busy}
                  onClick={() => void flow.useDifferentIdentity()}
                >
                  {ui('switchIdentity')}
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>

      {!flow.claimed &&
        !flow.pubky &&
        (flow.restoring || flow.signingOut ? (
          <Card className="rounded-md p-0">
            <CardContent className="p-6" role="status">
              <Typography as="p" className="text-muted-foreground">
                {ui('restoring')}
              </Typography>
            </CardContent>
          </Card>
        ) : (
          <div data-testid="store-claim-sign-in">
            <SignInContent showPassport={false} />
          </div>
        ))}
    </main>
  );
}
