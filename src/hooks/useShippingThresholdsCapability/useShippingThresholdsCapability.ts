'use client';

import { useEffect, useState } from 'react';
import { CommerceController } from '@/controllers/commerce/commerce';

async function readCapability(): Promise<boolean> {
  try {
    return (await CommerceController.fetchShippingThresholdsAvailable()) === true;
  } catch {
    return false;
  }
}

/**
 * Whether the deployment's `/health` advertises `capabilities.shipping_thresholds`.
 * Fails closed (`false`) while loading, when omitted, or when `/health` cannot be
 * read, so sellers cannot author threshold rates against an older deployment.
 */
export function useShippingThresholdsCapability(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    void readCapability().then((next) => {
      if (active) setAvailable(next);
    });
    return () => {
      active = false;
    };
  }, []);
  return available;
}
