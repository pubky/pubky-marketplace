import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { CommerceController } from '@/controllers/commerce/commerce';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import { parseContractFaithfulOffer } from '@/test/fixtures/commerce/offer-award';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceCart } from './MarketplaceCart';

const view = vi.hoisted(() => ({
  items: [] as unknown[],
  offers: [] as unknown[],
  isLoading: false,
}));

const stock = vi.hoisted(() => ({
  durable: false,
  availability: new Map<string, { aggregateId: string; state: string; serverTime: string; variants?: unknown[] }>(),
}));

vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return {
    ...actual,
    getCommerceAdapterMode: () => (stock.durable ? 'transaction-service' : actual.getCommerceAdapterMode()),
  };
});

const cartActions = vi.hoisted(() => ({
  update: vi.fn(),
  remove: vi.fn(),
}));

const listing = {
  id: 'seller:boots',
  listing_id: 'boots',
  record: {
    ownerPubky: 's'.repeat(52),
    listingId: 'boots',
    title: 'Vintage boots',
    media: [],
    fulfillmentMethods: ['physical', 'shipping'],
    variants: [{ id: 'variant_42', options: { size: '42' }, quantity: 3 }],
    sale: { format: 'fixed_price', unitPrice: { amountMinor: 1200, currency: 'USD', exponent: 2 } },
  },
};

const secondSellerListing = {
  ...listing,
  id: 'other:camera',
  listing_id: 'camera',
  record: {
    ...listing.record,
    ownerPubky: 'o'.repeat(52),
    listingId: 'camera',
    title: 'Rangefinder camera',
    variants: [{ id: 'variant_01', options: {}, quantity: 2 }],
    sale: { format: 'fixed_price', unitPrice: { amountMinor: 15000, currency: 'BTC', exponent: 8 } },
  },
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/marketplace/cart',
}));

vi.mock('@/hooks/useMarketplaceCart/useMarketplaceCart', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useMarketplaceCart/useMarketplaceCart')>();
  const { sumMoneyByAsset } = await import('@/libs/commerce/pricing');
  return {
    ...actual,
    useMarketplaceCart: () => {
      const items = view.items as Array<{
        listingId: string;
        quantity: number;
        variantId: string;
        listing: {
          record: {
            variants: Array<{
              id: string;
              priceOverride?: { amountMinor: number; currency: string; exponent: number };
            }>;
            sale: { format: string; unitPrice?: { amountMinor: number; currency: string; exponent: number } };
          };
        };
        pricingSource?: 'listing' | 'offer';
      }>;
      return {
        items,
        ordinaryItems: items.filter((item) => item.pricingSource !== 'offer'),
        awardItems: items.filter((item) => item.pricingSource === 'offer'),
        itemCount: items.reduce((total, item) => total + item.quantity, 0),
        subtotals: sumMoneyByAsset(
          items
            .filter((item) => item.pricingSource !== 'offer')
            .flatMap((item) => {
              const price = actual.priceForCartItem(item as never);
              return price ? [{ money: price, quantity: item.quantity }] : [];
            }),
        ),
        isLoading: view.isLoading,
        add: vi.fn(),
        update: cartActions.update,
        remove: cartActions.remove,
        clear: vi.fn(),
        groups: actual.groupMarketplaceCartItems(items.filter((item) => item.pricingSource !== 'offer') as never),
      };
    },
  };
});

vi.mock('@/hooks/useMarketplaceOffers/useMarketplaceOffers', () => ({
  useMarketplaceOffers: () => ({ offers: view.offers, isLoading: false, error: null, needsSession: false }),
}));

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('@/hooks/useMarketplaceSellerSummary/useMarketplaceSellerSummary', () => ({
  useMarketplaceSellerSummary: (sellerPubky: string, options?: { includeReputation?: boolean }) => ({
    shop: null,
    reputation: options?.includeReputation === false ? { status: 'unavailable' } : { status: 'new_seller' },
    displayName: sellerPubky === listing.record.ownerPubky ? 'Satoshi Vintage' : 'Film Camera Supply',
  }),
}));

function seededCart() {
  view.items = [
    {
      id: 'seller:boots:variant_42',
      listingId: listing.id,
      variantId: 'variant_42',
      quantity: 1,
      listing,
    },
  ];
  view.isLoading = false;
}

describe('MarketplaceCart', () => {
  beforeEach(() => {
    cartActions.update.mockReset();
    cartActions.remove.mockReset();
    view.items = [];
    view.offers = [];
    view.isLoading = false;
    stock.durable = false;
    stock.availability.clear();
    vi.spyOn(CommerceController, 'getPublicListingAvailability').mockImplementation(async (seller, listingId) =>
      Promise.resolve((stock.availability.get(`${String(seller)}:${String(listingId)}`) ?? null) as never),
    );
  });

  it('links Checkout to the checkout screen without placing an order', () => {
    seededCart();
    render(<MarketplaceCart />);

    const checkout = screen.getByTestId('marketplace-cart-checkout');
    expect(checkout).toHaveAttribute('href', MARKETPLACE_ROUTES.CHECKOUT);
    expect(checkout).toHaveTextContent('Checkout');
    expect(screen.queryByRole('button', { name: /Place order/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Recipient')).not.toBeInTheDocument();
  });

  it('shows Shipping is calculated at checkout for a cart of shipped items', () => {
    seededCart();
    render(<MarketplaceCart />);

    const summary = screen.getByTestId('marketplace-cart-summary');
    expect(within(summary).getByText('Shipping')).toBeInTheDocument();
    expect(within(summary).getByText('Shipping is calculated at checkout.')).toBeInTheDocument();
  });

  it('shows digital delivery with no shipping for a cart of Locks items', () => {
    view.items = [
      {
        id: 'seller:boots:variant_42',
        listingId: listing.id,
        variantId: 'variant_42',
        quantity: 1,
        listing: { ...listing, record: { ...listing.record, fulfillmentMethods: ['digital'] } },
      },
    ];
    render(<MarketplaceCart />);

    const summary = screen.getByTestId('marketplace-cart-summary');
    expect(within(summary).getByText('Delivery')).toBeInTheDocument();
    expect(within(summary).getByText('No shipping for digital items.')).toBeInTheDocument();
    expect(within(summary).queryByText('Shipping')).not.toBeInTheDocument();
  });

  it('says digital items have no shipping when the cart mixes them with shipped items', () => {
    view.items = [
      {
        id: 'seller:boots:variant_42',
        listingId: listing.id,
        variantId: 'variant_42',
        quantity: 1,
        listing,
      },
      {
        id: 'seller:locked:variant_01',
        listingId: 'seller:locked',
        variantId: 'variant_01',
        quantity: 1,
        listing: {
          ...secondSellerListing,
          record: { ...secondSellerListing.record, fulfillmentMethods: ['digital'] },
        },
      },
    ];
    render(<MarketplaceCart />);

    const summary = screen.getByTestId('marketplace-cart-summary');
    expect(within(summary).getByText('Shipping')).toBeInTheDocument();
    expect(
      within(summary).getByText('Shipping is calculated at checkout for items that ship. Digital items have none.'),
    ).toBeInTheDocument();
  });

  it('renders a two-column loading skeleton', () => {
    view.isLoading = true;
    view.items = [];

    render(<MarketplaceCart />);

    const skeleton = screen.getByTestId('marketplace-cart-skeleton');
    expect(skeleton).toBeInTheDocument();
    expect(skeleton.className).toContain('lg:grid-cols-[1fr_420px]');
    expect(within(skeleton).getAllByRole('generic').length).toBeGreaterThan(1);
    expect(document.querySelector('[data-surface="marketplace-cart"]')).toContainElement(skeleton);
  });

  it('marks the empty cart surface', () => {
    render(<MarketplaceCart />);

    expect(document.querySelector('[data-surface="marketplace-cart"]')).toHaveTextContent('Your cart is empty');
  });

  it('groups multi-seller cart items by seller with per-asset subtotals', () => {
    seededCart();
    view.items = [
      ...(view.items as unknown[]),
      {
        id: 'other:camera:variant_01',
        listingId: secondSellerListing.id,
        variantId: 'variant_01',
        quantity: 2,
        listing: secondSellerListing,
      },
    ];

    render(<MarketplaceCart />);

    expect(screen.getByText('Shipping is calculated at checkout.')).toBeInTheDocument();
    expect(screen.getByText('Satoshi Vintage')).toBeInTheDocument();
    expect(screen.getByText('Film Camera Supply')).toBeInTheDocument();
    expect(screen.queryByText('Seller subtotal')).not.toBeInTheDocument();
    expect(screen.getAllByText('$12.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/₿/).length).toBeGreaterThan(0);
  });

  it('shows the seller identity on a single-seller cart item', () => {
    seededCart();

    render(<MarketplaceCart />);

    expect(screen.getByText('Shipping is calculated at checkout.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Satoshi Vintage' })).toHaveAttribute(
      'href',
      `/marketplace/shop/${listing.record.ownerPubky}`,
    );
    expect(screen.queryByText('Seller subtotal')).not.toBeInTheDocument();
    expect(screen.getByText('Vintage boots')).toBeInTheDocument();
  });

  it('keeps remove and quantity actions scoped to the cart line', async () => {
    const user = userEvent.setup();
    seededCart();

    render(<MarketplaceCart />);

    await user.click(screen.getByRole('button', { name: 'Increase Vintage boots quantity' }));
    expect(cartActions.update).toHaveBeenCalledWith(listing.id, 'variant_42', 2);

    const ordinaryGroup = screen.getByRole('region', { name: `Cart items from ${listing.record.ownerPubky}` });
    await user.click(within(ordinaryGroup).getByRole('button', { name: 'Remove Vintage boots' }));
    expect(cartActions.remove).toHaveBeenCalledWith(listing.id, 'variant_42');
  });

  it('renders award lines in their own group with a Checkout link', () => {
    seededCart();
    const offer = parseContractFaithfulOffer('accepted', 'active');
    view.items = [
      ...(view.items as unknown[]),
      {
        id: 'seller:boots:award-1',
        listingId: listing.id,
        variantId: 'variant_42',
        quantity: 1,
        awardId: offer.award?.id,
        pricingSource: 'offer',
        listing,
      },
    ];
    view.offers = [offer];

    render(<MarketplaceCart />);

    const awardGroup = screen.getByRole('region', { name: 'Accepted offer checkout' });
    expect(awardGroup).toHaveAttribute('data-surface', 'marketplace-award-cart-group');
    expect(within(awardGroup).getByText('Accepted offer')).toBeInTheDocument();
    expect(within(awardGroup).getByText('Quantity and variant are fixed at the accepted offer.')).toBeInTheDocument();
    expect(within(awardGroup).getByText('$1.00 × 1 + $1.00 shipping = $2.00')).toBeInTheDocument();
    expect(within(awardGroup).getByText(/Buy by/)).toBeInTheDocument();
    expect(within(awardGroup).getByRole('link', { name: 'Checkout' })).toHaveAttribute(
      'href',
      `${MARKETPLACE_ROUTES.CHECKOUT}?offer=${offer.award?.id}`,
    );
    expect(within(awardGroup).queryByRole('button', { name: /Increase|Decrease/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('marketplace-cart-checkout')).toBeInTheDocument();
    expect(screen.getAllByText('$12.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$24.00')).not.toBeInTheDocument();
  });

  it('removes award and ordinary rows by their distinct identities', async () => {
    const user = userEvent.setup();
    seededCart();
    view.items = [
      ...(view.items as unknown[]),
      {
        id: 'seller:boots:award-1',
        listingId: listing.id,
        variantId: 'variant_42',
        quantity: 1,
        awardId: 'award-1',
        pricingSource: 'offer',
        listing,
      },
    ];

    render(<MarketplaceCart />);

    const awardGroup = screen.getByRole('region', { name: 'Accepted offer checkout' });
    await user.click(within(awardGroup).getByRole('button', { name: 'Remove Vintage boots' }));
    expect(cartActions.remove).toHaveBeenCalledWith(listing.id, 'variant_42', 'award-1');

    const ordinaryGroup = screen.getByRole('region', { name: `Cart items from ${listing.record.ownerPubky}` });
    await user.click(within(ordinaryGroup).getByRole('button', { name: 'Remove Vintage boots' }));
    expect(cartActions.remove).toHaveBeenCalledWith(listing.id, 'variant_42');
  });

  describe('sold-out items', () => {
    const sizedListing = {
      ...listing,
      record: {
        ...listing.record,
        variants: [
          { id: 'variant_42', options: { size: '42' }, quantity: 3, enabled: true },
          { id: 'variant_43', options: { size: '43' }, quantity: 2, enabled: true },
        ],
      },
    };

    function availability(state: string, variants?: { variantId: string; soldOut: boolean }[]) {
      return {
        aggregateId: `listing:${listing.record.ownerPubky}_boots`,
        state,
        serverTime: '2026-10-16T09:00:00.000Z',
        ...(variants ? { variants } : {}),
      };
    }

    it('marks a listing the service reads sold and blocks Checkout', async () => {
      stock.durable = true;
      stock.availability.set(`${listing.record.ownerPubky}:boots`, availability('sold'));
      seededCart();

      render(<MarketplaceCart />);

      expect(await screen.findByTestId('marketplace-cart-line-sold-out')).toHaveTextContent('Sold out');
      expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
      expect(screen.queryByRole('link', { name: 'Checkout' })).not.toBeInTheDocument();
      expect(screen.getByText('Remove sold-out items to check out.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Increase Vintage boots quantity/ })).not.toBeInTheDocument();
    });

    it('marks only the size that sold out', async () => {
      stock.durable = true;
      stock.availability.set(
        `${listing.record.ownerPubky}:boots`,
        availability('available', [
          { variantId: 'variant_42', soldOut: true },
          { variantId: 'variant_43', soldOut: false },
        ]),
      );
      view.items = [
        {
          id: 'seller:boots:variant_42',
          listingId: listing.id,
          variantId: 'variant_42',
          quantity: 1,
          listing: sizedListing,
        },
      ];

      render(<MarketplaceCart />);

      expect(await screen.findByTestId('marketplace-cart-line-sold-out')).toHaveTextContent('This size is sold out');
      expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    });

    it('keeps Checkout open while every item is in stock', async () => {
      stock.durable = true;
      stock.availability.set(`${listing.record.ownerPubky}:boots`, availability('available'));
      seededCart();

      render(<MarketplaceCart />);

      await vi.waitFor(() =>
        expect(vi.mocked(CommerceController.getPublicListingAvailability)).toHaveBeenCalledWith(
          listing.record.ownerPubky,
          'boots',
        ),
      );
      expect(screen.getByRole('link', { name: 'Checkout' })).toBeInTheDocument();
      expect(screen.queryByTestId('marketplace-cart-line-sold-out')).not.toBeInTheDocument();
    });

    it('flags a cart line whose variant ID shifted to another option, preserves unchanged lines, blocks Checkout, and recovers after reselection', () => {
      const smallRev1 = { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, enabled: true };
      const mediumRev2 = {
        id: 'variant_1',
        sku: 'TEE-M',
        options: { size: 'M' },
        priceOverride: { amountMinor: 2_500, currency: 'USD', exponent: 2 },
        quantity: 2,
        enabled: true,
      };
      const refreshedListing = {
        ...listing,
        id: `${listing.record.ownerPubky}:tee`,
        listing_id: 'tee',
        record: {
          ...listing.record,
          listingId: 'tee',
          title: 'Pubky Tee',
          variants: [mediumRev2, { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, enabled: true }],
        },
      };
      view.items = [
        {
          id: `${refreshedListing.id}:variant_1`,
          listingId: refreshedListing.id,
          variantId: 'variant_1',
          quantity: 1,
          variantIdentity: variantIdentityKey(smallRev1),
          variantLabel: ['S'],
          listing: refreshedListing,
        },
        {
          id: 'other:camera:variant_01',
          listingId: secondSellerListing.id,
          variantId: 'variant_01',
          quantity: 1,
          variantIdentity: variantIdentityKey({ id: 'variant_01', options: {} }),
          listing: secondSellerListing,
        },
      ];

      const { rerender } = render(<MarketplaceCart />);

      // Changed line shows the buyer's original S (never M), hides quantity stepper, and flags for reselection.
      expect(screen.getByTestId('marketplace-cart-line-variant-changed')).toHaveTextContent(
        'Option changed — choose again',
      );
      expect(screen.getByRole('link', { name: 'Choose a new option' })).toHaveAttribute(
        'href',
        `/marketplace/listing/${listing.record.ownerPubky}/tee`,
      );
      expect(screen.getByText('S')).toBeInTheDocument();
      expect(screen.queryByText('M')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Increase Pubky Tee quantity/ })).not.toBeInTheDocument();

      // Unchanged camera line and its controls remain intact.
      expect(screen.getByText('Rangefinder camera')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Increase Rangefinder camera quantity/ })).toBeEnabled();

      // Checkout is blocked with a clear reason, not linked to /marketplace/checkout.
      expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
      expect(screen.queryByRole('link', { name: 'Checkout' })).not.toBeInTheDocument();
      expect(screen.getByText('Choose a new option or remove changed items to check out.')).toBeInTheDocument();

      // After buyer explicitly reselects M (variant_1), the flag clears and Checkout opens again.
      view.items = [
        {
          id: `${refreshedListing.id}:variant_1`,
          listingId: refreshedListing.id,
          variantId: 'variant_1',
          quantity: 1,
          variantIdentity: variantIdentityKey(mediumRev2),
          variantLabel: ['M'],
          listing: refreshedListing,
        },
        view.items[1],
      ];
      rerender(<MarketplaceCart />);

      expect(screen.queryByTestId('marketplace-cart-line-variant-changed')).not.toBeInTheDocument();
      expect(screen.getByText('M')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Checkout' })).toHaveAttribute('href', MARKETPLACE_ROUTES.CHECKOUT);
    });

    it('blocks Locks digital items in the cart when the store does not sell Locks items', () => {
      setStoreSeller(listing.record.ownerPubky);
      try {
        const locksListing = {
          ...listing,
          id: `${listing.record.ownerPubky}:ebook`,
          listing_id: 'ebook',
          record: {
            ...listing.record,
            listingId: 'ebook',
            title: 'Encrypted Guide',
            fulfillmentMethods: ['digital'],
            digitalLock: {
              policyUri: `pubky://${listing.record.ownerPubky}/pub/locks.app/policies/ebook.json`,
              criterionId: 'c1',
              contentPath: 'guide.pdf',
              resourceHash: 'a'.repeat(64),
              minimumConfirmations: 1,
            },
          },
        };
        const offer = parseContractFaithfulOffer('accepted', 'active');
        view.items = [
          {
            id: `${locksListing.id}:variant_42`,
            listingId: locksListing.id,
            variantId: 'variant_42',
            quantity: 1,
            variantIdentity: variantIdentityKey({ id: 'variant_42', options: { size: '42' } }),
            listing: locksListing,
          },
          {
            id: `${locksListing.id}:award-1`,
            listingId: locksListing.id,
            variantId: 'variant_42',
            quantity: 1,
            awardId: offer.award?.id,
            pricingSource: 'offer',
            listing: locksListing,
          },
        ];
        view.offers = [offer];

        render(<MarketplaceCart />);

        expect(screen.getAllByTestId('marketplace-cart-line-locks-unavailable')).toHaveLength(2);
        expect(screen.queryByRole('button', { name: /Increase Encrypted Guide quantity/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Checkout' })).not.toBeInTheDocument();
        for (const button of screen.getAllByRole('button', { name: 'Checkout' })) {
          expect(button).toBeDisabled();
        }
        expect(
          screen.getAllByText('Digital items unlocked through Locks are not available in this deployment.').length,
        ).toBeGreaterThanOrEqual(1);
      } finally {
        setStoreSeller(undefined);
      }
    });
  });
});
