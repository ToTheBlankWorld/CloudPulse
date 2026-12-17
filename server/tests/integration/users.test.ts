import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { TestSession, createAuthenticatedSession, uniqueUser } from '../helpers.js';

const app = createApp();

describe('user settings', () => {
  it('requires authentication', async () => {
    const session = await new TestSession(app).init();
    const response = await session.patch('/api/v1/users/me', { name: 'New Name' });
    expect(response.status).toBe(401);
  });

  it('updates profile fields and alert preferences', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.patch('/api/v1/users/me', {
      name: 'Renamed Operator',
      alertPreferences: {
        emailEnabled: true,
        notifyOnDown: false,
        notifyOnRecovery: true,
        alertEmail: 'Alerts@Example.com',
      },
    });
    expect(response.status).toBe(200);
    expect(response.body.user.name).toBe('Renamed Operator');
    expect(response.body.user.alertPreferences).toMatchObject({
      emailEnabled: true,
      notifyOnDown: false,
      notifyOnRecovery: true,
      alertEmail: 'alerts@example.com',
    });

    const me = await session.get('/api/v1/auth/me');
    expect(me.body.user.name).toBe('Renamed Operator');
  });

  it('rejects an email already used by another account', async () => {
    const first = await createAuthenticatedSession(app);
    const second = await createAuthenticatedSession(app);

    const conflict = await second.session.patch('/api/v1/users/me', { email: first.user.email });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('EMAIL_IN_USE');

    const email = uniqueUser().email;
    const updated = await second.session.patch('/api/v1/users/me', { email });
    expect(updated.status).toBe(200);
    expect(updated.body.user.email).toBe(email);
  });

  it('rejects invalid or unexpected profile fields', async () => {
    const { session } = await createAuthenticatedSession(app);
    expect((await session.patch('/api/v1/users/me', { email: 'nope' })).status).toBe(422);
    expect((await session.patch('/api/v1/users/me', { role: 'admin' })).status).toBe(422);
    expect((await session.patch('/api/v1/users/me', {})).status).toBe(422);
  });

  it('changes password, invalidates old credentials and old access tokens, and keeps the current session', async () => {
    const { session, user } = await createAuthenticatedSession(app);
    const oldAccessToken = session.accessToken;

    const wrongCurrent = await session.patch('/api/v1/users/me/password', {
      currentPassword: 'NotThePassword1',
      newPassword: 'BrandNewPass456',
    });
    expect(wrongCurrent.status).toBe(401);
    expect(wrongCurrent.body.error.code).toBe('INVALID_PASSWORD');

    const same = await session.patch('/api/v1/users/me/password', {
      currentPassword: user.password,
      newPassword: user.password,
    });
    expect(same.status).toBe(422);

    const changed = await session.patch('/api/v1/users/me/password', {
      currentPassword: user.password,
      newPassword: 'BrandNewPass456',
    });
    expect(changed.status).toBe(200);
    expect(changed.body.user.email).toBe(user.email);

    // Current session received fresh cookies and still works.
    expect((await session.get('/api/v1/auth/me')).status).toBe(200);

    // Previous access token was invalidated by the token version bump.
    const withOldAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', `cp_access=${oldAccessToken}`);
    expect(withOldAccess.status).toBe(401);

    // Old password no longer works; new password does.
    const loginSession = await new TestSession(app).init();
    const oldLogin = await loginSession.post('/api/v1/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await loginSession.post('/api/v1/auth/login', {
      email: user.email,
      password: 'BrandNewPass456',
    });
    expect(newLogin.status).toBe(200);
  });
});
