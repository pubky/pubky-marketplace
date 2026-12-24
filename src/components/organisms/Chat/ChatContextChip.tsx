'use client';

import { useLiveQuery } from 'dexie-react-hooks';
import { Package, ReceiptText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingRoute } from '@/app/routes';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useStoreLinkServed } from '@/hooks/useStoreLinkServed/useStoreLinkServed';
import { getMarketplaceOrderRoute } from '@/libs/commerce/activity-links';
import { Logger } from '@/libs/logger/logger';
import { cn } from '@/libs/utils/utils';
import type { ChatContext } from '@/models/chat/chat.schema';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';

/**
 * What a message is about: the listing (title, linked) or the order (linked
 * to its card). Outside store mode the listing is looked up on the peer first
 * (buyer→seller), then on the viewer (seller→buyer). In store mode only the
 * claimed store seller's homeserver is queried, and links render only when the
 * store serves the destination route.
 */
export function ChatContextChip({
  context,
  peerPubky,
  className,
}: {
  context: ChatContext | null | undefined;
  peerPubky: string;
  className?: string;
}) {
  const ui = useTranslations('ChatContextChip');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const storeState = useStoreState();
  const isLinkServed = useStoreLinkServed();
  const storeSeller = storeState.kind === 'claimed' ? storeState.seller : null;
  const storeKind = storeState.kind;
  const listingId = context?.listingId ?? null;
  const listing = useLiveQuery(async () => {
    if (!listingId) return null;
    const owners =
      storeKind === 'off' ? [peerPubky, currentUserPubky] : storeKind === 'claimed' && storeSeller ? [storeSeller] : [];
    for (const owner of owners) {
      if (!owner) continue;
      try {
        const found = await CommerceController.getOrFetchListing(owner, listingId);
        if (found) return { owner, title: found.title };
      } catch (error) {
        Logger.debug('Chat context listing lookup failed', { error });
      }
    }
    return null;
  }, [listingId, peerPubky, currentUserPubky, storeKind, storeSeller]);

  if (!context?.listingId && !context?.orderId) return null;
  // Without commerce the listing and order pages lead nowhere: the chips still say what the chat is about,
  // as plain labels.
  const linked = getCommerceAdapterMode() !== 'unavailable';
  const listingHref =
    context.listingId && listing ? getMarketplaceListingRoute(listing.owner, context.listingId) : null;
  const orderHref = context.orderId ? getMarketplaceOrderRoute(context.orderId) : null;
  const chip =
    'inline-flex max-w-full items-center gap-1.5 rounded-full border border-brand/30 bg-brand/10 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-brand/20 [&_svg]:text-brand';
  return (
    <div className={cn('flex flex-wrap gap-2', className)} data-testid="chat-context-chip">
      {context.listingId ? (
        listing && listingHref && linked && isLinkServed(listingHref) ? (
          <Link href={listingHref} overrideDefaults className={chip}>
            <Package className="size-3.5 shrink-0" aria-hidden="true" />
            <Typography as="span" size="xs" className="truncate" overrideDefaults>
              {listing.title}
            </Typography>
          </Link>
        ) : listing ? (
          <span className={chip}>
            <Package className="size-3.5 shrink-0" aria-hidden="true" />
            <Typography as="span" size="xs" className="truncate" overrideDefaults>
              {listing.title}
            </Typography>
          </span>
        ) : (
          <span className={chip}>
            <Package className="size-3.5 shrink-0" aria-hidden="true" />
            <Typography as="span" size="xs" overrideDefaults>
              {ui('listing')}
            </Typography>
          </span>
        )
      ) : null}
      {context.orderId ? (
        orderHref && linked && isLinkServed(orderHref) ? (
          <Link href={orderHref} overrideDefaults className={chip}>
            <ReceiptText className="size-3.5 shrink-0" aria-hidden="true" />
            <Typography as="span" size="xs" overrideDefaults>
              {ui('order')} {context.orderId.slice(0, 8)}
            </Typography>
          </Link>
        ) : (
          <span className={chip}>
            <ReceiptText className="size-3.5 shrink-0" aria-hidden="true" />
            <Typography as="span" size="xs" overrideDefaults>
              {ui('order')} {context.orderId.slice(0, 8)}
            </Typography>
          </span>
        )
      ) : null}
    </div>
  );
}
