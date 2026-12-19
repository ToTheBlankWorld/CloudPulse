import { describe, expect, it, vi } from 'vitest';
import type { AgentMailConfig } from '../../src/config/env.js';
import {
  AGENTMAIL_API_BASE,
  createAgentMailTransport,
  type AgentMailTransportOptions,
} from '../../src/modules/alerts/agentmail.transport.js';
import {
  agentMailSkipReason,
  agentMailTransactionalSkipReason,
  createEmailSender,
  createOtpEmailSender,
  type EmailMessage,
} from '../../src/modules/alerts/email.sender.js';

const baseAgentMail: AgentMailConfig = {
  apiKey: 'am_test_secret_key_123',
  inboxId: 'cloudpulse@agentmail.to',
  alertsEnabled: true,
};

const message: EmailMessage = {
  to: 'operator@example.test',
  subject: '[CloudPulse] API is down',
  text: 'plain body',
  html: '<p>html body</p>',
  idempotencyKey: 'cloudpulse-alert-abc123',
};

const expectedUrl = `${AGENTMAIL_API_BASE}/inboxes/cloudpulse@agentmail.to/messages/send`;

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function createFetchMock(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response,
): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    return handler(String(input), init ?? {});
  });
}

function senderOptions(
  fetchMock: ReturnType<typeof vi.fn>,
  overrides: Partial<AgentMailTransportOptions> = {},
): AgentMailTransportOptions {
  return {
    fetchImpl: fetchMock as unknown as typeof fetch,
    sleep: vi.fn(async () => undefined),
    maxAttempts: 3,
    baseRetryDelayMs: 500,
    maxRetryDelayMs: 4_000,
    timeoutMs: 1_000,
    ...overrides,
  };
}

describe('agentMailSkipReason', () => {
  it('explains each missing or unsafe configuration without pretending email was sent', () => {
    expect(agentMailSkipReason(baseAgentMail)).toBeNull();
    expect(agentMailSkipReason({ ...baseAgentMail, apiKey: '  ' })).toContain(
      'AGENTMAIL_API_KEY is missing',
    );
    expect(agentMailSkipReason({ ...baseAgentMail, apiKey: 'bad key' })).toContain('malformed');
    expect(agentMailSkipReason({ ...baseAgentMail, inboxId: '  ' })).toContain(
      'AGENTMAIL_INBOX_ID is not configured',
    );
    expect(agentMailSkipReason({ ...baseAgentMail, alertsEnabled: false })).toContain(
      'ALERT_EMAIL_ENABLED=false',
    );
  });
});

describe('transactional OTP sender boundary', () => {
  it('requires AgentMail credentials even when alert emails are disabled', async () => {
    expect(agentMailTransactionalSkipReason({ ...baseAgentMail, alertsEnabled: false })).toBeNull();
    expect(agentMailTransactionalSkipReason({ ...baseAgentMail, apiKey: ' ' })).toContain(
      'AGENTMAIL_API_KEY is missing',
    );
    expect(agentMailTransactionalSkipReason({ ...baseAgentMail, inboxId: ' ' })).toContain(
      'AGENTMAIL_INBOX_ID is not configured',
    );

    const fetchMock = createFetchMock(() =>
      jsonResponse(200, { message_id: 'msg_otp', thread_id: 'thr_otp' }),
    );
    const sender = createOtpEmailSender(
      { ...baseAgentMail, alertsEnabled: false },
      { fetchImpl: fetchMock as unknown as typeof fetch, sleep: vi.fn(async () => undefined) },
    );
    expect(sender.configured).toBe(true);
    expect(sender.provider).toBe('agentmail');

    const result = await sender.send({
      ...message,
      subject: 'Your CloudPulse verification code',
      idempotencyKey: 'cloudpulse-signup-otp-test',
    });
    expect(result).toMatchObject({ status: 'accepted', messageId: 'msg_otp', attempts: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is honestly unconfigured without credentials even when alerts are enabled', () => {
    const sender = createOtpEmailSender({ ...baseAgentMail, apiKey: '' });
    expect(sender.configured).toBe(false);
    expect(sender.provider).toBe('none');
    expect(sender.skipReason).toContain('AGENTMAIL_API_KEY is missing');
  });
});

describe('AgentMail sender boundary', () => {
  it('reports skipped without touching any transport when the API key is missing', async () => {
    const fetchMock = createFetchMock(() => jsonResponse(200, { message_id: 'msg_1', thread_id: 'thr_1' }));
    const sender = createEmailSender(
      { ...baseAgentMail, apiKey: '' },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(sender.provider).toBe('none');
    expect(sender.configured).toBe(false);
    expect(sender.skipReason).toContain('AGENTMAIL_API_KEY is missing');

    const result = await sender.send(message);
    expect(result).toEqual({
      status: 'skipped',
      provider: 'none',
      detail: sender.skipReason,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports skipped when server-level email alerts are disabled', async () => {
    const fetchMock = createFetchMock(() => jsonResponse(200, { message_id: 'msg_1', thread_id: 'thr_1' }));
    const sender = createEmailSender(
      { ...baseAgentMail, alertsEnabled: false },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(sender.configured).toBe(false);
    const result = await sender.send(message);
    expect(result.status).toBe('skipped');
    expect(result.provider).toBe('none');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends through the official AgentMail endpoint, keeps the key in Authorization only, and reports accepted (not delivered)', async () => {
    const fetchMock = createFetchMock((_url, _init) =>
      jsonResponse(200, { message_id: 'msg_123', thread_id: 'thr_456' }),
    );
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async () => undefined),
    });

    expect(sender.provider).toBe('agentmail');
    expect(sender.configured).toBe(true);
    expect(sender.skipReason).toBeNull();

    const result = await sender.send(message);
    expect(result).toEqual({
      status: 'accepted',
      provider: 'agentmail',
      detail: 'Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.',
      errorCode: null,
      messageId: 'msg_123',
      threadId: 'thr_456',
      attempts: 1,
    });
    expect(result.status).not.toBe('delivered');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(expectedUrl);
    expect(url).not.toContain(baseAgentMail.apiKey);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${baseAgentMail.apiKey}`);
    expect(headers['Idempotency-Key']).toBe('cloudpulse-alert-abc123');
    expect(headers['Content-Type']).toBe('application/json');
    const rawBody = String(init.body);
    expect(rawBody).not.toContain(baseAgentMail.apiKey);
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    expect(body).toMatchObject({
      to: ['operator@example.test'],
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    expect(JSON.stringify(result)).not.toContain(baseAgentMail.apiKey);
  });

  it('omits the Idempotency-Key header when no key is supplied', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(200, { message_id: 'msg_1', thread_id: 'thr_1' }),
    );
    const transport = createAgentMailTransport({
      apiKey: baseAgentMail.apiKey,
      inboxId: baseAgentMail.inboxId,
      ...senderOptions(fetchMock),
    });

    const result = await transport.send({
      to: 'operator@example.test',
      subject: 'Subject',
      text: 'text',
      html: '<p>html</p>',
    });
    expect(result.status).toBe('accepted');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
  });
});

describe('AgentMail error classification and retries', () => {
  it('does not retry an invalid recipient (400)', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(400, {
        name: 'ValidationError',
        message: 'Invalid recipient',
        errors: [{ path: 'to.0', message: 'Invalid email address' }],
      }),
    );
    const sleep = vi.fn(async () => undefined);
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
      maxAttempts: 3,
      baseRetryDelayMs: 500,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'INVALID_RECIPIENT',
      attempts: 1,
    });
    expect(result.detail).toContain('rejected the recipient address');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('does not retry an unauthorized key (401) and never exposes credentials', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(401, {
        name: 'UnauthorizedError',
        message: `Invalid API key ${baseAgentMail.apiKey}`,
      }),
    );
    const sleep = vi.fn(async () => undefined);
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'UNAUTHORIZED',
      attempts: 1,
    });
    expect(result.detail).toContain('AGENTMAIL_API_KEY');
    expect(JSON.stringify(result)).not.toContain(baseAgentMail.apiKey);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('classifies forbidden, inbox not found, conflict and invalid responses as non-retryable', async () => {
    const cases: Array<{
      status: number;
      body: unknown;
      errorCode: string;
    }> = [
      { status: 403, body: { name: 'ForbiddenError', code: 'message_rejected', message: 'Rejected' }, errorCode: 'MESSAGE_REJECTED' },
      { status: 404, body: { name: 'NotFoundError', message: 'Inbox not found' }, errorCode: 'INBOX_NOT_FOUND' },
      { status: 409, body: { name: 'ConflictError', message: 'Idempotency conflict' }, errorCode: 'CONFLICT' },
    ];

    for (const testCase of cases) {
      const fetchMock = createFetchMock(() => jsonResponse(testCase.status, testCase.body));
      const sleep = vi.fn(async () => undefined);
      const sender = createEmailSender(baseAgentMail, {
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleep,
      });
      const result = await sender.send(message);
      expect(result).toMatchObject({
        status: 'failed',
        provider: 'agentmail',
        errorCode: testCase.errorCode,
        attempts: 1,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }

    const invalidFetch = createFetchMock(() => jsonResponse(200, { thread_id: 'thr_only' }));
    const invalidSender = createEmailSender(baseAgentMail, {
      fetchImpl: invalidFetch as unknown as typeof fetch,
      sleep: vi.fn(async () => undefined),
    });
    const invalid = await invalidSender.send(message);
    expect(invalid).toMatchObject({ status: 'failed', errorCode: 'INVALID_RESPONSE', attempts: 1 });
    expect(invalidFetch).toHaveBeenCalledTimes(1);
  });

  it('retries transient rate limiting with exponential backoff and reports failure after bounded attempts', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(429, { name: 'RateLimitError', message: 'Too many requests' }),
    );
    const sleeps: number[] = [];
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async (ms: number) => {
        sleeps.push(ms);
      }),
      maxAttempts: 3,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 4_000,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'RATE_LIMITED',
      attempts: 3,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1_000]);
  });

  it('does not retry a send-limit 429 that lasts until the usage window resets', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(429, { name: 'RateLimitError', message: 'Daily send limit reached' }),
    );
    const sleep = vi.fn(async () => undefined);
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
      maxAttempts: 3,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'SEND_LIMIT_REACHED',
      attempts: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('recovers after a transient provider outage, reusing the same Idempotency-Key', async () => {
    let call = 0;
    const fetchMock = createFetchMock(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse(503, { name: 'ServiceUnavailableError', message: 'down for maintenance' });
      }
      return jsonResponse(200, { message_id: 'msg_after_retry', thread_id: 'thr_retry' });
    });
    const sleeps: number[] = [];
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async (ms: number) => {
        sleeps.push(ms);
      }),
      maxAttempts: 3,
      baseRetryDelayMs: 500,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'accepted',
      messageId: 'msg_after_retry',
      threadId: 'thr_retry',
      attempts: 2,
    });
    expect(sleeps).toEqual([500]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const callArgs of fetchMock.mock.calls) {
      const init = callArgs[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers['Idempotency-Key']).toBe('cloudpulse-alert-abc123');
    }
  });

  it('retries a provider outage with bounded exponential backoff and returns a safe failure', async () => {
    const fetchMock = createFetchMock(() =>
      jsonResponse(503, { name: 'ServiceUnavailableError', message: 'internal secret stack trace' }),
    );
    const sleeps: number[] = [];
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async (ms: number) => {
        sleeps.push(ms);
      }),
      maxAttempts: 3,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 4_000,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'PROVIDER_UNAVAILABLE',
      attempts: 3,
    });
    expect(result.detail).toContain('temporarily unavailable');
    expect(JSON.stringify(result)).not.toContain('secret stack trace');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1_000]);
  });

  it('times out hung requests, aborts them and retries before failing', async () => {
    const signals: AbortSignal[] = [];
    const fetchMock = createFetchMock((_url, init) => {
      signals.push(init.signal as AbortSignal);
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        });
      });
    });
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async () => undefined),
      timeoutMs: 10,
      maxAttempts: 3,
      baseRetryDelayMs: 1,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'TIMEOUT',
      attempts: 3,
    });
    expect(result.detail).toContain('timed out');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('retries network failures and classifies exhausted attempts as NETWORK_ERROR', async () => {
    const fetchMock = createFetchMock(() => {
      throw new TypeError('fetch failed: ECONNREFUSED');
    });
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: vi.fn(async () => undefined),
      maxAttempts: 2,
      baseRetryDelayMs: 100,
    });

    const result = await sender.send(message);
    expect(result).toMatchObject({
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'NETWORK_ERROR',
      attempts: 2,
    });
    expect(result.detail).toContain('Could not reach AgentMail');
    expect(JSON.stringify(result)).not.toContain('ECONNREFUSED');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not leak raw network or transport error details in failures', async () => {
    const failingFetch = vi.fn(async () => {
      throw Object.assign(new Error(`transport exploded with ${baseAgentMail.apiKey}`), {
        name: 'ExplodingError',
      });
    });
    const sender = createEmailSender(baseAgentMail, {
      fetchImpl: failingFetch as unknown as typeof fetch,
      sleep: vi.fn(async () => undefined),
      maxAttempts: 1,
    });

    const result = await sender.send(message);
    expect(result.errorCode).toBe('NETWORK_ERROR');
    expect(JSON.stringify(result)).not.toContain('transport exploded');
    expect(JSON.stringify(result)).not.toContain(baseAgentMail.apiKey);
  });
});
