import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as runtime from '@/libs/runtime-config/runtime-config';
import portuguese from '../../messages/pt-PT.json';
import { useFallbackDocument } from './fallback-document';
import { LANGUAGE_COOKIE } from './locales';

afterEach(() => {
  vi.restoreAllMocks();
  document.cookie = LANGUAGE_COOKIE + '=; Path=/; Max-Age=0';
});

it('uses the selected RouteError catalog without an intl provider', () => {
  document.cookie = LANGUAGE_COOKIE + '=pt-PT; Path=/';
  const { result } = renderHook(() => useFallbackDocument());
  expect(result.current).toEqual({ locale: 'pt-PT', ...portuguese.RouteError });
});

it('uses European Portuguese for a Brazilian browser with a saved Brazilian preference', () => {
  document.cookie = LANGUAGE_COOKIE + '=pt-BR; Path=/';
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['pt-BR']);
  const { result } = renderHook(() => useFallbackDocument());
  expect(result.current).toEqual({ locale: 'pt-PT', ...portuguese.RouteError });
});

it('uses the deployment language when the browser has no supported language', () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr']);
  vi.spyOn(runtime, 'getLocale').mockReturnValue('pt_PT');
  const { result } = renderHook(() => useFallbackDocument());
  expect(result.current).toEqual({ locale: 'pt-PT', ...portuguese.RouteError });
});

it('still renders in English when the broken layout could not provide deployment config', () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr']);
  vi.spyOn(runtime, 'getLocale').mockImplementation(() => {
    throw new Error('Layout failed');
  });
  const { result } = renderHook(() => useFallbackDocument());
  expect(result.current.locale).toBe('en-US');
});
