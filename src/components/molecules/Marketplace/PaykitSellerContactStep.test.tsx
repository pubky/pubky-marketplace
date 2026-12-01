import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAYKIT_STALL_PROMPT_COPY, PaykitSellerContactStep } from './PaykitSellerContactStep';

const mocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/libs/utils/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/utils/utils')>();
  return { ...actual, copyToClipboard: (args: { text: string }) => mocks.copyToClipboard(args) };
});

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: (args: unknown) => mocks.toast(args),
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }: { value: string; size: number }) => (
    <div data-testid="qr-code" data-value={value} data-size={size} />
  ),
}));

const SELLER_PUBKY = 's'.repeat(52);
const PREFIXED_SELLER_PUBKY = `pubky${SELLER_PUBKY}`;

describe('PaykitSellerContactStep', () => {
  beforeEach(() => {
    mocks.copyToClipboard.mockReset();
    mocks.toast.mockReset();
  });

  it('renders desktop QR and mobile Open in Bitkit link with the prefixed seller pubky', () => {
    const { rerender } = render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    expect(screen.getByText('If this seller is not in your Bitkit contacts, scan this code to add them.')).toHaveClass(
      'hidden',
      'lg:inline',
    );
    expect(screen.getByText('If this seller is not in your Bitkit contacts, add them.')).toHaveClass('lg:hidden');

    const qrButton = screen.getByRole('button', { name: 'Copy seller pubky' });
    expect(qrButton).toHaveAttribute('data-testid', 'paykit-handshake-qr');
    expect(qrButton).toHaveAttribute('data-cy', 'paykit-handshake-qr');
    expect(qrButton).toHaveClass('hidden', 'lg:block');
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', PREFIXED_SELLER_PUBKY);
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-size', '112');

    const link = screen.getByRole('link', { name: 'Open in Bitkit' });
    expect(link).toHaveAttribute('data-testid', 'paykit-bitkit-link');
    expect(link).toHaveAttribute('data-cy', 'paykit-bitkit-link');
    expect(link).toHaveClass('lg:hidden');
    expect(link).toHaveAttribute('href', `bitkit://contact?pubky=${PREFIXED_SELLER_PUBKY}`);

    rerender(<PaykitSellerContactStep sellerPubky={PREFIXED_SELLER_PUBKY} />);
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', PREFIXED_SELLER_PUBKY);
    expect(screen.getByRole('link', { name: 'Open in Bitkit' })).toHaveAttribute(
      'href',
      `bitkit://contact?pubky=${PREFIXED_SELLER_PUBKY}`,
    );
  });

  it('copies the prefixed seller pubky and shows a toast when the QR is clicked', async () => {
    mocks.copyToClipboard.mockResolvedValue(undefined);
    render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy seller pubky' }));

    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Pubky copied to clipboard',
        description: PREFIXED_SELLER_PUBKY,
      }),
    );
    expect(mocks.copyToClipboard).toHaveBeenCalledWith({ text: PREFIXED_SELLER_PUBKY });
  });

  it('reports an error toast when copying the QR fails', async () => {
    mocks.copyToClipboard.mockRejectedValue(new Error('denied'));
    render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy seller pubky' }));

    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        variant: 'error',
        description: 'Could not copy to clipboard',
      }),
    );
  });

  it('shows the stall prompt only when stalled is true', () => {
    const { rerender } = render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);
    expect(screen.queryByTestId('paykit-awaiting-stalled')).not.toBeInTheDocument();

    rerender(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} stalled />);
    expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(PAYKIT_STALL_PROMPT_COPY);
  });

  it('renders nothing when sellerPubky is empty', () => {
    const { container } = render(<PaykitSellerContactStep sellerPubky="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
