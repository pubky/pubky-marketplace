'use client';

import { ExternalLink, KeyRound, LoaderCircle, Lock, Store } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Heading } from '@/atoms/Heading/Heading';
import { Typography } from '@/atoms/Typography/Typography';
import type { ShopifyGuideScreen } from '@/config/shopify-guide';
import type { useConnectionStatusCheck } from '@/hooks/useConnectionStatusCheck/useConnectionStatusCheck';
import type { UseConnectShopifyResult } from '@/hooks/useConnectShopify/useConnectShopify';
import {
  SHOPIFY_API_VERSION,
  SHOPIFY_DEV_DASHBOARD_URL,
  SHOPIFY_REQUIRED_SCOPES,
  shopifyAdminUrl,
} from '@/libs/commerce/connectors';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { CopyField } from '@/molecules/Marketplace/CopyField';
import { MarketplaceConnectionStatusCheck } from './MarketplaceConnectionStatusCheck';
import { ShopifyGuideFigure } from './ShopifyGuideFigure';

type MarketplaceConnectShopifyProps = {
  shopify: UseConnectShopifyResult;
  statusCheck: ReturnType<typeof useConnectionStatusCheck>;
  onCheck: () => void;
};

type GuideStepProps = {
  number: number;
  title: ReactNode;
  locked?: boolean;
  screen?: ShopifyGuideScreen;
  children: ReactNode;
};

/** One numbered step of the guide, with its picture beside it. */
function GuideStep({ number, title, locked = false, screen, children }: GuideStepProps) {
  return (
    <li
      className="grid gap-4 rounded-md border border-dashed border-border p-4 data-[locked=true]:opacity-60 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]"
      data-testid={`shopify-step-${number}`}
      data-locked={locked}
    >
      <div className="grid content-start gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-brand-foreground">
            {number}
          </span>
          <Typography as="p" className="pt-0.5 text-sm">
            {title}
          </Typography>
        </div>
        <div className="grid gap-3 text-sm text-muted-foreground md:pl-10">{children}</div>
      </div>
      {screen && <ShopifyGuideFigure screen={screen} />}
    </li>
  );
}

/**
 * The guided Shopify connection (plan section 10): the seller creates a
 * private app in their own Shopify account and connects it here. The step
 * wording is the approved merchant copy. Pictures are drawn until screenshots
 * of the Dev Dashboard replace them (`config/shopify-guide.ts`).
 */
export function MarketplaceConnectShopify({ shopify, statusCheck, onCheck }: MarketplaceConnectShopifyProps) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceConnectShopify');
  const { draft, domainForm, keysForm, credentialsSaved, isWorking } = shopify;
  const domain = draft?.domain ?? null;
  const ready = draft !== null;
  const scopes = SHOPIFY_REQUIRED_SCOPES.join(', ');

  return (
    <Card className="rounded-md p-0 shadow-lg" data-surface="store-connect-shopify" data-testid="connect-shopify">
      <CardContent className="grid gap-6 p-6">
        <div className="grid gap-2">
          <div className="flex items-center gap-3">
            <Store className="size-6 shrink-0 text-brand" aria-hidden="true" />
            <Heading level={2} size="md">
              {ui('connectYourShopifyStore')}
            </Heading>
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('untilOurShopifyAppIsApprovedYouConnect')}
          </Typography>
        </div>

        <ol className="grid list-none gap-4 p-0">
          <GuideStep
            number={1}
            title={
              <>
                <strong>{ui('enterYourStoreAddress')}</strong> {ui('forExample')}{' '}
                <code>{ui('yourStoreMyshopifyCom')}</code>
                {ui('orTheDomainYourStoreUsesWeLl')}
              </>
            }
          >
            {ready ? (
              <div className="flex flex-wrap items-center gap-3">
                <Typography as="p" className="text-sm font-semibold text-foreground" data-testid="shopify-store-domain">
                  {shopify.resolvedFrom ? `${shopify.resolvedFrom} → ${domain}` : domain}
                </Typography>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="rounded-full"
                  onClick={shopify.startOver}
                >
                  {ui('useADifferentStore')}
                </Button>
              </div>
            ) : (
              <form
                className="grid gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void shopify.createDraft();
                }}
              >
                <ControlledInputField
                  name="domain"
                  control={domainForm.control}
                  label={ui('storeAddress')}
                  placeholder={ui('yourStoreMyshopifyComOrYourDomainCom')}
                  autoComplete="off"
                />
                <Button type="submit" className="w-fit rounded-full" disabled={isWorking}>
                  {isWorking && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
                  {ui('prepareMyLinks')}
                </Button>
              </form>
            )}
          </GuideStep>

          <GuideStep
            number={2}
            screen="admin"
            title={
              <>
                <strong>{ui('openTheDevDashboard')}</strong> {ui('inShopifyAdminGoTo')}{' '}
                <strong>{ui('settingsAppsDevelopApps')}</strong>
                {ui('then')} <strong>{ui('buildAppsInDevDashboard')}</strong>.
              </>
            }
          >
            {domain ? (
              <Button asChild variant="secondary" size="sm" className="w-fit rounded-full">
                <a href={shopifyAdminUrl(domain)} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" aria-hidden="true" />
                  {ui('openShopifyAdmin')}
                </a>
              </Button>
            ) : (
              <Typography as="p">{productText('finishStep1First')}</Typography>
            )}
          </GuideStep>

          <GuideStep
            number={3}
            screen="create"
            title={
              <>
                <strong>{ui('createTheApp')}</strong> {ui('click')} <strong>{ui('createApp')}</strong>
                {ui('choose')} <strong>{ui('startFromDevDashboard')}</strong>
                {ui('andNameIt')} <strong>{ui('pubkyMarket')}</strong>.
              </>
            }
          >
            {null}
          </GuideStep>

          <GuideStep
            number={4}
            screen="configure"
            locked={!ready}
            title={
              <>
                <strong>{ui('configureIt')}</strong> {ui('inTheAppSNewVersionSet')}
              </>
            }
          >
            {draft ? (
              <div className="grid gap-3">
                {draft.urls.launch && (
                  <CopyField label={ui('appUrl')} value={draft.urls.launch} copiedMessage="App URL copied." />
                )}
                <Typography as="p">
                  <strong className="text-foreground">{ui('embedAppInShopifyAdmin')}</strong> {ui('off')}
                </Typography>
                <CopyField
                  label={ui('allowedRedirectionUrl')}
                  value={draft.urls.oauthCallback}
                  copiedMessage="Redirection URL copied."
                />
                <Typography as="p">
                  <strong className="text-foreground">{ui('useLegacyInstallFlow')}</strong> {ui('leaveTheDefault')}
                </Typography>
                <CopyField label={ui('scopes')} value={scopes} copyLabel="Copy all" copiedMessage="Scopes copied." />
                <Typography as="p">
                  <strong className="text-foreground">{ui('webhooksApiVersion')}</strong>{' '}
                  <code>{SHOPIFY_API_VERSION}</code>
                </Typography>
                <Typography as="p" data-testid="shopify-compliance-note">
                  {ui('pubkySetsUpItsStoreUpdatesItselfAfter')}
                  <code>{ui('customersDataRequest')}</code>, <code>{ui('customersRedact')}</code>,{' '}
                  <code>{ui('shopRedact')}</code>
                  {ui('areRequiredOnlyForAppsListedInThe')}
                </Typography>
                <Typography as="p">
                  {ui('thenClick')} <strong className="text-foreground">{ui('release')}</strong>.
                </Typography>
              </div>
            ) : (
              <Typography as="p">{productText('finishStep1First')}</Typography>
            )}
          </GuideStep>

          <GuideStep
            number={5}
            screen="keys"
            locked={!ready}
            title={
              <>
                <strong>{ui('copyYourKeysHere')}</strong> {ui('openTheAppS')} <strong>{ui('settings')}</strong>{' '}
                {ui('andCopyThe')} <strong>{ui('clientId')}</strong> {ui('and')} <strong>{ui('clientSecret')}</strong>{' '}
                {ui('intoTheseFieldsTheyReSentSecurelyTo')}
              </>
            }
          >
            <form
              className="grid gap-3"
              data-testid="shopify-keys-form"
              onSubmit={(event) => {
                event.preventDefault();
                void shopify.saveCredentials();
              }}
            >
              <ControlledInputField
                name="clientId"
                control={keysForm.control}
                label={ui('clientId')}
                type="password"
                autoComplete="off"
                disabled={!ready || credentialsSaved}
              />
              <ControlledInputField
                name="clientSecret"
                control={keysForm.control}
                label={ui('clientSecret')}
                type="password"
                autoComplete="off"
                disabled={!ready || credentialsSaved}
              />
              {credentialsSaved ? (
                <Typography as="p" className="flex items-center gap-2 text-foreground" role="status">
                  <Lock className="size-4 text-brand" aria-hidden="true" />
                  {ui('keysSavedAndStoredEncrypted')}
                </Typography>
              ) : (
                <Button type="submit" className="w-fit rounded-full" disabled={!ready || isWorking}>
                  {isWorking ? (
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <KeyRound className="size-4" aria-hidden="true" />
                  )}
                  {ui('save')}
                </Button>
              )}
            </form>
          </GuideStep>

          <GuideStep
            number={6}
            screen="install"
            locked={!credentialsSaved}
            title={
              <>
                <strong>{ui('installOnYourStore')}</strong> {ui('click')} <strong>{ui('installInShopify')}</strong>{' '}
                {ui('toOpenTheDevDashboardClick')} <strong>{ui('pubkyMarket')}</strong> {ui('under')}{' '}
                <strong>{ui('apps')}</strong>
                {ui('thenClick2')} <strong>{ui('testApp')}</strong> {ui('inThe')} <strong>{ui('installs')}</strong>{' '}
                {ui('cardChooseYourStoreAndApproveThePermissions')}
              </>
            }
          >
            {credentialsSaved ? (
              <Button asChild className="w-fit rounded-full">
                <a href={SHOPIFY_DEV_DASHBOARD_URL} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" aria-hidden="true" />
                  {ui('installInShopify')}
                </a>
              </Button>
            ) : (
              <Button type="button" className="w-fit rounded-full" disabled>
                <ExternalLink className="size-4" aria-hidden="true" />
                {ui('installInShopify')}
              </Button>
            )}
            {credentialsSaved && (
              <Typography as="p" data-testid="shopify-install-path">
                {ui('shopifyGivesNoLinkStraightToTheApp')}{' '}
                <strong className="text-foreground">{ui('pubkyMarket')}</strong> {ui('under')}{' '}
                <strong className="text-foreground">{ui('apps')}</strong> {ui('inTheLeftMenuNotTheDashboardS')}{' '}
                <strong className="text-foreground">{ui('testApp')}</strong> {ui('inThe')}{' '}
                <strong className="text-foreground">{ui('installs')}</strong>{' '}
                {ui('cardAndChooseYourStoreShopifyOpensIts')}
              </Typography>
            )}
          </GuideStep>

          <GuideStep
            number={7}
            screen="done"
            locked={!credentialsSaved}
            title={
              <>
                <strong>{ui('done')}</strong> {ui('weCheckTheConnectionAndShowYourStore')}
              </>
            }
          >
            {draft && credentialsSaved ? (
              <MarketplaceConnectionStatusCheck
                phase={statusCheck.phase}
                result={statusCheck.result}
                onCheck={onCheck}
                storeLabel="Shopify"
              />
            ) : (
              <Typography as="p">{ui('saveYourKeysAndInstallTheAppFirst')}</Typography>
            )}
          </GuideStep>
        </ol>

        <Typography as="p" className="text-sm text-muted-foreground" data-testid="shopify-why-extra-steps">
          <strong className="text-foreground">{ui('whyTheExtraSteps')}</strong> {ui('ourOneClickShopifyAppIsInShopify')}
        </Typography>
      </CardContent>
    </Card>
  );
}
