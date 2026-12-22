import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supportsFieldSizing, useFieldSizingFallback } from './useFieldSizingFallback';

function textareaWithScrollHeight(scrollHeight: number) {
  const element = document.createElement('textarea');
  element.style.borderTopWidth = '1px';
  element.style.borderBottomWidth = '1px';
  element.style.borderStyle = 'solid';
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  document.body.append(element);
  return element;
}

describe('useFieldSizingFallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('sizes the textarea to its text plus borders where field-sizing is unsupported', () => {
    vi.stubGlobal('CSS', { supports: () => false });
    const element = textareaWithScrollHeight(240);
    const { rerender } = renderHook(({ value }) => useFieldSizingFallback({ current: element }, value, true), {
      initialProps: { value: 'one line' },
    });
    expect(element.style.height).toBe('242px');

    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => 96 });
    rerender({ value: 'short' });
    expect(element.style.height).toBe('98px');
  });

  it('leaves the height to CSS where field-sizing is supported', () => {
    vi.stubGlobal('CSS', {
      supports: (property: string, value: string) => property === 'field-sizing' && value === 'content',
    });
    const element = textareaWithScrollHeight(240);
    renderHook(() => useFieldSizingFallback({ current: element }, 'text', true));
    expect(supportsFieldSizing()).toBe(true);
    expect(element.style.height).toBe('');
  });

  it('does nothing when not enabled', () => {
    vi.stubGlobal('CSS', { supports: () => false });
    const element = textareaWithScrollHeight(240);
    renderHook(() => useFieldSizingFallback({ current: element }, 'text', false));
    expect(element.style.height).toBe('');
  });
});
