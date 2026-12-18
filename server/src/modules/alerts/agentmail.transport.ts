/**
 * AgentMail send transport.
 *
 * This module is the only place in CloudPulse that talks to AgentMail. It uses the official
 * API base `https://api.agentmail.to/v0`, sends the API key only in the `Authorization`
 * header, and never logs or returns credentials or raw provider bodies.
 *
 * A 200 from the send endpoint means AgentMail accepted the message for sending
 * (`message_id` / `thread_id`). It is NOT proof that the message reached the recipient's
 * inbox — delivery evidence only comes from AgentMail webhook events (`message.delivered`).
 */

export const AGENTMAIL_API_BASE = 'https://api.agentmail.to/v0';
export const AGENTMAIL_DEFAULT_TIMEOUT_MS = 8_000;
export const AGENTMAIL_DEFAULT_MAX_ATTEMPTS = 3;
export const AGENTMAIL_DEFAULT_BASE_RETRY_DELAY_MS = 500;
export const AGENTMAIL_MAX_RETRY_DELAY_MS = 4_000;
export const AGENTMAIL_MAX_RETRY_AFTER_MS = 60_000;
export const AGENTMAIL_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._~-]{1,256}$/;

export type AgentMailErrorCode =
  | 'INVALID_RECIPIENT'
  | 'INVALID_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'MESSAGE_REJECTED'
  | 'INBOX_NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SEND_LIMIT_REACHED'
  | 'PROVIDER_UNAVAILABLE'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'UNKNOWN';

export interface AgentMailTransportOptions {
  apiKey: string;
  inboxId: string;
  timeoutMs?: number;
  maxAttempts?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface AgentMailSendInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}

export type AgentMailSendResult =
  | {
      status: 'accepted';
      messageId: string;
      threadId: string | null;
      attempts: number;
    }
  | {
      status: 'failed';
      errorCode: AgentMailErrorCode;
      /** Safe, human-readable summary — never contains credentials or raw provider internals. */
      detail: string;
      retryable: boolean;
      attempts: number;
      httpStatus?: number;
    };

export interface AgentMailTransport {
  readonly inboxId: string;
  send(input: AgentMailSendInput): Promise<AgentMailSendResult>;
}

type AttemptOutcome =
  | { ok: true; messageId: string; threadId: string | null }
  | {
      ok: false;
      errorCode: AgentMailErrorCode;
      detail: string;
      retryable: boolean;
      retryAfterMs?: number;
      httpStatus?: number;
    };

interface ParsedErrorBody {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  errors?: unknown;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON provider bodies are classified by status code only.
  }
  return null;
}

function readErrorBody(parsed: Record<string, unknown> | null): ParsedErrorBody {
  if (!parsed) return {};
  return {
    name: parsed.name,
    code: parsed.code,
    message: parsed.message,
    errors: parsed.errors,
  };
}

function bodyMentionsRecipient(body: ParsedErrorBody): boolean {
  if (Array.isArray(body.errors)) {
    for (const entry of body.errors) {
      if (!entry || typeof entry !== 'object') continue;
      const path = (entry as { path?: unknown }).path;
      const message = (entry as { message?: unknown }).message;
      if (
        typeof path === 'string' &&
        /(^|[.[\]])(to|recipient|recipients|email)([.[\]]|$)/i.test(path)
      ) {
        return true;
      }
      if (typeof message === 'string' && /recipient|email address|e-mail/i.test(message)) {
        return true;
      }
    }
  }
  return typeof body.message === 'string' && /recipient|email address|e-mail/i.test(body.message);
}

function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return undefined;
  return Math.max(0, timestamp - Date.now());
}

function classifyHttpFailure(
  status: number,
  rawBody: string,
  retryAfterMs: number | undefined,
): AttemptOutcome {
  const parsed = parseJsonObject(rawBody);
  const body = readErrorBody(parsed);
  const code = typeof body.code === 'string' ? body.code : '';
  const message = typeof body.message === 'string' ? body.message : '';

  if (status === 400) {
    if (bodyMentionsRecipient(body)) {
      return {
        ok: false,
        errorCode: 'INVALID_RECIPIENT',
        detail: 'AgentMail rejected the recipient address. Check the delivery address in your alert settings.',
        retryable: false,
        httpStatus: status,
      };
    }
    return {
      ok: false,
      errorCode: 'INVALID_REQUEST',
      detail: 'AgentMail rejected the alert message as invalid. The request was not retried.',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 401) {
    return {
      ok: false,
      errorCode: 'UNAUTHORIZED',
      detail: 'AgentMail rejected the API credentials. Check AGENTMAIL_API_KEY on the server.',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 403) {
    if (code === 'message_rejected') {
      return {
        ok: false,
        errorCode: 'MESSAGE_REJECTED',
        detail: 'AgentMail rejected the message. Check the inbox sending permissions, allow/block lists and account status.',
        retryable: false,
        httpStatus: status,
      };
    }
    if (code === 'account_suspended' || code === 'inbox_suspended' || code === 'pod_suspended') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN',
        detail: 'AgentMail sending is suspended for this account or inbox.',
        retryable: false,
        httpStatus: status,
      };
    }
    if (code === 'missing_permission' || code === 'forbidden') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN',
        detail: 'The AgentMail API key does not have permission to send from this inbox.',
        retryable: false,
        httpStatus: status,
      };
    }
    if (code === 'inbox_deactivated') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN',
        detail: 'The AgentMail inbox is deactivated and cannot send.',
        retryable: false,
        httpStatus: status,
      };
    }
    if (code === 'domain_not_verified') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN',
        detail: 'The AgentMail sending domain is not verified.',
        retryable: false,
        httpStatus: status,
      };
    }
    return {
      ok: false,
      errorCode: 'FORBIDDEN',
      detail: 'AgentMail refused the send request (forbidden).',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 404) {
    return {
      ok: false,
      errorCode: 'INBOX_NOT_FOUND',
      detail: 'AgentMail inbox was not found. Check AGENTMAIL_INBOX_ID and API key scope on the server.',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 409) {
    return {
      ok: false,
      errorCode: 'CONFLICT',
      detail: 'AgentMail reported a conflict for this alert, so no email was accepted.',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 422) {
    return {
      ok: false,
      errorCode: 'INVALID_REQUEST',
      detail: 'AgentMail could not process the alert request. The request was not retried.',
      retryable: false,
      httpStatus: status,
    };
  }

  if (status === 429) {
    // Send limits last until the usage window resets, so retrying them immediately only
    // burns quota. Short-lived rate limits (throughput) are retried with backoff.
    const hardSendLimit =
      /(daily|monthly)\s+(send\s+)?limit|send(ing)?\s+limit|quota/i.test(message) ||
      /send_limit|quota/i.test(code);
    const longRetryAfter = retryAfterMs !== undefined && retryAfterMs > AGENTMAIL_MAX_RETRY_AFTER_MS;
    if (hardSendLimit || longRetryAfter) {
      return {
        ok: false,
        errorCode: 'SEND_LIMIT_REACHED',
        detail: 'AgentMail send limit or usage window was reached. Wait for the limit to reset before retrying.',
        retryable: false,
        httpStatus: status,
      };
    }
    return {
      ok: false,
      errorCode: 'RATE_LIMITED',
      detail: 'AgentMail rate limited the request. Retries were bounded with exponential backoff.',
      retryable: true,
      retryAfterMs,
      httpStatus: status,
    };
  }

  if (status >= 500) {
    return {
      ok: false,
      errorCode: 'PROVIDER_UNAVAILABLE',
      detail: 'AgentMail is temporarily unavailable.',
      retryable: true,
      httpStatus: status,
    };
  }

  return {
    ok: false,
    errorCode: 'UNKNOWN',
    detail: 'AgentMail returned an unexpected response. The request was not retried.',
    retryable: false,
    httpStatus: status,
  };
}

function exhaustedFailure(failure: Extract<AttemptOutcome, { ok: false }>, attempts: number): AgentMailSendResult {
  if (failure.errorCode === 'TIMEOUT') {
    return {
      status: 'failed',
      errorCode: failure.errorCode,
      detail: 'The AgentMail request timed out. The alert could not be delivered after retries.',
      retryable: true,
      attempts,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
    };
  }
  if (failure.errorCode === 'NETWORK_ERROR') {
    return {
      status: 'failed',
      errorCode: failure.errorCode,
      detail: 'Could not reach AgentMail. The alert could not be delivered after retries.',
      retryable: true,
      attempts,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
    };
  }
  if (failure.errorCode === 'PROVIDER_UNAVAILABLE') {
    return {
      status: 'failed',
      errorCode: failure.errorCode,
      detail: 'AgentMail is temporarily unavailable. The alert could not be delivered after retries.',
      retryable: true,
      attempts,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
    };
  }
  if (failure.errorCode === 'RATE_LIMITED') {
    return {
      status: 'failed',
      errorCode: failure.errorCode,
      detail: 'AgentMail rate limit reached. The alert could not be delivered after bounded retries.',
      retryable: true,
      attempts,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
    };
  }
  return {
    status: 'failed',
    errorCode: failure.errorCode,
    detail: failure.detail,
    retryable: false,
    attempts,
    ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
  };
}

/**
 * Creates an AgentMail transport. The base URL is fixed to the official API so the API key
 * can never be sent to another host, regardless of environment configuration.
 */
export function createAgentMailTransport(options: AgentMailTransportOptions): AgentMailTransport {
  const apiKey = options.apiKey.trim();
  const inboxId = options.inboxId.trim();
  const timeoutMs = Math.max(1, options.timeoutMs ?? AGENTMAIL_DEFAULT_TIMEOUT_MS);
  const maxAttempts = Math.max(1, options.maxAttempts ?? AGENTMAIL_DEFAULT_MAX_ATTEMPTS);
  const baseRetryDelayMs = Math.max(0, options.baseRetryDelayMs ?? AGENTMAIL_DEFAULT_BASE_RETRY_DELAY_MS);
  const maxRetryDelayMs = Math.max(
    baseRetryDelayMs,
    options.maxRetryDelayMs ?? Math.max(AGENTMAIL_MAX_RETRY_DELAY_MS, baseRetryDelayMs),
  );
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const endpoint = `${AGENTMAIL_API_BASE}/inboxes/${inboxId}/messages/send`;

  async function attemptSend(input: AgentMailSendInput): Promise<AttemptOutcome> {
    if (!apiKey || /\s/.test(apiKey)) {
      return {
        ok: false,
        errorCode: 'UNAUTHORIZED',
        detail: 'AgentMail API key is missing or malformed on the server.',
        retryable: false,
      };
    }
    if (!inboxId || /[/?#\s]/.test(inboxId)) {
      return {
        ok: false,
        errorCode: 'INBOX_NOT_FOUND',
        detail: 'AgentMail inbox ID is missing or malformed on the server.',
        retryable: false,
      };
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'CloudPulse-Alerts/1.0',
    };
    const idempotencyKey = input.idempotencyKey?.trim();
    if (idempotencyKey && AGENTMAIL_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    const controller = new AbortController();
    let timeoutHandle: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<{ kind: 'timeout' }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        resolve({ kind: 'timeout' });
      }, timeoutMs);
    });

    type FetchOutcome =
      | { kind: 'response'; status: number; retryAfter: string | null; body: string }
      | { kind: 'network' }
      | { kind: 'timeout' };

    const fetchPromise: Promise<FetchOutcome> = fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        to: [input.to],
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      signal: controller.signal,
    })
      .then(async (response): Promise<FetchOutcome> => {
        const body = await response.text();
        return {
          kind: 'response',
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
          body,
        };
      })
      .catch((): FetchOutcome => ({ kind: 'network' }));

    let outcome: FetchOutcome;
    try {
      outcome = await Promise.race([fetchPromise, timeoutPromise]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    if (outcome.kind === 'timeout' || controller.signal.aborted) {
      return {
        ok: false,
        errorCode: 'TIMEOUT',
        detail: 'The AgentMail request timed out.',
        retryable: true,
      };
    }
    if (outcome.kind === 'network') {
      return {
        ok: false,
        errorCode: 'NETWORK_ERROR',
        detail: 'Could not reach AgentMail.',
        retryable: true,
      };
    }

    if (outcome.status === 200) {
      const parsed = parseJsonObject(outcome.body);
      const messageId = parsed?.message_id;
      const threadId = parsed?.thread_id;
      if (typeof messageId === 'string' && messageId.trim()) {
        return {
          ok: true,
          messageId: messageId.trim(),
          threadId: typeof threadId === 'string' && threadId.trim() ? threadId.trim() : null,
        };
      }
      return {
        ok: false,
        errorCode: 'INVALID_RESPONSE',
        detail: 'AgentMail returned an unexpected response without a message ID.',
        retryable: false,
        httpStatus: 200,
      };
    }

    return classifyHttpFailure(outcome.status, outcome.body, parseRetryAfterMs(outcome.retryAfter));
  }

  return {
    inboxId,
    async send(input: AgentMailSendInput): Promise<AgentMailSendResult> {
      let lastFailure: Extract<AttemptOutcome, { ok: false }> | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const outcome = await attemptSend(input);
        if (outcome.ok) {
          return {
            status: 'accepted',
            messageId: outcome.messageId,
            threadId: outcome.threadId,
            attempts: attempt,
          };
        }

        lastFailure = outcome;
        if (!outcome.retryable || attempt >= maxAttempts) {
          if (outcome.retryable) {
            return exhaustedFailure(outcome, attempt);
          }
          return {
            status: 'failed',
            errorCode: outcome.errorCode,
            detail: outcome.detail,
            retryable: false,
            attempts: attempt,
            ...(outcome.httpStatus !== undefined ? { httpStatus: outcome.httpStatus } : {}),
          };
        }

        const exponentialDelay = baseRetryDelayMs * 2 ** (attempt - 1);
        const delayMs = Math.max(
          0,
          Math.min(outcome.retryAfterMs ?? exponentialDelay, maxRetryDelayMs),
        );
        await sleep(delayMs);
      }

      // The loop always returns from inside; this satisfies exhaustive typing.
      return lastFailure
        ? exhaustedFailure(lastFailure, maxAttempts)
        : {
            status: 'failed',
            errorCode: 'UNKNOWN',
            detail: 'AgentMail delivery failed unexpectedly.',
            retryable: false,
            attempts: maxAttempts,
          };
    },
  };
}
