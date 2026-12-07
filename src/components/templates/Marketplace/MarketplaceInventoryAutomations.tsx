'use client';

import { useState } from 'react';
import { ArrowLeft, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { type InventorySessionKind } from '@/application/commerce/inventory-automations';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Input } from '@/atoms/Input/Input';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useMarketplaceInventoryAutomations } from '@/hooks/useMarketplaceInventoryAutomations/useMarketplaceInventoryAutomations';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceInventoryGrantBanner } from '@/organisms/Marketplace/MarketplaceInventoryGrantBanner';
import { MarketplaceInventoryOnceSecretDialog } from '@/organisms/Marketplace/MarketplaceInventoryOnceSecretDialog';
import { MarketplaceInventoryRevokeDialog } from '@/organisms/Marketplace/MarketplaceInventoryRevokeDialog';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionRequiredCard } from '@/organisms/Marketplace/MarketplaceSessionRequiredCard';

export function MarketplaceInventoryAutomations() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceInventoryAutomations');
  const board = useMarketplaceInventoryAutomations();
  const [url, setUrl] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; kind: InventorySessionKind } | null>(null);
  const sessions = board.load.status === 'ready' ? board.load.sessions : [];
  const webhooks = board.load.status === 'ready' || board.load.status === 'empty' ? board.load.webhooks : [];

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28 lg:pb-16">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <Link
          href={MARKETPLACE_ROUTES.INVENTORY}
          overrideDefaults
          className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          {ui('inventory')}
        </Link>
        <div>
          <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
            {ui('automations')}
          </Heading>
          <Typography as="p" className="mt-3 max-w-2xl text-muted-foreground">
            {ui('sessionsAndWebhookEndpointsForThisShopSecrets')}
          </Typography>
        </div>

        <div data-surface="inventory-studio" data-testid="inventory-studio">
          {board.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : board.load.status === 'durable-unavailable' ? (
            <Card className="rounded-md p-0">
              <CardContent className="p-6">
                <Typography as="p" className="font-semibold">
                  {ui('inventoryStudioRequiresTheDurableTransactionService')}
                </Typography>
              </CardContent>
            </Card>
          ) : board.load.status === 'unauthenticated' ? (
            <Card className="rounded-md p-0">
              <CardContent className="p-6">
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('signInToManageAutomations')}
                </Typography>
              </CardContent>
            </Card>
          ) : board.load.status === 'session-required' ? (
            <MarketplaceSessionRequiredCard onConnected={() => void board.refresh()} />
          ) : board.load.status === 'grant-needed' ? (
            <MarketplaceInventoryGrantBanner onConnected={() => void board.refresh()} />
          ) : board.load.status === 'error' ? (
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-6">
              <Heading level={3} size="md">
                {ui('automationsCouldNotBeLoaded')}
              </Heading>
              <Typography as="p" className="mt-2 text-muted-foreground">
                {board.load.message}
              </Typography>
            </div>
          ) : (
            <div className="flex flex-col gap-8">
              {board.message && (
                <Typography as="p" role="status" className="text-sm text-muted-foreground">
                  {board.message}
                </Typography>
              )}

              <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg [.light_&]:shadow-none">
                <Heading level={2} size="md" className="mb-3">
                  {ui('sessions')}
                </Heading>
                <SettingsSectionContent>
                  {sessions.length === 0 ? (
                    <Card className="rounded-md p-0">
                      <CardContent className="p-6">
                        <Typography as="p" className="text-sm text-muted-foreground">
                          {ui('noSessionsAreListedYet')}
                        </Typography>
                      </CardContent>
                    </Card>
                  ) : (
                    <Card className="rounded-md p-0">
                      <CardContent className="overflow-x-auto p-6">
                        <table className="w-full min-w-[48rem] text-left text-sm">
                          <thead>
                            <tr className="border-b border-border text-muted-foreground">
                              <th className="p-3 font-medium">{ui('kind')}</th>
                              <th className="p-3 font-medium">{ui('label')}</th>
                              <th className="p-3 font-medium">{ui('issued')}</th>
                              <th className="p-3 font-medium">{ui('expires')}</th>
                              <th className="p-3 font-medium">{ui('lastUsed')}</th>
                              <th className="p-3 font-medium">{ui('actions')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {sessions.map((session) => (
                              <tr key={session.id} className="border-b border-border last:border-0">
                                <td className="p-3">{session.kindLabel}</td>
                                <td className="p-3">{session.label}</td>
                                <td className="p-3">{session.createdAt || '—'}</td>
                                <td className="p-3">{session.expiresAt || '—'}</td>
                                <td className="p-3">{session.lastUsedAt ?? '—'}</td>
                                <td className="p-3">
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    className="rounded-full"
                                    disabled={board.pendingId === session.id}
                                    onClick={() => setRevokeTarget({ id: session.id, kind: session.kind })}
                                  >
                                    <KeyRound className="size-4" />
                                    {ui('revoke')}
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </CardContent>
                    </Card>
                  )}
                </SettingsSectionContent>
              </section>

              <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg [.light_&]:shadow-none">
                <Heading level={2} size="md" className="mb-3">
                  {ui('webhooks')}
                </Heading>
                <Typography as="p" className="mb-4 text-sm text-muted-foreground">
                  {productText('deliveryStatusIsNotListedUseTheEventsFeed')}
                </Typography>
                <SettingsSectionContent>
                  <form
                    className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void board.addWebhook(url.trim());
                    }}
                  >
                    <div className="flex-1">
                      <Input
                        theme="dashed"
                        type="url"
                        value={url}
                        onChange={(event) => setUrl(event.target.value)}
                        aria-label={ui('webhookUrl')}
                        placeholder="https://"
                      />
                      <Typography as="p" className="mt-1 text-xs text-muted-foreground">
                        {productText('useAnHttpsUrlOnAPublicHost')}
                      </Typography>
                    </div>
                    <Button type="submit" className="rounded-full" disabled={board.pendingId === 'add-webhook'}>
                      <Plus className="size-4" />
                      {ui('addWebhook')}
                    </Button>
                  </form>
                  {webhooks.length === 0 ? (
                    <Card className="rounded-md p-0">
                      <CardContent className="p-6">
                        <Typography as="p" className="text-sm text-muted-foreground">
                          {ui('noWebhookEndpointsSavedOnThisDevice')}
                        </Typography>
                      </CardContent>
                    </Card>
                  ) : (
                    <Card className="rounded-md p-0">
                      <CardContent className="overflow-x-auto p-6">
                        <table className="w-full min-w-[36rem] text-left text-sm">
                          <thead>
                            <tr className="border-b border-border text-muted-foreground">
                              <th className="p-3 font-medium">URL</th>
                              <th className="p-3 font-medium">{ui('added')}</th>
                              <th className="p-3 font-medium">{ui('actions')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {webhooks.map((webhook) => (
                              <tr key={webhook.id} className="border-b border-border last:border-0">
                                <td className="p-3 font-mono text-xs">{webhook.url}</td>
                                <td className="p-3">{new Date(webhook.createdAt).toISOString()}</td>
                                <td className="p-3">
                                  <div className="flex flex-wrap gap-2">
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      className="rounded-full"
                                      disabled={board.pendingId === webhook.id}
                                      onClick={() => void board.rotateWebhook(webhook.id)}
                                    >
                                      <RefreshCw className="size-4" />
                                      {ui('rotate')}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="rounded-full"
                                      disabled={board.pendingId === webhook.id}
                                      onClick={() => void board.deleteWebhook(webhook.id)}
                                    >
                                      <Trash2 className="size-4" />
                                      {ui('delete')}
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </CardContent>
                    </Card>
                  )}
                </SettingsSectionContent>
              </section>
            </div>
          )}
        </div>
      </Container>

      <MarketplaceInventoryOnceSecretDialog
        open={board.secret !== null}
        secret={board.secret?.secret ?? ''}
        message={board.secret?.message}
        onClose={board.dismissSecret}
      />
      <MarketplaceInventoryRevokeDialog
        open={revokeTarget !== null}
        pending={revokeTarget !== null && board.pendingId === revokeTarget.id}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (!revokeTarget) return;
          const target = revokeTarget;
          setRevokeTarget(null);
          void board.revoke(target.id, target.kind);
        }}
      />
    </MarketplaceContentLayout>
  );
}
