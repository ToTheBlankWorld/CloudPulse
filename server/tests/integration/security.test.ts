import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { AlertModel } from '../../src/modules/alerts/alert.model.js';
import { TestSession, createAuthenticatedSession, uniqueUser } from '../helpers.js';

const app = createApp();
const ALLOWED_ORIGIN = 'http://localhost:5173';
const TARGET = 'http://monitor-test.example.test';

async function createService(session: TestSession, overrides: Record<string, unknown> = {}) {
  const response = await session.post('/api/v1/services', {
    name: 'Security API',
    url: `${TARGET}/health`,
    intervalSec: 30,
    timeoutMs: 2000,
    slowThresholdMs: 1500,
    ...overrides,
  });
  expect(response.status).toBe(201);
  return response.body.service as { id: string };
}

describe('security headers and CORS', () => {
  it('sets hardening headers and hides the server fingerprint', async () => {
    const response = await request(app).get('/api/v1/health');
    expect(response.status).toBe(200);

    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['cross-origin-resource-policy']).toBe('same-site');
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['strict-transport-security']).toContain('max-age=');

    // Health responses stay minimal and never expose connection strings or secrets.
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('mongodb');
    expect(serialized).not.toContain('SECRET');
    expect(response.body).toMatchObject({ status: 'ok', service: 'cloudpulse-api', database: 'connected' });
  });

  it('allows the configured SPA origin with credentials and rejects other origins', async () => {
    const preflight = await request(app)
      .options('/api/v1/services')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-csrf-token');

    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');
    expect(preflight.headers['access-control-allow-headers']).toMatch(/X-CSRF-Token/i);

    const ordinary = await request(app).get('/api/v1/health').set('Origin', ALLOWED_ORIGIN);
    expect(ordinary.status).toBe(200);
    expect(ordinary.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);

    const blocked = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('ORIGIN_NOT_ALLOWED');

    const blockedPreflight = await request(app)
      .options('/api/v1/services')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'DELETE');
    expect(blockedPreflight.status).toBe(403);
  });
});

describe('CSRF protection', () => {
  it('blocks cookie-authenticated mutations without a matching token even when cookies are valid', async () => {
    const { session } = await createAuthenticatedSession(app);

    const withoutHeader = await session.agent.post('/api/v1/alerts/test');
    expect(withoutHeader.status).toBe(403);
    expect(withoutHeader.body.error.code).toBe('CSRF_INVALID');
    expect(await AlertModel.countDocuments({})).toBe(0);

    const wrongHeader = await session.agent
      .post('/api/v1/alerts/test')
      .set('X-CSRF-Token', 'f'.repeat(64));
    expect(wrongHeader.status).toBe(403);
    expect(wrongHeader.body.error.code).toBe('CSRF_INVALID');
    expect(await AlertModel.countDocuments({})).toBe(0);

    const mismatchedCookie = await request(app)
      .post('/api/v1/alerts/test')
      .set('Cookie', [`cp_access=${session.accessToken}`, `cp_csrf=${session.csrfToken}`])
      .set('X-CSRF-Token', 'short');
    expect(mismatchedCookie.status).toBe(403);
    expect(mismatchedCookie.body.error.code).toBe('CSRF_INVALID');

    // Safe reads do not require the header, and the properly signed mutation succeeds.
    expect((await session.agent.get('/api/v1/services')).status).toBe(200);
    const allowed = await session.post('/api/v1/alerts/test');
    expect(allowed.status).toBe(201);
  });
});

describe('request parsing and input hardening', () => {
  it('rejects malformed JSON with a safe 400 envelope', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', session.csrfToken)
      .set('Content-Type', 'application/json')
      .send('{"email": "operator@example.com", ');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: { code: 'MALFORMED_JSON', message: 'Request body contains invalid JSON' },
    });
    expect(JSON.stringify(response.body)).not.toContain('at JSON.parse');
  });

  it('rejects oversized request bodies with 413 instead of a generic 500', async () => {
    const session = await new TestSession(app).init();
    const oversized = JSON.stringify({
      ...uniqueUser(),
      padding: 'x'.repeat(120_000),
    });
    const response = await session.agent
      .post('/api/v1/auth/register')
      .set('X-CSRF-Token', session.csrfToken)
      .set('Content-Type', 'application/json')
      .send(oversized);

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(response.body.error.message).toBe('Request body is too large');
  });

  it('rejects NoSQL operator payloads at the validation layer', async () => {
    const session = await new TestSession(app).init();

    const emailOperator = await session.post('/api/v1/auth/login', {
      email: { $ne: null },
      password: 'anything',
    });
    expect(emailOperator.status).toBe(422);
    expect(emailOperator.body.error.code).toBe('VALIDATION_ERROR');

    const passwordOperator = await session.post('/api/v1/auth/login', {
      email: 'operator@example.com',
      password: { $gt: '' },
    });
    expect(passwordOperator.status).toBe(422);
    expect(passwordOperator.body.error.code).toBe('VALIDATION_ERROR');

    const arrayInjection = await session.post('/api/v1/auth/login', {
      email: ['operator@example.com'],
      password: 'CloudPulse123',
    });
    expect(arrayInjection.status).toBe(422);
  });

  it('rejects unexpected fields, including prototype-pollution keys, without mutating prototypes', async () => {
    const session = await new TestSession(app).init();
    const base = uniqueUser();

    const massAssignment = await session.post('/api/v1/auth/register', {
      ...base,
      role: 'admin',
    });
    expect(massAssignment.status).toBe(422);
    expect(massAssignment.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(massAssignment.body.error.details)).toContain('role');

    // Built as raw JSON so `__proto__` is a real own key (an object literal would only set the prototype).
    const rawPolluted = `{"name":"${base.name}","email":"polluted.${Date.now()}@example.com","password":"${base.password}","__proto__":{"polluted":true}}`;
    const polluted = await session.agent
      .post('/api/v1/auth/register')
      .set('X-CSRF-Token', session.csrfToken)
      .set('Content-Type', 'application/json')
      .send(rawPolluted);
    expect(polluted.status).toBe(422);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const { session: authed } = await createAuthenticatedSession(app);
    const serviceMassAssignment = await authed.patch('/api/v1/services/507f1f77bcf86cd799439011', {
      owner: '507f1f77bcf86cd799439012',
    });
    // Strict schema rejection happens before ownership lookup; either way no reassignment occurs.
    expect([404, 422]).toContain(serviceMassAssignment.status);
  });

  it('escapes user search input before building regular expressions', async () => {
    const { session } = await createAuthenticatedSession(app);
    await createService(session, { name: 'Alpha (prod)' });
    await createService(session, { name: 'Beta', url: `${TARGET}/beta` });

    const literal = await session.get(`/api/v1/services?search=${encodeURIComponent('(prod)')}`);
    expect(literal.status).toBe(200);
    expect(literal.body.items).toHaveLength(1);
    expect(literal.body.items[0].name).toBe('Alpha (prod)');

    const wildcard = await session.get(`/api/v1/services?search=${encodeURIComponent('.*')}`);
    expect(wildcard.status).toBe(200);
    expect(wildcard.body.items).toHaveLength(0);

    const unclosedGroup = await session.get(
      `/api/v1/services?search=${encodeURIComponent('[unclosed')}`,
    );
    expect(unclosedGroup.status).toBe(200);
    expect(unclosedGroup.body.pagination.total).toBe(0);
  });
});

describe('error envelopes and identifiers', () => {
  it('returns safe, structured errors for invalid ids, missing resources and unknown routes', async () => {
    const { session } = await createAuthenticatedSession(app);

    const invalidId = await session.get('/api/v1/services/not-a-valid-object-id');
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.error.code).toBe('INVALID_IDENTIFIER');
    expect(invalidId.body.error.details).toBeUndefined();

    const missing = await session.get('/api/v1/services/507f1f77bcf86cd799439099');
    expect(missing.status).toBe(404);
    expect(Object.keys(missing.body)).toEqual(['error']);
    expect(Object.keys(missing.body.error).sort()).toEqual(['code', 'message']);

    const unknown = await session.get('/api/v1/does-not-exist');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
    expect(JSON.stringify(unknown.body)).not.toMatch(/\bat\s+\w+/);

    const unauthenticated = await request(app).get('/api/v1/services');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.error.code).toBe('UNAUTHENTICATED');
    expect(unauthenticated.body.error.details).toBeUndefined();
  });

  it('does not reveal whether another user owns a resource', async () => {
    const owner = await createAuthenticatedSession(app);
    const other = await createAuthenticatedSession(app);
    const service = await createService(owner.session);

    const read = await other.session.get(`/api/v1/services/${service.id}`);
    expect(read.status).toBe(404);
    expect(read.body.error.code).toBe('SERVICE_NOT_FOUND');

    const update = await other.session.patch(`/api/v1/services/${service.id}`, { name: 'Hijacked' });
    expect(update.status).toBe(404);

    const remove = await other.session.delete(`/api/v1/services/${service.id}`);
    expect(remove.status).toBe(404);

    const check = await other.session.post(`/api/v1/services/${service.id}/check`);
    expect(check.status).toBe(404);

    // The legitimate owner still sees the untouched service.
    const owned = await owner.session.get(`/api/v1/services/${service.id}`);
    expect(owned.status).toBe(200);
    expect(owned.body.service.name).toBe('Security API');
  });
});
