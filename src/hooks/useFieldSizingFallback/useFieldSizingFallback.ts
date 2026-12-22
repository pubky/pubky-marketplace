'use client';

import { type RefObject, useLayoutEffect } from 'react';

/** True where the browser sizes a textarea to its text from CSS alone (`field-sizing: content`). */
export function supportsFieldSizing(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
}

function sizeToText(element: HTMLTextAreaElement) {
  // Collapse first so scrollHeight reports the text's height, not the current box; min-height still applies.
  element.style.height = '0px';
  const style = getComputedStyle(element);
  const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  element.style.height = `${element.scrollHeight + borders}px`;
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
  const needsFallback = enabled && !supportsFieldSizing();

  useLayoutEffect(() => {
    if (needsFallback && ref.current) sizeToText(ref.current);
  }, [ref, value, needsFallback]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!needsFallback || !element) return;

    let width = element.getBoundingClientRect().width;
    let frame = 0;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            // Only a width change can rewrap the same text. Ignore our own height writes.
            const nextWidth = element.getBoundingClientRect().width;
            if (nextWidth === width) return;
            width = nextWidth;
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => sizeToText(element));
          });
    observer?.observe(element, { box: 'border-box' });

    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      element.style.removeProperty('height');
    };
  }, [ref, needsFallback]);
}
