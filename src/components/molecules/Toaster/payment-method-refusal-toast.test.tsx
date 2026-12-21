import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import spanish from '../../../../messages/es.json';
import { BUYER_WALLET_REQUIRED_TOAST_MS, showPaymentMethodRefusalToast } from './payment-method-refusal-toast';
import { toast } from './toast';
import { dispatch, getSnapshot } from './toast.store';
import { Toaster } from './Toaster';

const refusal = (reason: string) =>
  new AppError({
    category: ErrorCategory.Client,
    code: ClientErrorCode.BAD_REQUEST,
    message: 'SENTINEL',
    service: ErrorService.Marketplace,
    operation: 'bindPaymentMethod',
    context: { statusCode: 409, reason, serviceCode: 'INVALID_STATE' },
  });

describe('showPaymentMethodRefusalToast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    for (const item of getSnapshot().toasts) dispatch({ type: 'REMOVE_TOAST', toastId: item.id });
    vi.useRealTimers();
  });

  it('keeps wallet setup retry available after 59 seconds and runs it only on click', () => {
    const onRetry = vi.fn();
    render(<Toaster />);

    act(() => {
      showPaymentMethodRefusalToast({ error: refusal('buyer_paykit_wallet_required'), fallback: 'x', onRetry });
    });

    expect(screen.getByText('Bitkit 3.3 or later needed')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Set up Bitkit 3.3 or later with this pubky, then try again. You can also choose another payment method.',
      ),
    ).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(BUYER_WALLET_REQUIRED_TOAST_MS - 1_000);
    });
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Bitkit 3.3 or later needed')).not.toBeInTheDocument();
  });

  it('expires wallet setup at 60 seconds without retrying automatically', () => {
    const onRetry = vi.fn();
    render(<Toaster />);
    act(() => {
      showPaymentMethodRefusalToast({ error: refusal('buyer_paykit_wallet_required'), fallback: 'x', onRetry });
      vi.advanceTimersByTime(BUYER_WALLET_REQUIRED_TOAST_MS - 1);
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Bitkit 3.3 or later needed')).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('keeps the separate OK action when no retry callback is available', () => {
    render(<Toaster />);
    act(() => {
      showPaymentMethodRefusalToast({ error: refusal('buyer_paykit_wallet_required'), fallback: 'x' });
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText('Bitkit 3.3 or later needed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText('Bitkit 3.3 or later needed')).not.toBeInTheDocument();
  });

  it('shows the missing-wallet refusal in the language of the Shop', () => {
    render(<Toaster />);
    act(() => {
      showPaymentMethodRefusalToast({
        error: refusal('buyer_paykit_wallet_required'),
        fallback: 'x',
        onRetry: vi.fn(),
        text: (key) => spanish.CheckoutFailures[key as keyof typeof spanish.CheckoutFailures],
      });
    });
    expect(screen.getByText('Se necesita Bitkit 3.3 o posterior')).toBeInTheDocument();
    expect(screen.getByText(/Configura Bitkit 3\.3 o posterior/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a intentar' })).toBeInTheDocument();
  });

  it('leaves a new toast from the retry callback open', () => {
    render(<Toaster />);
    act(() => {
      showPaymentMethodRefusalToast({
        error: refusal('buyer_paykit_wallet_required'),
        fallback: 'x',
        onRetry: () => {
          toast({ title: 'Payment request sent' });
        },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Payment request sent')).toBeInTheDocument();
    expect(screen.queryByText('Bitkit 3.3 or later needed')).not.toBeInTheDocument();
  });

  it('keeps other refusals as a plain mapped toast with the normal three-second lifetime', () => {
    const onRetry = vi.fn();
    render(<Toaster />);

    act(() => {
      showPaymentMethodRefusalToast({
        error: refusal('paykit_rejected'),
        fallback: 'x',
        title: 'Payment action failed',
        onRetry,
      });
    });

    expect(screen.getByText('Payment action failed')).toBeInTheDocument();
    expect(
      screen.getByText('The Bitcoin payment request was refused. Try again, or choose another payment method.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2_999);
    });
    expect(screen.getByText('Payment action failed')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Payment action failed')).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });
});
