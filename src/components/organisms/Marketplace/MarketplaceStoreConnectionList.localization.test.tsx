import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { useStoreConnections } from '@/hooks/useStoreConnections/useStoreConnections';
import { connectionHealth } from '@/libs/commerce/connectors';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import { MarketplaceStoreConnectionList } from './MarketplaceStoreConnectionList';

vi.unmock('next-intl');
vi.mock('@/config/commerce', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/commerce')>()),
  getCommerceAdapterMode: () => 'transaction-service',
}));
vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (read: (state: { currentUserPubky: string }) => unknown) => read({ currentUserPubky: 's'.repeat(52) }),
}));
vi.mock('@/controllers/connectors/connectors', () => ({
  ConnectorsController: {
    fetchConnections: async () => connections,
    fetchAlerts: async () => [],
  },
}));

const connection = (id: string, overrides: Record<string, unknown> = {}) =>
  connectionFixture({ id, domain: id + '.example', ...overrides });
const connections = [
  connection('ready'),
  connection('draft', { status: 'draft' }),
  connection('permissions', {
    status: 'needs_attention',
    missingScopes: ['write_orders', 'Vendor.scope-X'],
    pushes: { quarantined: 1 },
  }),
  connection('blocked', { pushes: { quarantined: 2 } }),
  connection('keys', { status: 'error', lastError: { message: 'credentials_rejected' } }),
  connection('updates', {
    provider: 'shopify',
    status: 'error',
    lastError: { message: 'webhook_registration_failed' },
  }),
  connection('other', { status: 'error', lastError: { message: 'opaque-service-detail' } }),
];
const removed = connection('removed');

function ConnectionList() {
  const { rows } = useStoreConnections();
  return (
    <MarketplaceStoreConnectionList
      rows={[...rows, { connection: removed, health: connectionHealth(removed, { disconnectedLocally: true }) }]}
      workingId={null}
      onDisconnect={vi.fn()}
      onReplaced={vi.fn()}
      onVariantMode={vi.fn()}
    />
  );
}

it.each([
  ['en-US', 'Needs attention', '1 order needs', '2 orders need'],
  ['pt-BR', 'Precisa de atenção', '1 pedido precisa', '2 pedidos precisam'],
  ['pt-PT', 'Requer atenção', '1 encomenda requer', '2 encomendas requerem'],
  ['es', 'Requiere atención', '1 pedido requiere', '2 pedidos requieren'],
  ['tr', 'İlgilenmeniz gerekiyor', '1 siparişle', '2 siparişle'],
  ['id', 'Perlu ditinjau', '1 pesanan', '2 pesanan'],
])('shows connection states and every health reason in %s', async (locale, attention, singular, plural) => {
  const { default: messages } = await import(`../../../../messages/${locale}.json`);
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <ConnectionList />
    </NextIntlClientProvider>,
  );
  await screen.findByText('permissions.example');
  const [ready, draft, permissions, blocked, keys, updates, other, disconnected] =
    screen.getAllByTestId('store-connection');
  const badge = (card: HTMLElement) => within(card).getByTestId('store-connection-state');
  const reasons = (card: HTMLElement) => within(card).getByTestId('store-connection-reasons');
  expect(badge(permissions)).toHaveTextContent(attention);
  expect(reasons(permissions)).toHaveTextContent(singular);
  expect(reasons(blocked)).toHaveTextContent(plural);
  const text = messages.StoreConnectionHealth;
  expect(badge(ready)).toHaveTextContent(text.connected);
  expect(badge(draft)).toHaveTextContent(text.connecting);
  expect(badge(disconnected)).toHaveTextContent(text.disconnected);
  expect(within(ready).queryByTestId('store-connection-reasons')).toBeNull();
  expect(reasons(permissions)).toHaveTextContent(
    text.missingScopes.replace('{scopes}', 'write_orders, Vendor.scope-X'),
  );
  expect(reasons(keys)).toHaveTextContent(text.rejectedKeys.replace('{store}', 'WooCommerce'));
  expect(reasons(updates)).toHaveTextContent(text.webhookFailed.replace('{store}', 'Shopify'));
  expect(reasons(other)).toHaveTextContent(text.problem.replace('{store}', 'WooCommerce'));
  expect(reasons(other)).not.toHaveTextContent('opaque-service-detail');
});
