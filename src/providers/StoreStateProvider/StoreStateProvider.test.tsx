import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { getShopHomeRoute } from '@/app/routes';
import type { StoreState } from '@/config/store-mode';
import { setStoreState } from '@/test-utils/store-mode';
import { StoreStateProvider, useStoreSeller, useStoreState } from './StoreStateProvider';

const SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';

function Probe() {
  const state = useStoreState();
  const seller = useStoreSeller();
  return <a href={getShopHomeRoute(state)}>{`${state.kind}:${seller ?? 'none'}`}</a>;
}

describe('StoreStateProvider', () => {
  afterEach(() => {
    setStoreState(undefined);
  });

  it('supplies request-scoped claim state during SSR without relying on window globals', () => {
    const claimed: StoreState = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };
    const html = renderToStaticMarkup(
      <StoreStateProvider state={claimed}>
        <Probe />
      </StoreStateProvider>,
    );
    expect(html).toContain(`href="/marketplace/shop/${SELLER}"`);
    expect(html).toContain(`claimed:${SELLER}`);
  });

  it('falls back to getStoreState() outside the provider', () => {
    setStoreState({ kind: 'claimed', seller: SELLER, source: 'pinned', claimMode: false });
    const html = renderToStaticMarkup(<Probe />);
    expect(html).toContain(`href="/marketplace/shop/${SELLER}"`);
    expect(html).toContain(`claimed:${SELLER}`);
  });
});
