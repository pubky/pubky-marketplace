import type { CommerceFlowContext } from '@/libs/commerce/flow-copy';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { formatDateTime } from '@/libs/utils/dateTime';
import type { MarketplaceWatchAlertFeedItem } from '@/pipes/marketplaceWatch/marketplaceWatchAlert.types';

/**
 * Headline for a watch alert row. Phrasing only claims what the observation
 * itself established (see the detector's honesty rules): "outbid" appears
 * only for the alert kind the detector reserves for proven participation,
 * and state transitions are named from their actual endpoints.
 */
export function getWatchAlertHeadlineKey(item: MarketplaceWatchAlertFeedItem) {
  switch (item.kind) {
    case 'ending_soon':
      return 'auctionEndingSoon';
    case 'new_bid':
      return 'newBid';
    case 'outbid':
      return 'outbid';
    case 'price_change':
      return priceChangeHeadline(item);
    case 'state_change':
      return stateChangeHeadline(item);
  }
}

/** Secondary detail line: the observed values behind the headline, when present. */
export function getWatchAlertDetail(
  item: MarketplaceWatchAlertFeedItem,
  { text, locale }: CommerceFlowContext,
): string | null {
  switch (item.kind) {
    case 'ending_soon':
      return item.endsAt ? text('endsOn', { date: formatDateTime(new Date(item.endsAt), { locale }) }) : null;
    case 'new_bid':
    case 'outbid': {
      if (!item.currentAmount) return null;
      const amount = formatCommerceMoney(item.currentAmount, locale);
      return item.bidCount === null
        ? text('currentBid', { amount })
        : text('currentBidWithCount', { amount, count: item.bidCount });
    }
    case 'price_change':
      return item.previousAmount && item.currentAmount
        ? text('priceChange', {
            previous: formatCommerceMoney(item.previousAmount, locale),
            current: formatCommerceMoney(item.currentAmount, locale),
          })
        : null;
    case 'state_change':
      return item.previousState && item.nextState
        ? text('stateChange', {
            previous: text('listingState', { state: item.previousState }),
            current: text('listingState', { state: item.nextState }),
          })
        : null;
  }
}

function priceChangeHeadline(item: MarketplaceWatchAlertFeedItem) {
  if (item.previousAmount && item.currentAmount) {
    return item.currentAmount.amountMinor < item.previousAmount.amountMinor ? 'priceDropped' : 'priceIncreased';
  }
  return 'priceChanged';
}

function stateChangeHeadline(item: MarketplaceWatchAlertFeedItem) {
  switch (item.nextState) {
    case 'sold':
      return 'soldOut';
    case 'ended':
      return 'listingEnded';
    case 'removed':
      return 'listingRemoved';
    case 'paused':
      return 'unlisted';
    case 'active':
    case 'available':
      return 'relisted';
    default:
      return 'stateChanged';
  }
}
