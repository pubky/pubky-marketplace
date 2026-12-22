import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { BUYER_WALLET_REQUIRED_COPY } from '@/libs/commerce/failure-messages';
import { PUBKY_52_STAGING_FIXTURE } from '@/test-utils/pubky';
import { renderForVRT } from '@/test-utils/vrt';
import { VRT_VIEWPORT_DESKTOP, VRT_VIEWPORT_MOBILE } from '@/test-utils/vrt.viewports';
import en from '../../../../messages/en-US.json';
import es from '../../../../messages/es.json';
import id from '../../../../messages/id.json';
import ptBR from '../../../../messages/pt-BR.json';
import ptPT from '../../../../messages/pt-PT.json';
import tr from '../../../../messages/tr.json';
import { toast, type ToastOptions } from './toast';
import { dispatch, getSnapshot } from './toast.store';
import { Toaster } from './Toaster';

const scenes = [
  {
    name: 'public-pubky-copy',
    options: {
      title: 'Pubky copied to clipboard',
      description: PUBKY_52_STAGING_FIXTURE,
    },
  },
  {
    name: 'cart-undo',
    options: {
      title: 'Item removed',
      action: { label: 'Undo', altText: 'Restore item to cart', onClick: () => {} },
    },
  },
  {
    name: 'wallet-retry',
    options: {
      variant: 'error',
      title: BUYER_WALLET_REQUIRED_COPY.title,
      description: BUYER_WALLET_REQUIRED_COPY.description,
      dismissButton: true,
      action: {
        label: BUYER_WALLET_REQUIRED_COPY.retry,
        altText: BUYER_WALLET_REQUIRED_COPY.retry,
        onClick: () => {},
      },
    },
  },
  {
    name: 'long-description',
    options: {
      variant: 'info',
      title: 'Link copied to clipboard',
      description: `https://pubky-ring-signer.example.com/auth?redirect=${'a'.repeat(120)}`,
      dismissButton: true,
    },
  },
] satisfies { name: string; options: ToastOptions }[];

// Use the real public producer, store, renderer, and Radix primitives. Keep each
// message visible through screenshot retries; exact lifetimes have unit coverage.
afterEach(() => {
  for (const { id } of getSnapshot().toasts) dispatch({ type: 'REMOVE_TOAST', toastId: id });
});

for (const theme of ['dark', 'light'] as const) {
  for (const [viewportName, viewport] of [
    ['desktop', VRT_VIEWPORT_DESKTOP],
    ['mobile', VRT_VIEWPORT_MOBILE],
  ] as const) {
    describe(`Toaster ${theme} ${viewportName}`, () => {
      for (const scene of scenes) {
        it(scene.name, async () => {
          const screen = await renderForVRT(<Toaster />, { viewport, theme, disableHover: true });
          toast({ ...scene.options, durationMs: 60_000 });
          await expect.element(screen.getByText(scene.options.title)).toBeVisible();
          const surface = document.querySelector('[data-cy="toast"]');
          if (!(surface instanceof HTMLElement)) throw new Error('The production toast did not render.');
          await expect(page.elementLocator(surface)).toMatchScreenshot(
            `toaster-${scene.name}-${theme}-${viewportName}`,
          );
        });
      }
    });
  }
}

// The longest translations need the most room, on the narrowest phone.
for (const [locale, { CheckoutFailures: text }] of Object.entries({ en, es, id, 'pt-BR': ptBR, 'pt-PT': ptPT, tr })) {
  const showWalletMessage = async (action?: ToastOptions['action']) => {
    const screen = await renderForVRT(<Toaster />, { viewport: { width: 320, height: 568 } });
    toast({
      variant: 'error',
      title: text.walletRequiredTitle,
      description: text.walletRequired,
      dismissButton: true,
      durationMs: 60_000,
      action,
    });
    await expect.element(screen.getByRole('button', { name: 'OK' })).toBeInViewport({ ratio: 1 });
    // Radix repeats the text for screen readers, so look only inside the toast.
    const surface = document.querySelector('[data-cy="toast"]');
    if (!(surface instanceof HTMLElement)) throw new Error('The production toast did not render.');
    const visible = page.elementLocator(surface);
    const title = visible.getByText(text.walletRequiredTitle);
    const message = title.element().parentElement;
    if (!message) throw new Error('The production toast text did not render.');
    return { visible, title, message, description: visible.getByText(text.walletRequired) };
  };

  it(`shows the whole wallet message and both buttons at 320 px in ${locale}`, async () => {
    const { visible, title, message, description } = await showWalletMessage({
      label: text.walletRequiredRetry,
      altText: text.walletRequiredRetry,
      onClick: () => {},
    });
    expect(message.scrollHeight).toBeLessThanOrEqual(message.clientHeight);
    await expect.element(title).toBeInViewport({ ratio: 1 });
    await expect.element(description).toBeInViewport({ ratio: 1 });
    await expect.element(visible.getByRole('button', { name: text.walletRequiredRetry })).toBeInViewport({ ratio: 1 });
  });

  // Checkout shows the message with OK alone, where a long text scrolls.
  it(`starts the wallet message at its title and scrolls to its end at 320 px in ${locale}`, async () => {
    const { title, message, description } = await showWalletMessage();
    await expect.element(title).toBeInViewport({ ratio: 1 });
    message.scrollTop = message.scrollHeight;
    expect(description.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      message.getBoundingClientRect().bottom + 1,
    );
  });
}

it('expires an action-created replacement while the pointer stays over the toast viewport', async () => {
  const screen = await renderForVRT(<Toaster />, { viewport: VRT_VIEWPORT_DESKTOP });
  let actionCalls = 0;
  toast({
    title: 'Item removed',
    durationMs: 60_000,
    action: {
      label: 'Undo',
      altText: 'Restore item to cart',
      onClick: () => {
        actionCalls += 1;
        toast({ title: 'Item restored' });
      },
    },
  });
  await expect.element(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
  const viewport = document.querySelector('[data-cy="toast"]')?.parentElement;
  if (!(viewport instanceof HTMLElement)) throw new Error('The production toast viewport did not render.');
  await page.elementLocator(viewport).hover();
  await screen.getByRole('button', { name: 'Undo' }).click();
  await expect.element(screen.getByText('Item restored')).toBeVisible();
  expect(actionCalls).toBe(1);
  await expect.element(screen.getByText('Item removed')).not.toBeInTheDocument();
  expect(viewport.matches(':hover')).toBe(true);

  // Do not move the pointer: Radix remains paused after the action interaction.
  // The store must still close the replacement at its ordinary three-second
  // lifetime. Polling allows scheduling slack; exact boundaries live in unit tests.
  await expect.element(screen.getByText('Item restored'), { timeout: 5_000 }).not.toBeInTheDocument();
});
