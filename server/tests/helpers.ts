import request from 'supertest';
import type { Express } from 'express';
import {
  resetOtpEmailSender,
  setOtpEmailSender,
  type EmailDeliveryResult,
  type EmailMessage,
  type EmailSender,
} from '../src/modules/alerts/email.sender.js';

type HttpMethod = 'get' | 'post' | 'patch' | 'delete';

/**
 * Test client that persists cookies and automatically sends the double-submit
 * CSRF header, mirroring how the CloudPulse SPA talks to the API.
 */
export class TestSession {
  readonly agent: ReturnType<typeof request.agent>;
  csrfToken = '';
  refreshToken = '';
  accessToken = '';

  constructor(private readonly app: Express) {
    this.agent = request.agent(app);
  }

  private captureCookies(response: request.Response): void {
    const header = response.headers['set-cookie'];
    const cookies: string[] = Array.isArray(header) ? header : header ? [header] : [];
    for (const cookie of cookies) {
      const [pair] = cookie.split(';');
      if (!pair) continue;
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = decodeURIComponent(pair.slice(index + 1).trim());
      if (name === 'cp_csrf') this.csrfToken = value;
      if (name === 'cp_refresh') this.refreshToken = value;
      if (name === 'cp_access') this.accessToken = value;
    }
  }

  async init(): Promise<this> {
    const response = await this.agent.get('/api/v1/auth/csrf');
    this.captureCookies(response);
    if (typeof response.body?.csrfToken === 'string' && response.body.csrfToken.length >= 32) {
      this.csrfToken = response.body.csrfToken;
    }
    return this;
  }

  async request(method: HttpMethod, path: string, body?: unknown): Promise<request.Response> {
    let pending = this.agent[method](path);
    if (method !== 'get') pending = pending.set('X-CSRF-Token', this.csrfToken);
    if (body !== undefined) pending = pending.send(body as object);
    const response = await pending;
    this.captureCookies(response);
    return response;
  }

  get(path: string): Promise<request.Response> {
    return this.request('get', path);
  }
  post(path: string, body?: unknown): Promise<request.Response> {
    return this.request('post', path, body);
  }
  patch(path: string, body?: unknown): Promise<request.Response> {
    return this.request('patch', path, body);
  }
  delete(path: string): Promise<request.Response> {
    return this.request('delete', path);
  }
}

export interface TestUserInput {
  name?: string;
  email?: string;
  password?: string;
}

let userCounter = 0;

export function uniqueUser(overrides: TestUserInput = {}): Required<TestUserInput> {
  userCounter += 1;
  return {
    name: overrides.name ?? `Test Operator ${userCounter}`,
    email: overrides.email ?? `operator${userCounter}.${Date.now()}@example.com`,
    password: overrides.password ?? 'CloudPulse123',
  };
}

export interface CapturedOtpSender extends EmailSender {
  sent: EmailMessage[];
}

let otpMessageCounter = 0;

export function createCapturedOtpSender(
  outcome: (message: EmailMessage) => Promise<EmailDeliveryResult> | EmailDeliveryResult = () => {
    otpMessageCounter += 1;
    return {
      status: 'accepted',
      provider: 'agentmail',
      detail: 'Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.',
      errorCode: null,
      messageId: `msg_test_otp_${otpMessageCounter}`,
      threadId: null,
      attempts: 1,
    };
  },
): CapturedOtpSender {
  const sent: EmailMessage[] = [];
  return {
    provider: 'agentmail',
    configured: true,
    skipReason: null,
    sent,
    async send(message) {
      sent.push(message);
      return outcome(message);
    },
  };
}

export function extractSignupOtp(message: EmailMessage | undefined): string {
  const match = message?.text.match(/Verification code:\s*(\d{6})/);
  if (!match?.[1]) {
    throw new Error('No signup verification code found in the captured email');
  }
  return match[1];
}

export async function createAuthenticatedSession(
  app: Express,
  overrides: TestUserInput = {},
): Promise<{ session: TestSession; user: Required<TestUserInput>; userId: string }> {
  const user = uniqueUser(overrides);
  const session = await new TestSession(app).init();
  const otpSender = createCapturedOtpSender();
  setOtpEmailSender(otpSender);
  try {
    const start = await session.post('/api/v1/auth/register', user);
    if (start.status !== 202) {
      throw new Error(
        `Failed to start test registration: ${start.status} ${JSON.stringify(start.body)}`,
      );
    }
    const otp = extractSignupOtp(otpSender.sent.at(-1));
    const verified = await session.post('/api/v1/auth/register/verify', {
      email: start.body.email,
      otp,
    });
    if (verified.status !== 201) {
      throw new Error(
        `Failed to verify test registration: ${verified.status} ${JSON.stringify(verified.body)}`,
      );
    }
    return { session, user, userId: verified.body.user.id as string };
  } finally {
    resetOtpEmailSender();
  }
}

export function getSetCookie(response: request.Response, name: string): string | undefined {
  const header = response.headers['set-cookie'];
  const cookies: string[] = Array.isArray(header) ? header : header ? [header] : [];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}
