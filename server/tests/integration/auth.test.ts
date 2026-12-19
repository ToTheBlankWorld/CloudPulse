import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { MAX_ACTIVE_SESSIONS, UserModel } from '../../src/modules/auth/user.model.js';
import {
  PENDING_SIGNUP_MAX_ATTEMPTS,
  PendingSignupModel,
} from '../../src/modules/auth/pending-signup.model.js';
import {
  resetEmailSender,
  setOtpEmailSender,
  type EmailDeliveryResult,
  type EmailMessage,
} from '../../src/modules/alerts/email.sender.js';
import {
  TestSession,
  createAuthenticatedSession,
  createCapturedOtpSender,
  extractSignupOtp,
  getSetCookie,
  uniqueUser,
} from '../helpers.js';
import { REFRESH_COOKIE } from '../../src/modules/auth/auth.tokens.js';

const app = createApp();

function useOtpCapture(
  outcome?: (message: EmailMessage) => Promise<EmailDeliveryResult> | EmailDeliveryResult,
) {
  const sender = createCapturedOtpSender(outcome);
  setOtpEmailSender(sender);
  return sender;
}

afterEach(() => {
  resetEmailSender();
});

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

  it('emails a verification code, withholds the account and session until verification, then registers the user', async () => {
    const sender = useOtpCapture();
    const user = uniqueUser();
    const session = await new TestSession(app).init();
    const mixedCaseEmail = `  ${user.email.toUpperCase()}  `;
    const start = await session.post('/api/v1/auth/register', { ...user, email: mixedCaseEmail });

    expect(start.status).toBe(202);
    expect(start.body).toMatchObject({ verificationRequired: true, email: user.email });
    expect(Date.parse(start.body.expiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(start.body.resendAvailableAt)).toBeGreaterThan(Date.now());
    expect(getSetCookie(start, 'cp_access')).toBeUndefined();
    expect(getSetCookie(start, REFRESH_COOKIE)).toBeUndefined();
    expect(await UserModel.exists({ email: user.email })).toBeNull();
    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(1);
    expect((await session.get('/api/v1/auth/me')).status).toBe(401);

    expect(sender.sent).toHaveLength(1);
    const message = sender.sent[0]!;
    expect(message.to).toBe(user.email);
    expect(message.subject).toContain('verification code');
    const otp = extractSignupOtp(message);
    expect(message.text).toContain(`Verification code: ${otp}`);
    expect(message.html).toContain(otp);
    expect(message.idempotencyKey).toMatch(/^cloudpulse-signup-otp-/);

    const pending = await PendingSignupModel.findOne({ email: user.email }).lean();
    expect(pending?.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(pending?.otpHash).not.toContain(otp);
    expect(pending?.passwordHash).not.toBe(user.password);

    const wrongOtp = otp === '000000' ? '111111' : '000000';
    const wrong = await session.post('/api/v1/auth/register/verify', {
      email: user.email,
      otp: wrongOtp,
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('OTP_INVALID');
    expect(wrong.body.error.details).toEqual({ attemptsRemaining: 4 });
    expect(await UserModel.exists({ email: user.email })).toBeNull();

    const response = await session.post('/api/v1/auth/register/verify', {
      email: mixedCaseEmail,
      otp,
    });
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

    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(0);
    const me = await session.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(user.email);
  });

  it('rejects registration when AgentMail is not configured', async () => {
    const session = await new TestSession(app).init();
    const user = uniqueUser();
    const response = await session.post('/api/v1/auth/register', user);

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('EMAIL_UNAVAILABLE');
    expect(getSetCookie(response, 'cp_access')).toBeUndefined();
    expect(await UserModel.exists({ email: user.email })).toBeNull();
    expect(await PendingSignupModel.countDocuments({})).toBe(0);
  });

  it('discards the pending signup when the verification email cannot be delivered', async () => {
    const user = uniqueUser();
    const session = await new TestSession(app).init();

    useOtpCapture(() => ({
      status: 'failed',
      provider: 'agentmail',
      detail: 'AgentMail is temporarily unavailable.',
      errorCode: 'PROVIDER_UNAVAILABLE',
      attempts: 3,
    }));
    const failed = await session.post('/api/v1/auth/register', user);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('EMAIL_DELIVERY_FAILED');
    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(0);

    useOtpCapture(() => {
      throw new Error('unexpected transport failure with secret');
    });
    const thrown = await session.post('/api/v1/auth/register', user);
    expect(thrown.status).toBe(503);
    expect(thrown.body.error.code).toBe('EMAIL_DELIVERY_FAILED');
    expect(JSON.stringify(thrown.body)).not.toContain('secret');
    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(0);
    expect(await UserModel.exists({ email: user.email })).toBeNull();
  });

  it('enforces a resend cooldown and issues a fresh code after it elapses', async () => {
    const sender = useOtpCapture();
    const user = uniqueUser();
    const session = await new TestSession(app).init();

    const first = await session.post('/api/v1/auth/register', user);
    expect(first.status).toBe(202);

    const cooldown = await session.post('/api/v1/auth/register', user);
    expect(cooldown.status).toBe(429);
    expect(cooldown.body.error.code).toBe('OTP_COOLDOWN');
    expect(cooldown.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(cooldown.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(sender.sent).toHaveLength(1);

    // A wrong attempt, then the cooldown elapses: resending replaces the code and resets attempts.
    const firstOtp = extractSignupOtp(sender.sent[0]);
    const wrongOtp = firstOtp === '000000' ? '111111' : '000000';
    expect(
      (
        await session.post('/api/v1/auth/register/verify', {
          email: user.email,
          otp: wrongOtp,
        })
      ).status,
    ).toBe(400);
    await PendingSignupModel.updateOne(
      { email: user.email },
      { $set: { lastSentAt: new Date(Date.now() - 61_000) } },
    );

    const second = await session.post('/api/v1/auth/register', user);
    expect(second.status).toBe(202);
    expect(sender.sent).toHaveLength(2);
    const refreshedPending = await PendingSignupModel.findOne({ email: user.email }).lean();
    expect(refreshedPending?.attempts).toBe(0);

    const secondOtp = extractSignupOtp(sender.sent[1]);
    const verified = await session.post('/api/v1/auth/register/verify', {
      email: user.email,
      otp: secondOtp,
    });
    expect(verified.status).toBe(201);
  });

  it('rejects an expired verification code and removes the pending signup', async () => {
    const sender = useOtpCapture();
    const user = uniqueUser();
    const session = await new TestSession(app).init();

    expect((await session.post('/api/v1/auth/register', user)).status).toBe(202);
    const otp = extractSignupOtp(sender.sent[0]);
    await PendingSignupModel.updateOne(
      { email: user.email },
      { $set: { expiresAt: new Date(Date.now() - 1_000) } },
    );

    const expired = await session.post('/api/v1/auth/register/verify', { email: user.email, otp });
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('OTP_INVALID');
    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(0);
    expect(await UserModel.exists({ email: user.email })).toBeNull();
  });

  it('locks verification after too many wrong attempts without allowing a cooldown bypass', async () => {
    const sender = useOtpCapture();
    const user = uniqueUser();
    const session = await new TestSession(app).init();
    expect((await session.post('/api/v1/auth/register', user)).status).toBe(202);
    const otp = extractSignupOtp(sender.sent[0]);
    const wrongOtp = otp === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < PENDING_SIGNUP_MAX_ATTEMPTS - 1; attempt += 1) {
      const response = await session.post('/api/v1/auth/register/verify', {
        email: user.email,
        otp: wrongOtp,
      });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('OTP_INVALID');
      expect(response.body.error.details).toEqual({
        attemptsRemaining: PENDING_SIGNUP_MAX_ATTEMPTS - 1 - attempt,
      });
    }

    const locked = await session.post('/api/v1/auth/register/verify', {
      email: user.email,
      otp: wrongOtp,
    });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');

    // Even the correct code is rejected once the attempt cap is reached.
    const stillLocked = await session.post('/api/v1/auth/register/verify', {
      email: user.email,
      otp,
    });
    expect(stillLocked.status).toBe(429);
    expect(stillLocked.body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');
    expect(await UserModel.exists({ email: user.email })).toBeNull();

    // The pending row is retained through the cooldown so resending cannot bypass it.
    const immediateResend = await session.post('/api/v1/auth/register', user);
    expect(immediateResend.status).toBe(429);
    expect(immediateResend.body.error.code).toBe('OTP_COOLDOWN');

    await PendingSignupModel.updateOne(
      { email: user.email },
      { $set: { lastSentAt: new Date(Date.now() - 61_000) } },
    );
    const resent = await session.post('/api/v1/auth/register', user);
    expect(resent.status).toBe(202);
    expect(sender.sent).toHaveLength(2);
    const verified = await session.post('/api/v1/auth/register/verify', {
      email: user.email,
      otp: extractSignupOtp(sender.sent[1]),
    });
    expect(verified.status).toBe(201);
  });

  it('consumes a verification code only once, even under concurrent requests', async () => {
    const sender = useOtpCapture();
    const user = uniqueUser();
    const firstSession = await new TestSession(app).init();
    const secondSession = await new TestSession(app).init();

    expect((await firstSession.post('/api/v1/auth/register', user)).status).toBe(202);
    const otp = extractSignupOtp(sender.sent[0]);

    const [first, second] = await Promise.all([
      firstSession.post('/api/v1/auth/register/verify', { email: user.email, otp }),
      secondSession.post('/api/v1/auth/register/verify', { email: user.email, otp }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 400]);
    expect(await UserModel.countDocuments({ email: user.email })).toBe(1);
    expect(await PendingSignupModel.countDocuments({ email: user.email })).toBe(0);
  });

  it('strictly validates the verification payload', async () => {
    const session = await new TestSession(app).init();

    const shortCode = await session.post('/api/v1/auth/register/verify', {
      email: 'person@example.com',
      otp: '123',
    });
    expect(shortCode.status).toBe(422);
    expect(shortCode.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      shortCode.body.error.details.some((detail: { path: string }) => detail.path === 'otp'),
    ).toBe(true);

    const extraField = await session.post('/api/v1/auth/register/verify', {
      email: 'person@example.com',
      otp: '123456',
      role: 'admin',
    });
    expect(extraField.status).toBe(422);
    expect(extraField.body.error.code).toBe('VALIDATION_ERROR');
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
