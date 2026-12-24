import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagKind } from '@/application/tag/tag.types';
import { useMarketplaceTags } from '@/hooks/useMarketplaceTags/useMarketplaceTags';
import { ClickableTagsList } from '@/organisms/ClickableTagsList/ClickableTagsList';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceCommunityTags } from './MarketplaceCommunityTags';

vi.mock('@/hooks/useMarketplaceTags/useMarketplaceTags', () => ({ useMarketplaceTags: vi.fn() }));
vi.mock('@/organisms/ClickableTagsList/ClickableTagsList', () => ({ ClickableTagsList: vi.fn(() => null) }));

const SELLER = 's'.repeat(52);

describe('Marketplace community tag access', () => {
  afterEach(() => {
    setStoreSeller(undefined);
    vi.mocked(useMarketplaceTags).mockReset();
  });

  it('links to the same item in the App from standalone and explains unavailable writes in the embedded Shop', () => {
    const props = {
      tags: [],
      normalizeLabel: (s: string) => s,
      handleTagAdd: vi.fn(),
      handleTagToggle: vi.fn(),
      readOnly: true,
      embeddedTaggingUnavailable: false,
      socialHandoffUrl: 'https://pubky.app/shop/marketplace/shop/owner',
    };
    vi.mocked(useMarketplaceTags).mockReturnValue(props);
    const target = { kind: TagKind.SHOP, ownerPubky: 'owner' } as const;
    const { rerender } = render(<MarketplaceCommunityTags target={target} />);
    const link = screen.getByRole('link', { name: 'Open in Pubky App to tag' });
    expect(link).toHaveAttribute('href', props.socialHandoffUrl);
    expect(link).toHaveAttribute('target', '_top');
    expect(vi.mocked(ClickableTagsList).mock.lastCall?.[0].readOnly).toBe(true);
    vi.mocked(useMarketplaceTags).mockReturnValue({
      ...props,
      embeddedTaggingUnavailable: true,
      socialHandoffUrl: undefined,
    });
    rerender(<MarketplaceCommunityTags target={target} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Tagging is currently unavailable for this account in Shop.')).toBeVisible();
  });

  it('renders nothing in a store and reads no tags', () => {
    setStoreSeller(SELLER);

    const { container } = render(
      <MarketplaceCommunityTags
        target={{ kind: TagKind.LISTING, sellerPubky: SELLER, listingId: 'boots_01' }}
        variant="info-card"
      />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(useMarketplaceTags).not.toHaveBeenCalled();
  });
});
