const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

export interface ValidationIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ValidationIssue[];
  /** Structured error metadata for errors that are not field-level validation issues. */
  readonly meta?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = Array.isArray(details) ? (details as ValidationIssue[]) : undefined;
    this.meta =
      details && typeof details === 'object' && !Array.isArray(details)
        ? (details as Record<string, unknown>)
        : undefined;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

let csrfBootstrap: Promise<string> | null = null;

/** Returns the double-submit CSRF token, bootstrapping the cookie when absent. */
export async function ensureCsrfToken(): Promise<string> {
  const existing = readCookie('cp_csrf');
  if (existing && existing.length >= 32) return existing;
  if (!csrfBootstrap) {
    csrfBootstrap = fetch(`${API_BASE}/auth/csrf`, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Unable to initialize a secure session');
        const body = (await response.json()) as { csrfToken?: string };
        const token = body.csrfToken ?? readCookie('cp_csrf');
        if (!token) throw new Error('CSRF token missing from server response');
        return token;
      })
      .finally(() => {
        csrfBootstrap = null;
      });
  }
  return csrfBootstrap;
}

let refreshInFlight: Promise<boolean> | null = null;

/** Single-flight refresh so concurrent 401s never race refresh-token rotation. */
export function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const csrfToken = await ensureCsrfToken();
        const response = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-CSRF-Token': csrfToken },
        });
        return response.ok;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Disable automatic refresh-and-retry (used by auth endpoints themselves). */
  skipRefresh?: boolean;
}

let activeRequests = new AbortController();

/**
 * Aborts every in-flight API request. Used before sign-out revokes the session
 * server-side so pending queries cannot return a burst of 401s afterwards.
 */
export function abortActiveRequests(): void {
  activeRequests.abort();
  activeRequests = new AbortController();
}

function requestSignal(callerSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const session = activeRequests;
  const onSessionAbort = () => controller.abort(session.signal.reason);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (session.signal.aborted) controller.abort(session.signal.reason);
  else session.signal.addEventListener('abort', onSessionAbort, { once: true });
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      session.signal.removeEventListener('abort', onSessionAbort);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  const hasBody = options.body !== undefined;
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = await ensureCsrfToken();

  const request = requestSignal(options.signal);
  const send = (): Promise<Response> =>
    fetch(`${API_BASE}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: request.signal,
    });

  try {
    let response = await send();

    if (response.status === 401 && !options.skipRefresh) {
      const refreshed = await refreshSession();
      if (refreshed) {
        if (method !== 'GET') headers['X-CSRF-Token'] = await ensureCsrfToken();
        response = await send();
      }
    }

    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const errorBody = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)
        ?.error;
      throw new ApiError(
        response.status,
        errorBody?.code ?? 'REQUEST_FAILED',
        errorBody?.message ?? `Request failed with status ${response.status}`,
        errorBody?.details,
      );
    }

    return payload as T;
  } finally {
    request.cleanup();
  }
}
