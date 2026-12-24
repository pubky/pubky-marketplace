import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { TagController } from '@/controllers/tag/tag';
import type { MarketplaceReviewsState } from '@/hooks/useMarketplaceReviews/useMarketplaceReviews';
import { setAttestorProfileKeyWindows } from '@/libs/commerce/attestor-key-windows';
import { type ReviewOutcome, reviewOutcomeKey } from '@/libs/commerce/attestor-records';
import type { MarketplaceReviewFilter } from '@/libs/commerce/review-filter';
import { resetRuntimeConfigForTests } from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import type { CommerceIndexedReview } from '@/models/commerce/commerce.schema';
import { useAuthStore } from '@/stores/auth/auth.store';
import { createCommerceListingFixture } from '@/test/fixtures/commerce/commerce';
import { TEST_TRUSTED_ATTESTOR } from '@/test/fixtures/commerce/trusted-attestors';
import { setSocialHost } from '@/test-utils/social-host';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceReviewsSection } from './MarketplaceReviewsSection';

const SELLER = 's'.repeat(52);
const REVIEWER = 'a'.repeat(52);

const REVIEW: CommerceIndexedReview = {
  reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEKG',
  uri: `pubky://${REVIEWER}/pub/pubky.app/marketplace/v1/reviews/8Z8CWH8NVYQY39ZEBFGKQWWEKG`,
  reviewerId: REVIEWER,
  subjectId: SELLER,
  listingOwnerId: SELLER,
  listingId: 'rangefinder_camera',
  role: 'buyer_reviewing_seller',
  ratingOverall: 5,
  text: 'Exactly as described.',
  verified: true,
  attestorId: TEST_TRUSTED_ATTESTOR.pubky,
  editedLate: false,
  createdAt: '2026-08-10T12:00:00.000Z',
  updatedAt: '2026-08-10T12:00:00.000Z',
  revision: 1,
  moderation: null,
  response: null,
};

const listed = vi.hoisted(
  (): {
    reviews: CommerceIndexedReview[] | null;
    sort: string;
    sortSupported: boolean;
    isReordering: boolean;
    hasMore: boolean;
    setSort: (sort: string) => void;
    filter: MarketplaceReviewFilter;
    filtersAvailable: boolean;
    filterRejected: boolean;
    setFilter: (filter: MarketplaceReviewFilter) => void;
  } => ({
    reviews: null,
    sort: 'newest',
    sortSupported: true,
    isReordering: false,
    hasMore: false,
    setSort: () => undefined,
    filter: { kind: 'all' },
    filtersAvailable: false,
    filterRejected: false,
    setFilter: () => undefined,
  }),
);

function listedState(): MarketplaceReviewsState {
  return {
    status: 'ok',
    reviews: listed.isReordering ? [] : (listed.reviews ?? [REVIEW]),
    isFetching: false,
    isReordering: listed.isReordering,
    hasMore: listed.hasMore,
    loadMore: vi.fn(),
    sort: listed.sort as MarketplaceReviewsState['sort'],
    setSort: (sort) => listed.setSort(sort),
    sortSupported: listed.sortSupported,
    filter: listed.filter,
    setFilter: (filter) => listed.setFilter(filter),
    filtersAvailable: listed.filtersAvailable,
    filterSummary: null,
    filterRejected: listed.filterRejected,
  };
}

const reportDialog = vi.hoisted((): { review: unknown } => ({ review: null }));

vi.mock('@/organisms/DialogReportPost/DialogReportPost', () => ({
  DialogReportPost: ({ open, review }: { open: boolean; review: unknown }) => {
    reportDialog.review = review;
    return open ? <div data-testid="report-dialog" /> : null;
  },
}));

// The menu's sign-in gate is useRequireAuth's own concern; here the reader is signed in.
vi.mock('@/hooks/useRequireAuth/useRequireAuth', () => ({
  useRequireAuth: () => ({ isAuthenticated: true, requireAuth: (action: () => unknown) => action() }),
}));

// No listing lookups reach the network: a storefront entry's listing resolves to nothing unless a test says otherwise.
beforeEach(() => {
  vi.spyOn(CommerceController, 'getOrFetchListingIfFound').mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MarketplaceReviewsSection reviewer link', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
  });

  afterEach(() => {
    setSocialHost(undefined);
  });

  it('links the reviewer to their Shop and public social profile by default', () => {
    render(<MarketplaceReviewsSection reviews={listedState()} />);

    expect(screen.getByRole('link', { name: `${REVIEWER.slice(0, 8)}…` })).toHaveAttribute(
      'href',
      `/marketplace/shop/${REVIEWER}`,
    );
    expect(screen.getByRole('link', { name: 'Profile on Pubky' })).toHaveAttribute(
      'href',
      `https://pubky.app/profile/${REVIEWER}`,
    );
  });

  it('links the reviewer to their shop, with their profile on the social host beside it, while on', () => {
    setSocialHost('https://pubky.app');
    render(<MarketplaceReviewsSection reviews={listedState()} />);

    expect(screen.getByRole('link', { name: `${REVIEWER.slice(0, 8)}…` })).toHaveAttribute(
      'href',
      `/marketplace/shop/${REVIEWER}`,
    );
    expect(screen.getByRole('link', { name: 'Profile on Pubky' })).toHaveAttribute(
      'href',
      `https://pubky.app/profile/${REVIEWER}`,
    );
  });
});

describe('MarketplaceReviewsSection on a storefront', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leads each review with its listing, even one no longer active', async () => {
    const lookup = vi.spyOn(CommerceController, 'getOrFetchListingIfFound').mockResolvedValue(
      createCommerceListingFixture({
        ownerPubky: SELLER,
        listingId: 'rangefinder_camera',
        title: 'Rangefinder camera',
        media: [],
        state: 'ended',
      }),
    );

    render(<MarketplaceReviewsSection reviews={listedState()} />);

    expect(await screen.findByRole('link', { name: 'Rangefinder camera' })).toHaveAttribute(
      'href',
      `/marketplace/listing/${SELLER}/rangefinder_camera`,
    );
    expect(lookup).toHaveBeenCalledWith(SELLER, 'rangefinder_camera');
    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
  });

  it('keeps the review of a deleted listing intact when its listing is not found', async () => {
    const lookup = vi.spyOn(CommerceController, 'getOrFetchListingIfFound').mockResolvedValue(null);

    render(<MarketplaceReviewsSection reviews={listedState()} />);

    await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith(SELLER, 'rangefinder_camera'));
    expect(screen.queryByRole('link', { name: 'Rangefinder camera' })).not.toBeInTheDocument();
    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
  });

  it('shows no listing on a listing page', () => {
    const lookup = vi.spyOn(CommerceController, 'getOrFetchListingIfFound');

    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('MarketplaceReviewsSection verification badge', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
  });

  afterEach(() => {
    listed.reviews = null;
  });

  function renderReview(overrides: Partial<CommerceIndexedReview>) {
    listed.reviews = [{ ...REVIEW, ...overrides }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
  }

  it('names the trusted attestor on the badge', () => {
    renderReview({ verified: true, attestorId: TEST_TRUSTED_ATTESTOR.pubky, createdAt: '2026-10-20T12:00:00.000Z' });

    expect(screen.getByText('Verified purchase · Pubky Market')).toBeInTheDocument();
  });

  it('does not vouch for a trusted key outside its window', () => {
    renderReview({ verified: true, attestorId: TEST_TRUSTED_ATTESTOR.pubky, createdAt: '2025-12-31T23:59:59.000Z' });

    expect(screen.getByText('Attested (unrecognized attestor)')).toBeInTheDocument();
    expect(screen.queryByText(/Verified purchase/)).not.toBeInTheDocument();
  });

  it("does not vouch for a review backdated into a retired key's window", () => {
    const envName = PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors;
    const suiteValue = process.env[envName];
    process.env[envName] = JSON.stringify([{ ...TEST_TRUSTED_ATTESTOR, validUntil: '2026-10-12' }]);
    resetRuntimeConfigForTests();
    try {
      renderReview({ verified: true, attestorId: TEST_TRUSTED_ATTESTOR.pubky, createdAt: '2026-09-15T12:00:00.000Z' });

      expect(screen.getByText('Attested (unrecognized attestor)')).toBeInTheDocument();
      expect(screen.queryByText(/Verified purchase/)).not.toBeInTheDocument();
    } finally {
      process.env[envName] = suiteValue;
      resetRuntimeConfigForTests();
    }
  });

  it('labels a valid signature from an unlisted key as unrecognized', () => {
    renderReview({ verified: true, attestorId: 'x'.repeat(52), createdAt: '2026-10-20T12:00:00.000Z' });

    expect(screen.getByText('Attested (unrecognized attestor)')).toBeInTheDocument();
  });

  it('labels an unverified review from a trusted key as unverified', () => {
    renderReview({ verified: false, attestorId: TEST_TRUSTED_ATTESTOR.pubky, createdAt: '2026-10-20T12:00:00.000Z' });

    expect(screen.getByText('Unverified')).toBeInTheDocument();
  });
});

describe('MarketplaceReviewsSection moderation', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
  });

  afterEach(() => {
    listed.reviews = null;
  });

  it('keeps the stars of a review whose text moderation hid and shows the reason instead of the text', () => {
    listed.reviews = [
      { ...REVIEW, ratingOverall: 2, text: '', moderation: { state: 'text_hidden', reason: 'hatespeech' } },
    ];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByText('Hidden by Pubky Market moderation · Reason: Hate speech')).toBeInTheDocument();
    expect(screen.getByLabelText('Rated 2.0 out of 5')).toBeInTheDocument();
    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();
  });

  it('shows the neutral reason for a moderator label this build does not know', () => {
    listed.reviews = [{ ...REVIEW, text: '', moderation: { state: 'text_hidden', reason: 'new_label' } }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(
      screen.getByText('Hidden by Pubky Market moderation · Reason: Breaks the Pubky Market rules'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/new_label/)).not.toBeInTheDocument();
  });

  it('never shows text on a moderated review, even if the index sent some', () => {
    listed.reviews = [{ ...REVIEW, moderation: { state: 'text_hidden', reason: 'hatespeech' } }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.queryByText('Exactly as described.')).not.toBeInTheDocument();
  });

  it('puts an excluded review in the not-counted group, after the counted ones', () => {
    listed.reviews = [
      {
        ...REVIEW,
        reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEKH',
        text: '',
        moderation: { state: 'excluded', reason: 'review_fraud' },
      },
      REVIEW,
    ];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const group = screen.getByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('1 not counted')).toBeInTheDocument();
    expect(within(group).getByText('Excluded by Pubky Market moderation (fraud)')).toBeInTheDocument();
    expect(within(group).queryByText('Exactly as described.')).not.toBeInTheDocument();
    const items = document.querySelectorAll('[data-cy="marketplace-review-item"]');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Exactly as described.');
    expect(group).toContainElement(items[1] as HTMLElement);
  });

  it('shows only the not-counted group when every review is excluded', () => {
    listed.reviews = [{ ...REVIEW, text: '', moderation: { state: 'excluded', reason: 'review_fraud' } }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByText('1 not counted')).toBeInTheDocument();
    expect(screen.queryByText('No reviews yet')).not.toBeInTheDocument();
  });

  it('treats a review the index sent without a moderation field as not moderated', () => {
    const { moderation: _omitted, ...legacy } = REVIEW;
    listed.reviews = [legacy as CommerceIndexedReview];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
    expect(screen.queryByTestId('marketplace-review-moderated')).not.toBeInTheDocument();
    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();
  });
});

describe('MarketplaceReviewsSection counting', () => {
  const envName = PUBKY_RUNTIME_ENV_NAMES.marketplaceTrustedAttestors;
  let suiteValue: string | undefined;

  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
    suiteValue = process.env[envName];
  });

  afterEach(() => {
    listed.reviews = null;
    process.env[envName] = suiteValue;
    resetRuntimeConfigForTests();
  });

  function retireTrustedKey(validUntil: string) {
    process.env[envName] = JSON.stringify([{ ...TEST_TRUSTED_ATTESTOR, validUntil }]);
    resetRuntimeConfigForTests();
  }

  function reviewItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[data-cy="marketplace-review-item"]')];
  }

  it('lists counted reviews first, then unverified and unrecognized ones as not counted', () => {
    listed.reviews = [
      { ...REVIEW, reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEK1', text: 'No attestation.', verified: false, attestorId: null },
      { ...REVIEW, reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEK2', text: 'Unknown key.', attestorId: 'x'.repeat(52) },
      REVIEW,
    ];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const group = screen.getByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('2 not counted')).toBeInTheDocument();
    const items = reviewItems();
    expect(items[0]).toHaveTextContent('Exactly as described.');
    expect(group).not.toContainElement(items[0] as HTMLElement);
    expect(within(group).getByText('No attestation.')).toBeInTheDocument();
    expect(within(group).getByText('Unknown key.')).toBeInTheDocument();
  });

  it("checks a retired key's window against the attestation iat when the index serves it", () => {
    retireTrustedKey('2026-10-12');
    listed.reviews = [
      // Signed inside the window, written later: counted on its iat.
      { ...REVIEW, createdAt: '2026-10-15T12:00:00.000Z', iat: Date.parse('2026-09-15T12:00:00Z') / 1000 },
      // Signed after retirement, backdated into the window: not counted.
      {
        ...REVIEW,
        reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEK3',
        text: 'Backdated.',
        createdAt: '2026-09-01T12:00:00.000Z',
        iat: Date.parse('2026-10-13T12:00:00Z') / 1000,
      },
    ];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const [counted] = reviewItems();
    expect(counted).toHaveTextContent('Exactly as described.');
    expect(within(counted as HTMLElement).getByText('Verified purchase · Pubky Market')).toBeInTheDocument();
    const group = screen.getByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('Backdated.')).toBeInTheDocument();
    expect(within(group).getByText('Attested (unrecognized attestor)')).toBeInTheDocument();
  });

  it('falls back to the fail-closed record time for an entry without iat', () => {
    retireTrustedKey('2026-10-12');
    listed.reviews = [{ ...REVIEW, createdAt: '2026-09-15T12:00:00.000Z', iat: null }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByText('1 not counted')).toBeInTheDocument();
    expect(screen.getByText('Attested (unrecognized attestor)')).toBeInTheDocument();
  });

  it('counts a review whose text moderation hid', () => {
    listed.reviews = [{ ...REVIEW, text: '', moderation: { state: 'text_hidden', reason: 'hatespeech' } }];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();
  });
});

describe('MarketplaceReviewsSection sort', () => {
  const SECOND: CommerceIndexedReview = { ...REVIEW, reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEKH', text: 'Second review.' };

  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    Element.prototype.setPointerCapture = vi.fn();
  });

  beforeEach(() => {
    listed.reviews = [REVIEW, SECOND];
  });

  afterEach(() => {
    listed.reviews = null;
    listed.sort = 'newest';
    listed.sortSupported = true;
    listed.isReordering = false;
    listed.hasMore = false;
    listed.setSort = () => undefined;
  });

  it('shows the sort to a signed-out visitor, on Newest, above the list', () => {
    useAuthStore.setState({ currentUserPubky: null });
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const sort = screen.getByRole('combobox', { name: 'Sort reviews' });
    expect(sort).toHaveTextContent('Newest');
    const firstReview = document.querySelector('[data-cy="marketplace-review-item"]') as HTMLElement;
    expect(sort.compareDocumentPosition(firstReview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers Newest, Highest-value purchases, Highest rated and Lowest rated', async () => {
    const user = userEvent.setup();
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    await user.click(screen.getByRole('combobox', { name: 'Sort reviews' }));

    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Newest',
      'Highest-value purchases',
      'Highest rated',
      'Lowest rated',
    ]);
  });

  it.each([
    ['Highest-value purchases', 'value'],
    ['Highest rated', 'rating_desc'],
    ['Lowest rated', 'rating_asc'],
  ])('chooses %s as the %s order', async (label, sort) => {
    const setSort = vi.fn();
    listed.setSort = setSort;
    const user = userEvent.setup();
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    await user.click(screen.getByRole('combobox', { name: 'Sort reviews' }));
    await user.click(await screen.findByRole('option', { name: label }));

    expect(setSort).toHaveBeenCalledWith(sort);
  });

  it('shows the chosen order on the control', () => {
    listed.sort = 'rating_asc';
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByRole('combobox', { name: 'Sort reviews' })).toHaveTextContent('Lowest rated');
  });

  it('hides the sort when the index cannot sort', () => {
    listed.sortSupported = false;
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.queryByRole('combobox', { name: 'Sort reviews' })).not.toBeInTheDocument();
    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
  });

  it('offers no sort for a single review, until another page may exist', () => {
    listed.reviews = [REVIEW];
    const { unmount } = render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
    expect(screen.queryByRole('combobox', { name: 'Sort reviews' })).not.toBeInTheDocument();
    unmount();

    listed.hasMore = true;
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
    expect(screen.getByRole('combobox', { name: 'Sort reviews' })).toBeInTheDocument();
  });

  it('keeps the control and shows a list skeleton, not "No reviews yet", while a new order loads', () => {
    listed.isReordering = true;
    listed.sort = 'value';
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.getByRole('combobox', { name: 'Sort reviews' })).toHaveTextContent('Highest-value purchases');
    expect(screen.getByTestId('marketplace-reviews-list-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('No reviews yet')).not.toBeInTheDocument();
    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();
  });

  it('lists the reviews in the order the index served them, with the moderation placeholder and the not-counted group unchanged', () => {
    listed.sort = 'rating_desc';
    listed.reviews = [
      { ...REVIEW, reviewId: 'r5', ratingOverall: 5, text: 'Five stars.' },
      {
        ...REVIEW,
        reviewId: 'r2',
        ratingOverall: 2,
        text: '',
        moderation: { state: 'text_hidden', reason: 'hatespeech' },
      },
      {
        ...REVIEW,
        reviewId: 'r1',
        ratingOverall: 1,
        text: '',
        moderation: { state: 'excluded', reason: 'review_fraud' },
      },
      { ...REVIEW, reviewId: 'r4', ratingOverall: 4, verified: false, attestorId: null, text: 'Unverified four.' },
    ];
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const group = screen.getByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('2 not counted')).toBeInTheDocument();
    expect(within(group).getByText('Excluded by Pubky Market moderation (fraud)')).toBeInTheDocument();
    expect(within(group).getByText('Unverified four.')).toBeInTheDocument();
    const items = [...document.querySelectorAll('[data-cy="marketplace-review-item"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Five stars.'),
      expect.stringContaining('Hidden by Pubky Market moderation · Reason: Hate speech'),
      expect.stringContaining('Excluded by Pubky Market moderation (fraud)'),
      expect.stringContaining('Unverified four.'),
    ]);
    expect(group).toContainElement(items[2] as HTMLElement);
    expect(group).toContainElement(items[3] as HTMLElement);
    expect(screen.getByLabelText('Rated 2.0 out of 5')).toBeInTheDocument();
  });
});

describe('MarketplaceReviewsSection reviewer chips', () => {
  const VIEWER = 'v'.repeat(52);
  const SECOND: CommerceIndexedReview = { ...REVIEW, reviewId: '8Z8CWH8NVYQY39ZEBFGKQWWEKH', text: 'Second review.' };

  beforeEach(() => {
    listed.reviews = [REVIEW, SECOND];
    listed.filtersAvailable = true;
    listed.setFilter = vi.fn();
    vi.spyOn(TagController, 'getViewerUserTagLabels').mockResolvedValue([]);
    useAuthStore.setState({ currentUserPubky: VIEWER });
  });

  afterEach(() => {
    listed.reviews = null;
    listed.filter = { kind: 'all' };
    listed.filtersAvailable = false;
    listed.filterRejected = false;
    listed.hasMore = false;
    listed.isReordering = false;
    listed.setFilter = () => undefined;
  });

  const renderSection = () =>
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

  it('offers All, People I follow, My network and Tagged by me to a signed-in viewer, above the list', () => {
    renderSection();

    const chips = screen.getByRole('group', { name: 'Filter reviews' });
    expect(within(chips).getByRole('radio', { name: 'All' })).toBeChecked();
    expect(within(chips).getByRole('radio', { name: 'People I follow' })).not.toBeChecked();
    expect(within(chips).getByRole('radio', { name: 'My network' })).not.toBeChecked();
    expect(within(chips).getByRole('button', { name: /Tagged by me/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('combobox', { name: 'Sort reviews' })).toBeInTheDocument();
    const firstReview = document.querySelector('[data-cy="marketplace-review-item"]') as HTMLElement;
    expect(chips.compareDocumentPosition(firstReview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers no chips to a signed-out visitor, who keeps the sort', () => {
    listed.filtersAvailable = false;
    useAuthStore.setState({ currentUserPubky: null });
    renderSection();

    expect(screen.queryByTestId('marketplace-reviews-filter')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Sort reviews' })).toBeInTheDocument();
  });

  it('offers no chips once the index showed it cannot filter, and still lists the reviews', () => {
    listed.filtersAvailable = false;
    renderSection();

    expect(screen.queryByTestId('marketplace-reviews-filter')).not.toBeInTheDocument();
    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
  });

  it('offers no chips on a seller with no review at all', () => {
    listed.reviews = [];
    renderSection();

    expect(screen.queryByTestId('marketplace-reviews-filter')).not.toBeInTheDocument();
  });

  it.each([
    ['People I follow', { kind: 'following' }],
    ['My network', { kind: 'wot' }],
  ])('chooses %s as its filter', async (name, expected) => {
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole('radio', { name }));

    expect(listed.setFilter).toHaveBeenCalledWith(expected);
  });

  it('marks the active chip, and choosing it again returns to All', async () => {
    listed.filter = { kind: 'following' };
    const user = userEvent.setup();
    renderSection();

    expect(screen.getByRole('radio', { name: 'People I follow' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).not.toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'People I follow' }));

    expect(listed.setFilter).toHaveBeenCalledWith({ kind: 'all' });
  });

  it('marks Tagged by me with the number of labels while labels are applied', () => {
    listed.filter = { kind: 'tagged', labels: ['bitcoin', 'camera'] };
    renderSection();

    const tagged = screen.getByRole('button', { name: /Tagged by me/ });
    expect(tagged).toHaveAttribute('aria-pressed', 'true');
    expect(tagged).toHaveTextContent('Tagged by me· 2');
    expect(screen.getByRole('radio', { name: 'All' })).not.toBeChecked();
  });

  it('says so, with the index note and a way back, when a filter matches no review', async () => {
    listed.filter = { kind: 'wot' };
    listed.reviews = [];
    const user = userEvent.setup();
    renderSection();

    const notice = screen.getByTestId('marketplace-reviews-filter-notice');
    expect(notice).toHaveTextContent('No reviews match this filter.');
    expect(notice).toHaveTextContent('people on other homeservers are not included');
    expect(screen.queryByText('No reviews yet')).not.toBeInTheDocument();
    expect(screen.getByTestId('marketplace-reviews-filter')).toBeInTheDocument();

    await user.click(within(notice).getByRole('button', { name: 'Show all reviews' }));

    expect(listed.setFilter).toHaveBeenCalledWith({ kind: 'all' });
  });

  it('shows the index refusal instead of a list, and keeps the chips', async () => {
    listed.filter = { kind: 'tagged', labels: ['bad'] };
    listed.reviews = [];
    listed.filterRejected = true;
    const user = userEvent.setup();
    renderSection();

    expect(screen.getByTestId('marketplace-reviews-filter-notice')).toHaveTextContent(
      'The review index could not apply this filter',
    );
    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();
    expect(screen.getByTestId('marketplace-reviews-filter')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all reviews' }));

    expect(listed.setFilter).toHaveBeenCalledWith({ kind: 'all' });
  });

  it('shows a skeleton, with the chips kept, while a new filter loads', () => {
    listed.filter = { kind: 'following' };
    listed.isReordering = true;
    renderSection();

    expect(screen.getByTestId('marketplace-reviews-list-skeleton')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'People I follow' })).toBeChecked();
    expect(screen.queryByTestId('marketplace-reviews-filter-notice')).not.toBeInTheDocument();
  });

  it('keeps the moderation placeholder and the not-counted group as they are under a chip', () => {
    listed.filter = { kind: 'following' };
    listed.reviews = [
      { ...REVIEW, reviewId: 'r5', text: 'Five stars.' },
      { ...REVIEW, reviewId: 'r2', text: '', moderation: { state: 'text_hidden', reason: 'hatespeech' } },
      { ...REVIEW, reviewId: 'r1', text: '', moderation: { state: 'excluded', reason: 'review_fraud' } },
    ];
    renderSection();

    const group = screen.getByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('1 not counted')).toBeInTheDocument();
    expect(within(group).getByText('Excluded by Pubky Market moderation (fraud)')).toBeInTheDocument();
    expect(screen.getByText('Hidden by Pubky Market moderation · Reason: Hate speech')).toBeInTheDocument();
  });

  it('applies the picked labels from the Tagged by me picker', async () => {
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole('button', { name: /Tagged by me/ }));
    await user.type(await screen.findByLabelText('Add a tag'), 'Camera{Enter}');
    await user.click(screen.getByTestId('marketplace-review-tag-apply'));

    expect(listed.setFilter).toHaveBeenCalledWith({ kind: 'tagged', labels: ['camera'] });
    await waitFor(() => expect(screen.queryByTestId('marketplace-review-tag-picker')).not.toBeInTheDocument());
  });
});

describe('MarketplaceReviewsSection Report review', () => {
  afterEach(() => {
    listed.reviews = null;
  });

  it('offers Report review in the review menu and opens the report dialog with the review as its target', async () => {
    useAuthStore.setState({ currentUserPubky: 'r'.repeat(52) });
    const user = userEvent.setup();
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    await user.click(screen.getByRole('button', { name: 'Review actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Report review' }));

    expect(await screen.findByTestId('report-dialog')).toBeInTheDocument();
    expect(reportDialog.review).toEqual({
      reviewUri: REVIEW.uri,
      reviewerPubky: REVIEWER,
      sellerPubky: SELLER,
      listingId: 'rangefinder_camera',
    });
  });

  it("doesn't offer the reviewer a report of their own review", () => {
    useAuthStore.setState({ currentUserPubky: REVIEWER });
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(screen.queryByRole('button', { name: 'Review actions' })).not.toBeInTheDocument();
  });

  it('offers no report and no reviewer profile link in a store, which serves neither', () => {
    setStoreSeller(SELLER);
    try {
      useAuthStore.setState({ currentUserPubky: 'r'.repeat(52) });
      render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

      expect(screen.queryByRole('button', { name: 'Review actions' })).not.toBeInTheDocument();
      expect(screen.getByText(`${REVIEWER.slice(0, 8)}…`).closest('a')).toBeNull();
    } finally {
      setStoreSeller(undefined);
    }
  });
});

describe('MarketplaceReviewsSection attestor notes', () => {
  const ORDER_REF = 'ab'.repeat(32);
  const OTHER_ORDER_REF = 'cd'.repeat(32);
  const IAT = Date.parse('2026-08-10T12:00:00Z') / 1000;
  const attested = (overrides: Partial<CommerceIndexedReview> = {}): CommerceIndexedReview => ({
    ...REVIEW,
    orderRef: ORDER_REF,
    iat: IAT,
    ...overrides,
  });
  const outcomesOf = (entries: [string, ReviewOutcome[]][]) =>
    new Map(entries.map(([orderRef, outcomes]) => [reviewOutcomeKey(TEST_TRUSTED_ATTESTOR.pubky, orderRef), outcomes]));

  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
  });

  afterEach(() => {
    listed.reviews = null;
    listed.sort = 'newest';
  });

  function reviewItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[data-cy="marketplace-review-item"]')];
  }

  /** Each review as it reads without its notes: text, stars, and whether it sits in the not-counted group. */
  function shape() {
    const group = screen.queryByTestId('marketplace-reviews-not-counted');
    return reviewItems().map((item) => {
      const clone = item.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[data-testid^="marketplace-review-outcome-"]').forEach((note) => note.remove());
      return {
        text: clone.textContent,
        rating: item.querySelector('[role="img"]')?.getAttribute('aria-label'),
        notCounted: group?.contains(item) ?? false,
      };
    });
  }

  it('shows a Refunded note with its date beside the review, named after the attestor', async () => {
    listed.reviews = [attested()];
    vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(
      outcomesOf([[ORDER_REF, [{ kind: 'refunded', on: '2026-10-14' }]]]),
    );
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    const note = await screen.findByTestId('marketplace-review-outcome-refunded');

    expect(note).toHaveTextContent('Refunded');
    expect(note).toHaveTextContent('Oct 14, 2026');
    expect(note).toHaveAttribute('title', expect.stringContaining('Pubky Market recorded this order as refunded'));
    expect(screen.queryByTestId('marketplace-review-outcome-returned')).not.toBeInTheDocument();
  });

  it('shows a Returned note, and both notes once each with their own date', async () => {
    listed.reviews = [attested(), attested({ reviewId: 'r2', orderRef: OTHER_ORDER_REF, text: 'Second.' })];
    vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(
      outcomesOf([
        [ORDER_REF, [{ kind: 'returned', on: '2026-10-12' }]],
        [
          OTHER_ORDER_REF,
          [
            { kind: 'refunded', on: '2026-10-20' },
            { kind: 'returned', on: '2026-10-12' },
          ],
        ],
      ]),
    );
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    await waitFor(() => expect(screen.getAllByTestId('marketplace-review-outcome-returned')).toHaveLength(2));
    const [first, second] = reviewItems() as [HTMLElement, HTMLElement];
    expect(within(first).getByTestId('marketplace-review-outcome-returned')).toHaveTextContent('Oct 12, 2026');
    expect(within(first).queryByTestId('marketplace-review-outcome-refunded')).not.toBeInTheDocument();
    expect(within(second).getAllByTestId(/marketplace-review-outcome-/)).toHaveLength(2);
    expect(within(second).getByTestId('marketplace-review-outcome-refunded')).toHaveTextContent('Oct 20, 2026');
  });

  it('shows no note, and no error, when the index has none or has no such route', async () => {
    listed.reviews = [attested()];
    const read = vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(new Map());
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    expect(screen.queryByTestId(/marketplace-review-outcome-/)).not.toBeInTheDocument();
    expect(screen.getByText('Exactly as described.')).toBeInTheDocument();
  });

  it('never asks about an unverified or unrecognized review, so such a review gets no note', async () => {
    listed.reviews = [
      attested({ reviewId: 'r1', verified: false, attestorId: null, orderRef: null, text: 'Unverified.' }),
      attested({ reviewId: 'r2', attestorId: 'x'.repeat(52), text: 'Unknown key.' }),
    ];
    const read = vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(new Map());
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);

    expect(await screen.findByText('Unverified.')).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByTestId(/marketplace-review-outcome-/)).not.toBeInTheDocument();
  });

  it('moves a review the attestor profile narrowed away into the not-counted group, without its note', async () => {
    listed.reviews = [attested()];
    const read = vi
      .spyOn(CommerceController, 'fetchReviewOutcomes')
      .mockResolvedValue(outcomesOf([[ORDER_REF, [{ kind: 'refunded', on: '2026-10-14' }]]]));
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
    await screen.findByTestId('marketplace-review-outcome-refunded');
    expect(screen.queryByTestId('marketplace-reviews-not-counted')).not.toBeInTheDocument();

    act(() => {
      setAttestorProfileKeyWindows(TEST_TRUSTED_ATTESTOR.pubky, [
        { pubky: TEST_TRUSTED_ATTESTOR.pubky, validUntil: null, compromisedFrom: IAT - 1 },
      ]);
    });

    const group = await screen.findByTestId('marketplace-reviews-not-counted');
    expect(within(group).getByText('1 not counted')).toBeInTheDocument();
    expect(within(group).getByText('Exactly as described.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId(/marketplace-review-outcome-/)).not.toBeInTheDocument());
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('changes nothing but the notes: the reviews, their order, stars, groups and moderation stay as served', async () => {
    listed.sort = 'rating_desc';
    listed.reviews = [
      attested({ reviewId: 'r5', ratingOverall: 5, text: 'Five stars.' }),
      attested({
        reviewId: 'r2',
        orderRef: OTHER_ORDER_REF,
        ratingOverall: 2,
        text: '',
        moderation: { state: 'text_hidden', reason: 'hatespeech' },
      }),
      attested({ reviewId: 'r4', ratingOverall: 4, verified: false, attestorId: null, orderRef: null, text: 'Four.' }),
    ];
    const read = vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(new Map());
    const { unmount } = render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const without = shape();
    expect(without.map(({ rating }) => rating)).toEqual([
      'Rated 5.0 out of 5',
      'Rated 2.0 out of 5',
      'Rated 4.0 out of 5',
    ]);
    unmount();

    read.mockResolvedValue(
      outcomesOf([
        [ORDER_REF, [{ kind: 'refunded', on: '2026-10-14' }]],
        [OTHER_ORDER_REF, [{ kind: 'returned', on: '2026-10-12' }]],
      ]),
    );
    render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
    await waitFor(() => expect(screen.getAllByTestId(/marketplace-review-outcome-/)).toHaveLength(2));

    expect(shape()).toEqual(without);
    expect(screen.getByText('1 not counted')).toBeInTheDocument();
    expect(screen.getByText('Hidden by Pubky Market moderation · Reason: Hate speech')).toBeInTheDocument();
  });

  it('hides Profile on Pubky links on reviews in store mode', async () => {
    const { setStoreSeller } = await import('@/test-utils/store-mode');
    setStoreSeller('s'.repeat(52));
    listed.reviews = [attested({ reviewId: 'r-store', text: 'Great item.' })];
    vi.spyOn(CommerceController, 'fetchReviewOutcomes').mockResolvedValue(new Map());
    try {
      render(<MarketplaceReviewsSection reviews={listedState()} listingId="rangefinder_camera" />);
      expect(await screen.findByText('Great item.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Profile on Pubky' })).not.toBeInTheDocument();
    } finally {
      setStoreSeller(undefined);
    }
  });
});
