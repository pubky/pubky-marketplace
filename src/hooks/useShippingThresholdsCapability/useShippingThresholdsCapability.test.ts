import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useShippingThresholdsCapability } from './useShippingThresholdsCapability';

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    fetchShippingThresholdsAvailable: vi.fn(),
  },
}));

beforeEach(() => {
  vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockReset();
});

describe('useShippingThresholdsCapability', () => {
  it('starts false (fail closed) while loading, then becomes true when advertised', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(true);
    const { result } = renderHook(() => useShippingThresholdsCapability());

    expect(result.current).toBe(false);
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it('stays false when the service reports false', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(false);
    const { result } = renderHook(() => useShippingThresholdsCapability());

    await waitFor(() => {
      expect(CommerceController.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1);
    });
    expect(result.current).toBe(false);
  });

  it('fails closed to false when /health cannot be read', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockRejectedValue(new TypeError('offline'));
    const { result } = renderHook(() => useShippingThresholdsCapability());

    await waitFor(() => {
      expect(CommerceController.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1);
    });
    expect(result.current).toBe(false);
  });
});
