import request from 'supertest';
import type { Express } from 'express';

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

export async function createAuthenticatedSession(
  app: Express,
  overrides: TestUserInput = {},
): Promise<{ session: TestSession; user: Required<TestUserInput>; userId: string }> {
  const user = uniqueUser(overrides);
  const session = await new TestSession(app).init();
  const response = await session.post('/api/v1/auth/register', user);
  if (response.status !== 201) {
    throw new Error(`Failed to register test user: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return { session, user, userId: response.body.user.id as string };
}

export function getSetCookie(response: request.Response, name: string): string | undefined {
  const header = response.headers['set-cookie'];
  const cookies: string[] = Array.isArray(header) ? header : header ? [header] : [];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}
