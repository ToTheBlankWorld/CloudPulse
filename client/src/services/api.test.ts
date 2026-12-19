import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  abortActiveRequests,
  apiRequest,
  ensureCsrfToken,
  isApiError,
  refreshSession,
} from '@/services/api';

function fakeResponse(status: number, body: unknown = null) {
  const text = body === null ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => text,
  } as Response;
}

const fetchMock = vi.fn();

function clearCsrfCookie() {
  document.cookie = 'cp_csrf=; Max-Age=0; path=/';
}

describe('apiRequest', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    clearCsrfCookie();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearCsrfCookie();
  });

  it('bootstraps a CSRF token when the cookie is missing and attaches it to mutations', async () => {
    const token = 'c'.repeat(64);
    fetchMock
      .mockResolvedValueOnce(fakeResponse(200, { csrfToken: token }))
      .mockResolvedValueOnce(fakeResponse(201, { alert: { id: 'a1' } }));

    const result = await apiRequest<{ alert: { id: string } }>('/alerts/test', {
      method: 'POST',
      body: { hello: 'world' },
    });

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/auth/csrf', {
      credentials: 'include',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/alerts/test', {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
      },
      body: JSON.stringify({ hello: 'world' }),
      signal: expect.any(AbortSignal),
    });
    expect(result.alert.id).toBe('a1');
  });

  it('reuses an existing CSRF cookie without an extra bootstrap request', async () => {
    const token = 'd'.repeat(64);
    document.cookie = `cp_csrf=${token}; path=/`;
    fetchMock.mockResolvedValueOnce(fakeResponse(200, { ok: true }));

    await apiRequest('/services/abc', { method: 'PATCH', body: { name: 'Renamed' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe(token);
    expect(init.body).toBe(JSON.stringify({ name: 'Renamed' }));
  });

  it('sends unauthenticated GET requests without a CSRF header and handles 204 responses', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse(200, { items: [] }))
      .mockResolvedValueOnce(fakeResponse(204));

    const listed = await apiRequest<{ items: unknown[] }>('/services');
    expect(listed.items).toEqual([]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({ Accept: 'application/json' });
    expect(init.body).toBeUndefined();

    document.cookie = `cp_csrf=${'z'.repeat(64)}; path=/`;
    await expect(apiRequest('/services/abc', { method: 'DELETE' })).resolves.toBeUndefined();
  });

  it('throws structured ApiErrors for JSON error envelopes and safe fallbacks for non-JSON errors', async () => {
    document.cookie = `cp_csrf=${'e'.repeat(64)}; path=/`;
    fetchMock
      .mockResolvedValueOnce(
        fakeResponse(422, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: [{ path: 'name', message: 'Name is required' }],
          },
        }),
      )
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        text: async () => '<html>Bad Gateway</html>',
      } as Response);

    const validationError = await apiRequest('/services', { method: 'POST', body: {} }).catch(
      (error: unknown) => error,
    );
    expect(validationError).toBeInstanceOf(ApiError);
    expect(isApiError(validationError)).toBe(true);
    expect(validationError).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: [{ path: 'name', message: 'Name is required' }],
    });

    const gatewayError = await apiRequest('/services').catch((error: unknown) => error);
    expect(isApiError(gatewayError)).toBe(true);
    expect(gatewayError).toMatchObject({
      status: 502,
      code: 'REQUEST_FAILED',
      message: 'Request failed with status 502',
    });
  });

  it('refreshes the session on 401 and retries the original request once', async () => {
    document.cookie = `cp_csrf=${'f'.repeat(64)}; path=/`;
    fetchMock
      .mockResolvedValueOnce(
        fakeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Session expired' } }),
      )
      .mockResolvedValueOnce(fakeResponse(200, { rotated: true }))
      .mockResolvedValueOnce(fakeResponse(200, { user: { id: 'u1' } }));

    const result = await apiRequest<{ user: { id: string } }>('/auth/me');

    expect(result.user.id).toBe('u1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/auth/refresh');
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/v1/auth/me');
  });

  it('returns the original 401 when refresh fails and skips refresh when requested', async () => {
    document.cookie = `cp_csrf=${'g'.repeat(64)}; path=/`;
    fetchMock
      .mockResolvedValueOnce(
        fakeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Session expired' } }),
      )
      .mockResolvedValueOnce(fakeResponse(401, { error: { code: 'REFRESH_INVALID', message: 'Nope' } }));

    const expired = await apiRequest('/services').catch((error: unknown) => error);
    expect(expired).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      fakeResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }),
    );
    const loginFailure = await apiRequest('/auth/login', {
      method: 'POST',
      body: { email: 'a@b.com', password: 'wrong' },
      skipRefresh: true,
    }).catch((error: unknown) => error);
    expect(loginFailure).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('single-flights concurrent refresh requests and surfaces CSRF bootstrap failures', async () => {
    document.cookie = `cp_csrf=${'h'.repeat(64)}; path=/`;
    let release: ((response: Response) => void) | undefined;
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    );

    const first = refreshSession();
    const second = refreshSession();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    release?.(fakeResponse(200, { ok: true }));
    expect(await Promise.all([first, second])).toEqual([true, true]);

    clearCsrfCookie();
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(fakeResponse(503, { error: { code: 'DOWN', message: 'Down' } }));
    await expect(ensureCsrfToken()).rejects.toThrow('Unable to initialize a secure session');
  });

  it('aborts in-flight requests when the active session is revoked and keeps later requests working', async () => {
    let aborted = false;
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal;
          expect(signal.aborted).toBe(false);
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    const pending = apiRequest('/services');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    abortActiveRequests();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(aborted).toBe(true);

    fetchMock.mockResolvedValueOnce(fakeResponse(200, { items: [] }));
    await expect(apiRequest('/services')).resolves.toEqual({ items: [] });
  });
});
