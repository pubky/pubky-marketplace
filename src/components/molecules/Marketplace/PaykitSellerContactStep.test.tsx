import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { navigatesWithinGesture } from '@/test-utils/user-gesture';
import { PAYKIT_STALL_PROMPT_COPY, PaykitSellerContactStep } from './PaykitSellerContactStep';

const mocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  toast: vi.fn(),
  isTouchDevice: false,
  embedded: false,
  navigateTop: vi.fn(),
}));

vi.mock('@/libs/utils/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/utils/utils')>();
  return { ...actual, copyToClipboard: (args: { text: string }) => mocks.copyToClipboard(args) };
});

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: (args: unknown) => mocks.toast(args),
}));

vi.mock('@/hooks/useIsTouchDevice/useIsTouchDevice', () => ({
  useIsTouchDevice: () => mocks.isTouchDevice,
}));

vi.mock('@/config/embedded', () => ({
  isShopEmbedded: () => mocks.embedded,
}));

vi.mock('@/libs/navigation/navigate-top', () => ({
  navigateTop: (...args: unknown[]) => mocks.navigateTop(...args),
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }: { value: string; size: number }) => (
    <div data-testid="qr-code" data-value={value} data-size={size} />
  ),
}));

const SELLER_PUBKY = 's'.repeat(52);
const PREFIXED_SELLER_PUBKY = `pubky${SELLER_PUBKY}`;
const EXPECTED_DEEPLINK = `bitkit://contact?pubky=${PREFIXED_SELLER_PUBKY}`;

describe('PaykitSellerContactStep', () => {
  beforeEach(() => {
    mocks.copyToClipboard.mockReset();
    mocks.toast.mockReset();
    mocks.navigateTop.mockReset();
    mocks.isTouchDevice = false;
    mocks.embedded = false;
  });

  it('keeps QR and copy visible at every width on non-touch devices without showing a dead deeplink', () => {
    const { rerender } = render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    expect(
      screen.getByText('If this seller is not in your Bitkit contacts, scan this code to add them.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open in Bitkit' })).not.toBeInTheDocument();

    const qrButton = screen.getByRole('button', { name: 'Copy seller pubky' });
    expect(qrButton).toHaveAttribute('data-testid', 'paykit-handshake-qr');
    expect(qrButton).toHaveAttribute('data-cy', 'paykit-handshake-qr');
    expect(qrButton).not.toHaveClass('hidden');
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', PREFIXED_SELLER_PUBKY);
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-size', '112');

    rerender(<PaykitSellerContactStep sellerPubky={PREFIXED_SELLER_PUBKY} />);
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', PREFIXED_SELLER_PUBKY);
  });

  it('shows both the Open in Bitkit link and the QR on touch devices at any width', () => {
    mocks.isTouchDevice = true;
    const { rerender } = render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    expect(screen.getByText('If this seller is not in your Bitkit contacts, add them.')).toBeInTheDocument();

    const qrButton = screen.getByRole('button', { name: 'Copy seller pubky' });
    expect(qrButton).not.toHaveClass('hidden');
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', PREFIXED_SELLER_PUBKY);

    const link = screen.getByRole('link', { name: 'Open in Bitkit' });
    expect(link).toHaveAttribute('data-testid', 'paykit-bitkit-link');
    expect(link).toHaveAttribute('data-cy', 'paykit-bitkit-link');
    expect(link).not.toHaveClass('lg:hidden');
    expect(link).toHaveAttribute('href', EXPECTED_DEEPLINK);

    rerender(<PaykitSellerContactStep sellerPubky={PREFIXED_SELLER_PUBKY} />);
    expect(screen.getByRole('link', { name: 'Open in Bitkit' })).toHaveAttribute('href', EXPECTED_DEEPLINK);
  });

  it('navigates the top window synchronously within the tap gesture when embedded', () => {
    mocks.isTouchDevice = true;
    mocks.embedded = true;
    render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    const link = screen.getByRole('link', { name: 'Open in Bitkit' });
    expect(
      navigatesWithinGesture(mocks.navigateTop, EXPECTED_DEEPLINK, () => {
        fireEvent.click(link);
      }),
    ).toBe(true);
  });

  it('leaves the plain anchor alone when not embedded', () => {
    mocks.isTouchDevice = true;
    mocks.embedded = false;
    render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);

    fireEvent.click(screen.getByRole('link', { name: 'Open in Bitkit' }));
    expect(mocks.navigateTop).not.toHaveBeenCalled();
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

  it('keeps the role="status" live region mounted and fills it when stalled becomes true', () => {
    const { rerender } = render(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} />);
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('data-testid', 'paykit-awaiting-stalled');
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass('sr-only');

    rerender(<PaykitSellerContactStep sellerPubky={SELLER_PUBKY} stalled />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(PAYKIT_STALL_PROMPT_COPY);
    expect(region).not.toHaveClass('sr-only');
  });

  it('renders nothing when sellerPubky is empty', () => {
    const { container } = render(<PaykitSellerContactStep sellerPubky="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
