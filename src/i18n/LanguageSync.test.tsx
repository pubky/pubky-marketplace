import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LanguageSync } from './LanguageSync';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

it('coalesces language changes received offline and cancels the pending refresh on unmount', () => {
  let deliver: (event: { data: string }) => void = () => {};
  class Channel {
    set onmessage(handler: typeof deliver) {
      deliver = handler;
    }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Channel);
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { unmount } = render(<LanguageSync />);
  deliver({ data: 'tr' });
  deliver({ data: 'pt-PT' });
  expect(refresh).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  expect(refresh).toHaveBeenCalledOnce();
  online.mockReturnValue(false);
  deliver({ data: 'es' });
  unmount();
  window.dispatchEvent(new Event('online'));
  expect(refresh).toHaveBeenCalledOnce();
});
