import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { MAX_ACTIVE_SESSIONS, UserModel } from '../../src/modules/auth/user.model.js';
import { TestSession, createAuthenticatedSession, getSetCookie, uniqueUser } from '../helpers.js';
import { REFRESH_COOKIE } from '../../src/modules/auth/auth.tokens.js';

const app = createApp();

describe('authentication', () => {
  it('bootstraps a readable CSRF cookie and returns the token', async () => {
    const response = await request(app).get('/api/v1/auth/csrf');
    expect(response.status).toBe(200);
    expect(response.body.csrfToken).toMatch(/^[a-f0-9]{64}$/);
    const cookie = getSetCookie(response, 'cp_csrf');
    expect(cookie).toBeDefined();
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('rejects state-changing requests without a valid CSRF token', async () => {
    const user = uniqueUser();
    const missing = await request(app).post('/api/v1/auth/register').send(user);
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe('CSRF_INVALID');

    const wrong = await request(app)
      .post('/api/v1/auth/register')
      .set('Cookie', `cp_csrf=${'a'.repeat(64)}`)
      .set('X-CSRF-Token', 'b'.repeat(64))
      .send(user);
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe('CSRF_INVALID');
  });

  it('rejects disallowed browser origins', async () => {
    const session = await new TestSession(app).init();
    const response = await session.agent
      .post('/api/v1/auth/register')
      .set('X-CSRF-Token', session.csrfToken)
      .set('Origin', 'https://evil.example')
      .send(uniqueUser());
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('registers a user, issues secure cookies, and never returns the password hash', async () => {
    const user = uniqueUser();
    const session = await new TestSession(app).init();
    const response = await session.post('/api/v1/auth/register', user);

    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({ name: user.name, email: user.email, role: 'user' });
    expect(response.body.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain(user.password);

    const accessCookie = getSetCookie(response, 'cp_access');
    const refreshCookie = getSetCookie(response, REFRESH_COOKIE);
    expect(accessCookie).toMatch(/HttpOnly/i);
    expect(accessCookie).toMatch(/SameSite=Lax/i);
    expect(accessCookie).toMatch(/Path=\//);
    expect(refreshCookie).toMatch(/HttpOnly/i);
    expect(refreshCookie).toMatch(/SameSite=Strict/i);
    expect(refreshCookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('validates registration input and rejects unexpected fields', async () => {
    const session = await new TestSession(app).init();

    const weak = await session.post('/api/v1/auth/register', {
      name: 'Weak Password',
      email: 'weak@example.com',
      password: 'short',
    });
    expect(weak.status).toBe(422);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
    expect(weak.body.error.details.some((d: { path: string }) => d.path === 'password')).toBe(true);

    const invalidEmail = await session.post('/api/v1/auth/register', {
      name: 'Bad Email',
      email: 'not-an-email',
      password: 'CloudPulse123',
    });
    expect(invalidEmail.status).toBe(422);

    const massAssignment = await session.post('/api/v1/auth/register', {
      ...uniqueUser(),
      role: 'admin',
    });
    expect(massAssignment.status).toBe(422);
  });

  it('rejects duplicate email registration case-insensitively', async () => {
    const { user } = await createAuthenticatedSession(app);
    const session = await new TestSession(app).init();
    const duplicate = await session.post('/api/v1/auth/register', {
      ...uniqueUser(),
      email: user.email.toUpperCase(),
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('EMAIL_IN_USE');
  });

  it('logs in with correct credentials and rejects wrong ones with a generic message', async () => {
    const { user } = await createAuthenticatedSession(app);
    const session = await new TestSession(app).init();

    const wrongPassword = await session.post('/api/v1/auth/login', {
      email: user.email,
      password: 'WrongPassword1',
    });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error.message).toBe('Invalid email or password');

    const unknownEmail = await session.post('/api/v1/auth/login', {
      email: 'nobody@example.com',
      password: 'WrongPassword1',
    });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.error.message).toBe('Invalid email or password');

    const success = await session.post('/api/v1/auth/login', {
      email: `  ${user.email.toUpperCase()} `,
      password: user.password,
    });
    expect(success.status).toBe(200);
    expect(success.body.user.email).toBe(user.email);

    const me = await session.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(user.email);
  });

  it('requires authentication for /auth/me', async () => {
    const response = await request(app).get('/api/v1/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rotates refresh tokens and rejects replay of a consumed refresh token', async () => {
    const { session } = await createAuthenticatedSession(app);
    const originalRefresh = session.refreshToken;
    expect(originalRefresh.length).toBeGreaterThan(20);

    const refreshed = await session.post('/api/v1/auth/refresh');
    expect(refreshed.status).toBe(200);
    expect(session.refreshToken).not.toBe(originalRefresh);

    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`cp_refresh=${originalRefresh}`, `cp_csrf=${session.csrfToken}`])
      .set('X-CSRF-Token', session.csrfToken);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_INVALID');

    // The rotated token remains usable.
    const second = await session.post('/api/v1/auth/refresh');
    expect(second.status).toBe(200);
  });

  it('rejects replay of a consumed refresh token issued by login', async () => {
    const { user, userId } = await createAuthenticatedSession(app);
    const loginSession = await new TestSession(app).init();
    const login = await loginSession.post('/api/v1/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(login.status).toBe(200);

    const afterLogin = await UserModel.findById(userId).lean();
    const loginJtis = (afterLogin?.sessions ?? []).map((session) => session.jti);
    expect(new Set(loginJtis).size).toBe(loginJtis.length);

    const originalRefresh = loginSession.refreshToken;
    const refreshed = await loginSession.post('/api/v1/auth/refresh');
    expect(refreshed.status).toBe(200);
    expect(loginSession.refreshToken).not.toBe(originalRefresh);

    // The consumed login refresh token must not be accepted a second time.
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`cp_refresh=${originalRefresh}`, `cp_csrf=${loginSession.csrfToken}`])
      .set('X-CSRF-Token', loginSession.csrfToken);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_INVALID');

    // The rotated token remains usable and no duplicate session ids are stored.
    const second = await loginSession.post('/api/v1/auth/refresh');
    expect(second.status).toBe(200);
    const afterRefresh = await UserModel.findById(userId).lean();
    const jtis = (afterRefresh?.sessions ?? []).map((session) => session.jti);
    expect(new Set(jtis).size).toBe(jtis.length);
  });

  it('caps stored active sessions at MAX_ACTIVE_SESSIONS across repeated logins', async () => {
    const { user, userId } = await createAuthenticatedSession(app);
    const sessions: TestSession[] = [];
    let last: TestSession | null = null;

    for (let index = 0; index < MAX_ACTIVE_SESSIONS + 2; index += 1) {
      const session = await new TestSession(app).init();
      const response = await session.post('/api/v1/auth/login', {
        email: user.email,
        password: user.password,
      });
      expect(response.status).toBe(200);
      sessions.push(session);
      last = session;
    }

    const stored = await UserModel.findById(userId).lean();
    const jtis = (stored?.sessions ?? []).map((session) => session.jti);
    expect(jtis).toHaveLength(MAX_ACTIVE_SESSIONS);
    expect(new Set(jtis).size).toBe(MAX_ACTIVE_SESSIONS);

    // The newest login still works after older sessions are pruned.
    const refreshed = await last!.post('/api/v1/auth/refresh');
    expect(refreshed.status).toBe(200);
  });

  it('logout clears cookies and invalidates existing access and refresh tokens', async () => {
    const { session } = await createAuthenticatedSession(app);
    const accessBeforeLogout = session.accessToken;
    const refreshBeforeLogout = session.refreshToken;

    expect((await session.get('/api/v1/auth/me')).status).toBe(200);

    const logout = await session.post('/api/v1/auth/logout');
    expect(logout.status).toBe(204);
    const cleared = getSetCookie(logout, 'cp_access');
    expect(cleared).toMatch(/cp_access=;/);

    // Old access token is rejected because tokenVersion was bumped.
    const meWithOldAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', `cp_access=${accessBeforeLogout}`);
    expect(meWithOldAccess.status).toBe(401);

    // Old refresh token is rejected because all sessions were removed.
    const refreshWithOldToken = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`cp_refresh=${refreshBeforeLogout}`, `cp_csrf=${session.csrfToken}`])
      .set('X-CSRF-Token', session.csrfToken);
    expect(refreshWithOldToken.status).toBe(401);
  });

  it('rejects tampered access tokens', async () => {
    const { session } = await createAuthenticatedSession(app);
    const tampered = `${session.accessToken.slice(0, -2)}xx`;
    const response = await request(app).get('/api/v1/auth/me').set('Cookie', `cp_access=${tampered}`);
    expect(response.status).toBe(401);
  });
});
