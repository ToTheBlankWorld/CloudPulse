import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const app = createApp();

const validService = (overrides: Record<string, unknown> = {}) => ({
  name: 'Primary Website',
  url: 'https://example.com/health',
  intervalSec: 60,
  timeoutMs: 5000,
  slowThresholdMs: 2000,
  ...overrides,
});

describe('service management', () => {
  it('requires authentication for all service endpoints', async () => {
    const response = await new TestSession(app).init();
    expect((await response.get('/api/v1/services')).status).toBe(401);
    expect((await response.post('/api/v1/services', validService())).status).toBe(401);
  });

  it('creates a service scheduled for immediate checking', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.post('/api/v1/services', validService());
    expect(response.status).toBe(201);
    expect(response.body.service).toMatchObject({
      name: 'Primary Website',
      url: 'https://example.com/health',
      hostname: 'example.com',
      intervalSec: 60,
      timeoutMs: 5000,
      slowThresholdMs: 2000,
      monitoringEnabled: true,
      status: 'unknown',
    });
    expect(response.body.service.nextCheckAt).not.toBeNull();
  });

  it('creates a paused service when monitoring is disabled', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.post('/api/v1/services', validService({ monitoringEnabled: false }));
    expect(response.status).toBe(201);
    expect(response.body.service.status).toBe('paused');
    expect(response.body.service.nextCheckAt).toBeNull();
  });

  it('normalises URLs before storing them', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.post(
      '/api/v1/services',
      validService({ url: 'HTTPS://Example.COM:443/status#section' }),
    );
    expect(response.status).toBe(201);
    expect(response.body.service.url).toBe('https://example.com/status');
  });

  it.each([
    ['invalid url', { url: 'not-a-url' }],
    ['localhost', { url: 'http://localhost:3000' }],
    ['private ip', { url: 'http://192.168.1.10/health' }],
    ['cloud metadata', { url: 'http://169.254.169.254/latest/meta-data' }],
    ['metadata hostname', { url: 'http://metadata.google.internal/' }],
    ['credentials in url', { url: 'http://admin:secret@example.com/' }],
    ['unsupported protocol', { url: 'ftp://example.com' }],
    ['disallowed interval', { intervalSec: 7 }],
    ['timeout too small', { timeoutMs: 100 }],
    ['timeout too large', { timeoutMs: 60000 }],
    ['slow threshold too small', { slowThresholdMs: 50 }],
    ['short name', { name: 'a' }],
  ])('rejects invalid service input: %s', async (_label, override) => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.post('/api/v1/services', validService(override));
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects unknown fields (mass assignment protection)', async () => {
    const { session } = await createAuthenticatedSession(app);
    const response = await session.post(
      '/api/v1/services',
      validService({ owner: '507f1f77bcf86cd799439011', status: 'operational' }),
    );
    expect(response.status).toBe(422);
  });

  it('lists, searches, filters, sorts and paginates only the owner’s services', async () => {
    const { session } = await createAuthenticatedSession(app);
    await session.post('/api/v1/services', validService({ name: 'Alpha API', url: 'https://alpha.example.com/' }));
    await session.post('/api/v1/services', validService({ name: 'Beta Docs', url: 'https://docs.beta.example.com/' }));
    await session.post(
      '/api/v1/services',
      validService({ name: 'Gamma Paused', url: 'https://gamma.example.com/', monitoringEnabled: false }),
    );

    const all = await session.get('/api/v1/services');
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(3);
    expect(all.body.pagination).toMatchObject({ page: 1, total: 3, totalPages: 1 });

    const searchByName = await session.get('/api/v1/services?search=alpha');
    expect(searchByName.body.items.map((s: { name: string }) => s.name)).toEqual(['Alpha API']);

    const searchByUrl = await session.get('/api/v1/services?search=docs.beta');
    expect(searchByUrl.body.items.map((s: { name: string }) => s.name)).toEqual(['Beta Docs']);

    const paused = await session.get('/api/v1/services?enabled=false');
    expect(paused.body.items.map((s: { name: string }) => s.name)).toEqual(['Gamma Paused']);

    const statusFilter = await session.get('/api/v1/services?status=unknown');
    expect(statusFilter.body.items).toHaveLength(2);

    const sorted = await session.get('/api/v1/services?sort=name&order=asc');
    expect(sorted.body.items.map((s: { name: string }) => s.name)).toEqual([
      'Alpha API',
      'Beta Docs',
      'Gamma Paused',
    ]);

    const pageOne = await session.get('/api/v1/services?limit=2&page=1&sort=name&order=asc');
    expect(pageOne.body.items).toHaveLength(2);
    expect(pageOne.body.pagination).toMatchObject({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const pageTwo = await session.get('/api/v1/services?limit=2&page=2&sort=name&order=asc');
    expect(pageTwo.body.items).toHaveLength(1);
    expect(pageTwo.body.pagination.hasNextPage).toBe(false);

    const other = await createAuthenticatedSession(app);
    const othersList = await other.session.get('/api/v1/services');
    expect(othersList.body.items).toHaveLength(0);
  });

  it('treats regex characters in search as literal text', async () => {
    const { session } = await createAuthenticatedSession(app);
    await session.post('/api/v1/services', validService({ name: 'Core (prod) API' }));
    await session.post('/api/v1/services', validService({ name: 'Core prod API' }));
    const response = await session.get('/api/v1/services?search=(prod)');
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].name).toBe('Core (prod) API');
  });

  it('enforces ownership on get, update and delete', async () => {
    const owner = await createAuthenticatedSession(app);
    const intruder = await createAuthenticatedSession(app);
    const created = await owner.session.post('/api/v1/services', validService());
    const id = created.body.service.id as string;

    expect((await intruder.session.get(`/api/v1/services/${id}`)).status).toBe(404);
    expect((await intruder.session.patch(`/api/v1/services/${id}`, { name: 'Hijacked' })).status).toBe(404);
    expect((await intruder.session.delete(`/api/v1/services/${id}`)).status).toBe(404);

    // Owner's service is untouched.
    const stillThere = await owner.session.get(`/api/v1/services/${id}`);
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.service.name).toBe('Primary Website');
  });

  it('validates identifiers', async () => {
    const { session } = await createAuthenticatedSession(app);
    expect((await session.get('/api/v1/services/not-an-id')).status).toBe(400);
    expect((await session.get('/api/v1/services/507f1f77bcf86cd799439011')).status).toBe(404);
  });

  it('toggles monitoring and reschedules immediately on re-enable', async () => {
    const { session } = await createAuthenticatedSession(app);
    const created = await session.post('/api/v1/services', validService());
    const id = created.body.service.id as string;

    const paused = await session.patch(`/api/v1/services/${id}`, { monitoringEnabled: false });
    expect(paused.status).toBe(200);
    expect(paused.body.service.status).toBe('paused');
    expect(paused.body.service.nextCheckAt).toBeNull();

    const resumed = await session.patch(`/api/v1/services/${id}`, { monitoringEnabled: true });
    expect(resumed.status).toBe(200);
    expect(resumed.body.service.status).toBe('unknown');
    expect(resumed.body.service.nextCheckAt).not.toBeNull();
  });

  it('resets the status snapshot when the monitored URL changes and rejects unsafe URLs', async () => {
    const { session } = await createAuthenticatedSession(app);
    const created = await session.post('/api/v1/services', validService());
    const id = created.body.service.id as string;

    const bad = await session.patch(`/api/v1/services/${id}`, { url: 'http://127.0.0.1/admin' });
    expect(bad.status).toBe(422);

    const updated = await session.patch(`/api/v1/services/${id}`, {
      url: 'https://status.example.org/ping',
      name: 'Status Page',
      intervalSec: 300,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.service).toMatchObject({
      name: 'Status Page',
      url: 'https://status.example.org/ping',
      hostname: 'status.example.org',
      intervalSec: 300,
      status: 'unknown',
      lastCheckAt: null,
      lastStatusCode: null,
    });
    expect(updated.body.service.nextCheckAt).not.toBeNull();

    const empty = await session.patch(`/api/v1/services/${id}`, {});
    expect(empty.status).toBe(422);
  });

  it('deletes a service and then returns 404', async () => {
    const { session } = await createAuthenticatedSession(app);
    const created = await session.post('/api/v1/services', validService());
    const id = created.body.service.id as string;

    const removed = await session.delete(`/api/v1/services/${id}`);
    expect(removed.status).toBe(204);
    expect((await session.get(`/api/v1/services/${id}`)).status).toBe(404);
    expect((await session.delete(`/api/v1/services/${id}`)).status).toBe(404);
  });
});
