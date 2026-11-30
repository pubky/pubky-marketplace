'use client';

import { type RefObject, useLayoutEffect } from 'react';

/** True where the browser sizes a textarea to its text from CSS alone (`field-sizing: content`). */
export function supportsFieldSizing(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
}

/**
 * Sizes a textarea to its text where `field-sizing: content` is not supported (Firefox), so a field meant to grow
 * does not stay at its `rows` height. Its `min-height` and `max-height` still bound the result, and past the
 * ceiling the text scrolls. Does nothing where the CSS property works, or when `enabled` is false.
 */
export function useFieldSizingFallback(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string | undefined,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element || supportsFieldSizing()) return;
    // Collapse first so scrollHeight reports the text's height, not the current box; min-height still applies.
    element.style.height = '0px';
    const style = getComputedStyle(element);
    const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    element.style.height = `${element.scrollHeight + borders}px`;
  }, [ref, value, enabled]);
}
