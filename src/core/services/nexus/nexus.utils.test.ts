import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCdnUrl, getNexusUrl } from '@/config/nexus';
import { ClientErrorCode, ServerErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { HttpMethod } from '@/libs/http/http.types';
import { PARSE_JSON_WITH_BODY_EXCERPT, parseResponseOrThrow } from '@/libs/http/response.utils';
import { Logger } from '@/libs/logger/logger';
import { mockResponse } from '@/test-utils/dom';
import { asOpaque } from '@/test-utils/type-assertions';
import {
  buildCdnUrl,
  buildNexusUrl,
  buildUrlWithQuery,
  createFetchOptions,
  fetchNexusIfFound,
  queryNexus,
  queryNexusIfFound,
} from './nexus.utils';

describe('nexus.utils', () => {
  describe('buildNexusUrl', () => {
    it('should build correct Nexus URL', () => {
      expect(buildNexusUrl('v0/users')).toBe(`${getNexusUrl()}/v0/users`);
    });
  });

  describe('buildCdnUrl', () => {
    it('should build correct CDN URL', () => {
      expect(buildCdnUrl('avatar/user123')).toBe(`${getCdnUrl()}/avatar/user123`);
    });
  });

  describe('buildUrlWithQuery', () => {
    it('should build URL with query parameters', () => {
      const result = buildUrlWithQuery({ baseRoute: 'v0/posts', params: { limit: 10, offset: 0 } });
      expect(result).toContain('limit=10');
      expect(result).toContain('offset=0');
    });

    it('should exclude path parameters from query string', () => {
      const result = buildUrlWithQuery({
        baseRoute: 'v0/posts',
        params: { post_id: '123', limit: 10 },
        excludeKeys: ['post_id'],
      });
      expect(result).not.toContain('post_id');
      expect(result).toContain('limit=10');
    });

    it('should exclude undefined and null values', () => {
      const result = buildUrlWithQuery({
        baseRoute: 'v0/posts',
        params: { limit: 10, offset: undefined, filter: null },
      });
      expect(result).toContain('limit=10');
      expect(result).not.toContain('offset');
      expect(result).not.toContain('filter');
    });
  });

  describe('createFetchOptions', () => {
    it('should create GET options with default headers', () => {
      const result = createFetchOptions({ method: HttpMethod.GET });
      expect(result.method).toBe('GET');
      expect(result.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(result.body).toBeUndefined();
    });

    it('should create POST options with body', () => {
      const body = JSON.stringify({ key: 'value' });
      const result = createFetchOptions({ method: HttpMethod.POST, body });
      expect(result.method).toBe('POST');
      expect(result.body).toBe(body);
    });
  });

  describe('parseResponseOrThrow', () => {
    const createMockResponse = (overrides: Partial<Response> = {}) =>
      mockResponse({
        status: 200,
        headers: asOpaque<Headers>({ get: vi.fn() }),
        text: vi.fn().mockResolvedValue(''),
        ...overrides,
      });

    it('should throw server error for 204 No Content with empty body', async () => {
      const response = createMockResponse({ status: 204, text: vi.fn().mockResolvedValue('') });
      await expect(parseResponseOrThrow(response, ErrorService.Nexus, 'testOp')).rejects.toMatchObject({
        category: ErrorCategory.Server,
        code: ServerErrorCode.INVALID_RESPONSE,
      });
    });

    it('should throw server error for empty text', async () => {
      const response = createMockResponse({ text: vi.fn().mockResolvedValue('') });
      await expect(parseResponseOrThrow(response, ErrorService.Nexus, 'testOp')).rejects.toMatchObject({
        category: ErrorCategory.Server,
        code: ServerErrorCode.INVALID_RESPONSE,
      });
    });

    it('should parse valid JSON response', async () => {
      const mockData = { id: '123', name: 'test' };
      const response = createMockResponse({
        text: vi.fn().mockResolvedValue(JSON.stringify(mockData)),
      });
      expect(await parseResponseOrThrow<typeof mockData>(response, ErrorService.Nexus, 'testOp')).toEqual(mockData);
    });

    it('should throw server error for invalid JSON', async () => {
      const response = createMockResponse({ text: vi.fn().mockResolvedValue('invalid json {') });
      await expect(parseResponseOrThrow(response, ErrorService.Nexus, 'testOp')).rejects.toMatchObject({
        category: ErrorCategory.Server,
        code: ServerErrorCode.INVALID_RESPONSE,
      });
    });

    it('does not put body text in error context unless includeBodyExcerpt is set', async () => {
      const sentinel = 'credential-looking-body-fragment';
      const leaked = createMockResponse({ text: vi.fn().mockResolvedValue(`{"token":"${sentinel}`) });
      const excerpted = createMockResponse({ text: vi.fn().mockResolvedValue(`{"token":"${sentinel}`) });

      const defaultError = await parseResponseOrThrow(leaked, ErrorService.Nexus, 'testOp').catch(
        (caught: unknown) => caught,
      );
      const excerptError = await parseResponseOrThrow(
        excerpted,
        ErrorService.Nexus,
        'testOp',
        undefined,
        PARSE_JSON_WITH_BODY_EXCERPT,
      ).catch((caught: unknown) => caught);

      expect(JSON.stringify((defaultError as { context?: unknown }).context)).not.toContain(sentinel);
      expect((defaultError as { context?: object }).context).not.toHaveProperty('responseText');
      expect((defaultError as { cause?: unknown }).cause).toBeUndefined();
      expect(JSON.stringify((excerptError as { context?: unknown }).context)).toContain(sentinel);
    });
  });

  describe('queryNexus', () => {
    const mockFetch = vi.fn();
    const createMockResponse = (overrides: Partial<Response> = {}) => ({
      ok: true,
      status: 200,
      headers: { get: vi.fn() },
      text: vi.fn().mockResolvedValue(''),
      ...overrides,
    });

    beforeEach(async () => {
      vi.clearAllMocks();
      global.fetch = mockFetch;
      // Clear query client cache between tests
      const { nexusQueryClient } = await import('./nexus.query-client');
      nexusQueryClient.clear();
    });

    it('should fetch and parse JSON response successfully', async () => {
      const mockData = { id: '123', name: 'test' };
      const url = 'https://example.com/api/test1';
      mockFetch.mockResolvedValueOnce(
        createMockResponse({ text: vi.fn().mockResolvedValue(JSON.stringify(mockData)) }),
      );

      const result = await queryNexus<typeof mockData>({ url });
      expect(result).toEqual(mockData);
    });

    it('should use POST method with body when provided', async () => {
      const body = JSON.stringify({ key: 'value' });
      const mockData = { success: true };
      const url = 'https://example.com/api/test2';
      mockFetch.mockResolvedValueOnce(
        createMockResponse({ text: vi.fn().mockResolvedValue(JSON.stringify(mockData)) }),
      );

      await queryNexus({ url, method: HttpMethod.POST, body });
      expect(mockFetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'POST', body }));
    });

    it('should throw server error for empty response', async () => {
      const url = 'https://example.com/api/test3';
      mockFetch.mockResolvedValueOnce(createMockResponse({ status: 204, text: vi.fn().mockResolvedValue('') }));
      await expect(queryNexus({ url })).rejects.toMatchObject({
        category: ErrorCategory.Server,
        code: ServerErrorCode.INVALID_RESPONSE,
      });
    });

    it('should propagate errors', async () => {
      const errorUrl = 'https://example.com/api/error';
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        headers: new Headers(),
        text: vi.fn().mockResolvedValue(''),
      });

      await expect(queryNexus({ url: errorUrl })).rejects.toMatchObject({
        category: ErrorCategory.Client,
        code: ClientErrorCode.BAD_REQUEST,
      });
    });
  });

  describe('fetchNexusIfFound', () => {
    const mockFetch = vi.fn();
    const response = (overrides: Partial<Response> = {}) => ({
      ok: true,
      status: 200,
      statusText: '',
      headers: new Headers(),
      text: vi.fn().mockResolvedValue(''),
      ...overrides,
    });

    beforeEach(() => {
      vi.clearAllMocks();
      global.fetch = mockFetch;
    });

    it('reads the JSON answer in one attempt', async () => {
      const url = 'https://example.com/api/found';
      mockFetch.mockResolvedValueOnce(response({ text: vi.fn().mockResolvedValue('{"id":"1"}') }));

      await expect(fetchNexusIfFound<{ id: string }>({ url })).resolves.toEqual({ id: '1' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'GET' }));
    });

    it('answers null for a 404, once, without building or logging an error', async () => {
      const logged = vi.spyOn(Logger, 'error');
      mockFetch.mockResolvedValue(response({ ok: false, status: 404 }));

      await expect(fetchNexusIfFound({ url: 'https://example.com/api/missing' })).resolves.toBeNull();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(logged).not.toHaveBeenCalled();
    });

    it('still throws every other failure', async () => {
      mockFetch.mockResolvedValueOnce(response({ ok: false, status: 400, statusText: 'Bad Request' }));

      await expect(fetchNexusIfFound({ url: 'https://example.com/api/bad' })).rejects.toMatchObject({
        category: ErrorCategory.Client,
        code: ClientErrorCode.BAD_REQUEST,
      });
    });
  });

  describe('queryNexusIfFound', () => {
    const mockFetch = vi.fn();
    const response = (overrides: Partial<Response> = {}) => ({
      ok: true,
      status: 200,
      statusText: '',
      headers: new Headers(),
      text: vi.fn().mockResolvedValue(''),
      ...overrides,
    });

    beforeEach(async () => {
      vi.clearAllMocks();
      global.fetch = mockFetch;
      const { nexusQueryClient } = await import('./nexus.query-client');
      nexusQueryClient.clear();
    });

    it('retries a transient 503 and returns the rating when the follow-up succeeds with 200', async () => {
      vi.useFakeTimers();
      try {
        const url = 'https://example.com/v0/shop/seller/reputation';
        mockFetch
          .mockResolvedValueOnce(response({ ok: false, status: 503, statusText: 'Service Unavailable' }))
          .mockResolvedValueOnce(response({ text: vi.fn().mockResolvedValue('{"count":3,"avg":4.8}') }));

        const pending = queryNexusIfFound<{ count: number; avg: number }>({ url });
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(pending).resolves.toEqual({ found: true, data: { count: 3, avg: 4.8 } });
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('resolves 404 to { found: false } in a single attempt without retries or error logs', async () => {
      const logged = vi.spyOn(Logger, 'error');
      const url = 'https://example.com/v0/shop/new-seller/reputation';
      mockFetch.mockResolvedValue(response({ ok: false, status: 404, statusText: 'Not Found' }));

      await expect(queryNexusIfFound({ url })).resolves.toEqual({ found: false });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(logged).not.toHaveBeenCalled();
    });

    it('distinguishes HTTP 200 JSON null ({ found: true, data: null }) from HTTP 404 ({ found: false })', async () => {
      const url = 'https://example.com/v0/shop/malformed/reputation';
      mockFetch.mockResolvedValueOnce(response({ text: vi.fn().mockResolvedValue('null') }));

      await expect(queryNexusIfFound({ url })).resolves.toEqual({ found: true, data: null });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does not retry non-retryable 400 errors', async () => {
      const url = 'https://example.com/v0/shop/bad/reputation';
      mockFetch.mockResolvedValueOnce(response({ ok: false, status: 400, statusText: 'Bad Request' }));

      await expect(queryNexusIfFound({ url })).rejects.toMatchObject({
        category: ErrorCategory.Client,
        code: ClientErrorCode.BAD_REQUEST,
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});
