'use client';

import * as React from 'react';
import { Container } from '@/atoms/Container/Container';
import { useAvatarUrl } from '@/hooks/useAvatarUrl/useAvatarUrl';
import { useCurrentUserProfile } from '@/hooks/useCurrentUserProfile/useCurrentUserProfile';
import { SearchInput } from '@/organisms/SearchInput/SearchInput';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useNotificationStore } from '@/stores/notification/notification.store';
import { HeaderNavigationButtons } from '../Header/Header';

export const HeaderSignIn = ({ ...props }: React.HTMLAttributes<HTMLDivElement>) => {
  const { userDetails, currentUserPubky } = useCurrentUserProfile();
  const avatarImage = useAvatarUrl(currentUserPubky ? userDetails : null, userDetails?.indexed_at);
  const unreadNotifications = useNotificationStore((state) => state.selectMarketplaceUnread());
  const storeMode = useStoreState().kind !== 'off';

  return (
    <Container className="min-w-0 flex-1 flex-row items-center justify-end gap-3" {...props}>
      {/* Social search (posts, people, tags) lives on the social host. A store searches nothing:
          its one shop is the catalogue. */}
      {!storeMode && <SearchInput />}
      <HeaderNavigationButtons
        avatarImage={avatarImage}
        avatarName={userDetails?.name}
        avatarSeed={currentUserPubky || userDetails?.name || 'user'}
        counter={unreadNotifications}
      />
    </Container>
  );
};
