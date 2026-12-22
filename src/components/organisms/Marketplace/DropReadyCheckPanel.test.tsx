import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import spanish from '../../../../messages/es.json';
import { DropReadyCheckPanel } from './DropReadyCheckPanel';

vi.unmock('next-intl');
vi.mock('./MarketplaceSessionConnectDialog', () => ({ MarketplaceSessionConnectDialog: () => null }));

it.each([
  [true, spanish.DropReadyCheckPanel.approvalReady],
  [false, spanish.DropReadyCheckPanel.approveNow],
])('says in Spanish whether purchases are approved (approved: %s)', (hasSession, detail) => {
  render(
    <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
      <DropReadyCheckPanel hasSession={hasSession} hasAddress readyCheck={null} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText('Compras autorizadas')).toBeInTheDocument();
  expect(screen.getByText(detail)).toBeInTheDocument();
});
