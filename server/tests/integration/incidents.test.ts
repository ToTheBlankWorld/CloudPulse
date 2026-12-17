import { Types } from 'mongoose';
import nock from 'nock';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { IncidentModel } from '../../src/modules/incidents/incident.model.js';
import { ServiceModel } from '../../src/modules/services/service.model.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const app = createApp();
const HOST = 'http://incident-test.example.test';

interface IncidentPayload {
  id: string;
  serviceId: string;
  serviceName: string | null;
  status: string;
  active: boolean;
  startedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  durationSec: number | null;
  failureReason: string;
  errorType: string | null;
  lastError: string | null;
  failureCount: number;
}

interface ServicePayload {
  id: string;
  status: string;
  activeIncidentId: string | null;
}

async function createService(
  session: Awaited<ReturnType<typeof createAuthenticatedSession>>['session'],
  name: string,
  host = HOST,
): Promise<string> {
  const response = await session.post('/api/v1/services', {
    name,
    url: `${host}/${name.toLowerCase().replace(/\s+/g, '-')}`,
    intervalSec: 60,
  });
  expect(response.status).toBe(201);
  return response.body.service.id as string;
}

async function seedIncident(overrides: {
  serviceId: string;
  ownerId: string;
  status?: 'open' | 'acknowledged' | 'resolved';
  startedAt: Date;
  resolvedAt?: Date | null;
  durationSec?: number | null;
  failureReason?: string;
  failureCount?: number;
}): Promise<string> {
  const status = overrides.status ?? 'open';
  const incident = await IncidentModel.create({
    service: new Types.ObjectId(overrides.serviceId),
    owner: new Types.ObjectId(overrides.ownerId),
    status,
    active: status !== 'resolved',
    startedAt: overrides.startedAt,
    acknowledgedAt: status === 'acknowledged' ? new Date(overrides.startedAt.getTime() + 60_000) : null,
    resolvedAt: overrides.resolvedAt ?? (status === 'resolved' ? new Date() : null),
    durationSec: overrides.durationSec ?? null,
    failureReason: overrides.failureReason ?? 'HTTP 503 Service Unavailable',
    errorType: 'http_status',
    lastError: overrides.failureReason ?? 'HTTP 503 Service Unavailable',
    lastFailedAt: overrides.startedAt,
    failureCount: overrides.failureCount ?? 1,
  });
  return String(incident._id);
}

afterEach(() => {
  nock.cleanAll();
});

describe('incident history', () => {
  it('lists incidents newest first with service names, filters and pagination', async () => {
    const owner = await createAuthenticatedSession(app);
    const alpha = await createService(owner.session, 'Alpha API');
    const beta = await createService(owner.session, 'Beta API');

    const now = Date.now();
    const oldId = await seedIncident({
      serviceId: alpha,
      ownerId: owner.userId,
      status: 'resolved',
      startedAt: new Date(now - 10 * 24 * 60 * 60 * 1000),
      resolvedAt: new Date(now - 10 * 24 * 60 * 60 * 1000 + 300_000),
      durationSec: 300,
    });
    const activeId = await seedIncident({
      serviceId: alpha,
      ownerId: owner.userId,
      status: 'open',
      startedAt: new Date(now - 2 * 60 * 60 * 1000),
    });
    const ackId = await seedIncident({
      serviceId: beta,
      ownerId: owner.userId,
      status: 'acknowledged',
      startedAt: new Date(now - 30 * 60 * 1000),
    });

    const all = await owner.session.get('/api/v1/incidents');
    expect(all.status).toBe(200);
    expect(all.body.items.map((item: IncidentPayload) => item.id)).toEqual([ackId, activeId, oldId]);
    expect(all.body.items[0]).toMatchObject({ serviceName: 'Beta API', status: 'acknowledged' });
    expect(all.body.items[2]).toMatchObject({ serviceName: 'Alpha API', status: 'resolved' });
    expect(all.body.pagination).toMatchObject({ page: 1, limit: 20, total: 3, totalPages: 1 });

    const onlyOpen = await owner.session.get('/api/v1/incidents?status=open');
    expect(onlyOpen.body.items.map((item: IncidentPayload) => item.id)).toEqual([activeId]);

    const onlyAlpha = await owner.session.get(`/api/v1/incidents?serviceId=${alpha}`);
    expect(onlyAlpha.body.items.map((item: IncidentPayload) => item.id)).toEqual([activeId, oldId]);

    const recent = await owner.session.get('/api/v1/incidents?range=24h');
    expect(recent.body.items.map((item: IncidentPayload) => item.id)).toEqual([ackId, activeId]);

    const activeOnly = await owner.session.get('/api/v1/incidents?active=true');
    expect(activeOnly.body.items.map((item: IncidentPayload) => item.id)).toEqual([ackId, activeId]);
    const resolvedOnly = await owner.session.get('/api/v1/incidents?active=false&status=resolved');
    expect(resolvedOnly.body.items.map((item: IncidentPayload) => item.id)).toEqual([oldId]);
    expect((await owner.session.get('/api/v1/incidents?active=maybe')).status).toBe(422);

    const page2 = await owner.session.get('/api/v1/incidents?limit=2&page=2');
    expect(page2.body.items.map((item: IncidentPayload) => item.id)).toEqual([oldId]);
    expect(page2.body.pagination).toMatchObject({
      page: 2,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const invalidStatus = await owner.session.get('/api/v1/incidents?status=exploded');
    expect(invalidStatus.status).toBe(422);
    const invalidRange = await owner.session.get('/api/v1/incidents?range=1y');
    expect(invalidRange.status).toBe(422);
    const invalidService = await owner.session.get('/api/v1/incidents?serviceId=nope');
    expect(invalidService.status).toBe(422);
  });

  it('isolates incident history per owner', async () => {
    const owner = await createAuthenticatedSession(app);
    const other = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Private API');
    const incidentId = await seedIncident({
      serviceId,
      ownerId: owner.userId,
      startedAt: new Date(),
    });

    const otherList = await other.session.get('/api/v1/incidents');
    expect(otherList.status).toBe(200);
    expect(otherList.body.items).toHaveLength(0);

    expect((await other.session.get(`/api/v1/incidents/${incidentId}`)).status).toBe(404);
    expect((await other.session.post(`/api/v1/incidents/${incidentId}/acknowledge`)).status).toBe(404);
    expect((await other.session.post(`/api/v1/incidents/${incidentId}/resolve`)).status).toBe(404);

    // The incident was untouched by the failed cross-user actions.
    const stored = await IncidentModel.findById(incidentId).lean();
    expect(stored).toMatchObject({ status: 'open', active: true });
  });

  it('requires authentication and validates incident ids', async () => {
    const { session } = await createAuthenticatedSession(app);
    expect((await session.get('/api/v1/incidents/not-an-id')).status).toBe(400);
    expect((await session.get('/api/v1/incidents/507f1f77bcf86cd799439011')).status).toBe(404);
    expect((await session.post('/api/v1/incidents/not-an-id/acknowledge')).status).toBe(400);
    expect((await session.post('/api/v1/incidents/not-an-id/resolve')).status).toBe(400);

    const anonymous = await new TestSession(app).init();
    expect((await anonymous.get('/api/v1/incidents')).status).toBe(401);
  });
});

describe('incident lifecycle actions', () => {
  it('returns a single owned incident with its service name', async () => {
    const owner = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Detail API');
    const incidentId = await seedIncident({
      serviceId,
      ownerId: owner.userId,
      startedAt: new Date(),
      failureReason: 'Request timed out after 10000 ms',
    });

    const response = await owner.session.get(`/api/v1/incidents/${incidentId}`);
    expect(response.status).toBe(200);
    expect(response.body.incident).toMatchObject({
      id: incidentId,
      serviceId,
      serviceName: 'Detail API',
      status: 'open',
      active: true,
      failureReason: 'Request timed out after 10000 ms',
      failureCount: 1,
    });
  });

  it('acknowledges an open incident idempotently and rejects resolved incidents', async () => {
    const owner = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Ack API');
    const incidentId = await seedIncident({ serviceId, ownerId: owner.userId, startedAt: new Date() });

    const first = await owner.session.post(`/api/v1/incidents/${incidentId}/acknowledge`);
    expect(first.status).toBe(200);
    expect(first.body.incident).toMatchObject({ status: 'acknowledged', active: true });
    expect(first.body.incident.acknowledgedAt).not.toBeNull();
    const acknowledgedAt = first.body.incident.acknowledgedAt as string;

    const stored = await IncidentModel.findById(incidentId).lean();
    expect(stored?.acknowledgedBy?.toString()).toBe(owner.userId);

    // Idempotent: acknowledging again keeps the original timestamp.
    const second = await owner.session.post(`/api/v1/incidents/${incidentId}/acknowledge`);
    expect(second.status).toBe(200);
    expect(second.body.incident.acknowledgedAt).toBe(acknowledgedAt);

    const resolved = await owner.session.post(`/api/v1/incidents/${incidentId}/resolve`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.incident.status).toBe('resolved');

    const ackResolved = await owner.session.post(`/api/v1/incidents/${incidentId}/acknowledge`);
    expect(ackResolved.status).toBe(409);
    expect(ackResolved.body.error.code).toBe('INCIDENT_RESOLVED');
  });

  it('resolves an active incident manually, records the resolver and detaches it from the service', async () => {
    const owner = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Resolve API');
    const startedAt = new Date(Date.now() - 125_000);
    const incidentId = await seedIncident({
      serviceId,
      ownerId: owner.userId,
      status: 'acknowledged',
      startedAt,
    });
    await ServiceModel.updateOne(
      { _id: serviceId },
      { $set: { status: 'down', activeIncident: new Types.ObjectId(incidentId) } },
    );

    const response = await owner.session.post(`/api/v1/incidents/${incidentId}/resolve`);
    expect(response.status).toBe(200);
    expect(response.body.incident).toMatchObject({
      id: incidentId,
      status: 'resolved',
      active: false,
      durationSec: expect.any(Number),
    });
    expect(response.body.incident.resolvedAt).not.toBeNull();
    expect(response.body.incident.durationSec).toBeGreaterThanOrEqual(124);
    expect(response.body.incident.acknowledgedAt).not.toBeNull();

    const stored = await IncidentModel.findById(incidentId).lean();
    expect(stored?.resolvedBy?.toString()).toBe(owner.userId);
    expect(stored?.active).toBe(false);

    const service = await ServiceModel.findById(serviceId).lean();
    expect(service?.activeIncident).toBeNull();
    // Manual resolution does not rewrite the last observed service status.
    expect(service?.status).toBe('down');

    const again = await owner.session.post(`/api/v1/incidents/${incidentId}/resolve`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INCIDENT_RESOLVED');

    // Once manually resolved, the next failed check opens a fresh incident.
    nock(HOST).get('/resolve-api').reply(503);
    const check = await owner.session.post(`/api/v1/services/${serviceId}/check`);
    expect(check.status).toBe(200);
    expect(check.body.incidentOpened).not.toBeNull();
    expect(check.body.incidentOpened.id).not.toBe(incidentId);
    expect(check.body.service.activeIncidentId).toBe(check.body.incidentOpened.id);
    expect(await IncidentModel.countDocuments({ service: serviceId })).toBe(2);
    expect(await IncidentModel.countDocuments({ service: serviceId, active: true })).toBe(1);
  });

  it('allows acknowledging an incident opened by a real failed check and resolves on recovery', async () => {
    const owner = await createAuthenticatedSession(app);
    const created = await owner.session.post('/api/v1/services', {
      name: 'Flow API',
      url: `${HOST}/flow`,
      intervalSec: 60,
    });
    const serviceId = created.body.service.id as string;

    nock(HOST).get('/flow').reply(500);
    const failed = await owner.session.post(`/api/v1/services/${serviceId}/check`);
    expect(failed.status).toBe(200);
    const incidentId = failed.body.incidentOpened.id as string;

    const ack = await owner.session.post(`/api/v1/incidents/${incidentId}/acknowledge`);
    expect(ack.status).toBe(200);
    expect(ack.body.incident.status).toBe('acknowledged');

    // Repeated failure keeps the acknowledgement state and increments the counter.
    nock(HOST).get('/flow').reply(502);
    await owner.session.post(`/api/v1/services/${serviceId}/check`);
    const active = await owner.session.get(`/api/v1/incidents/${incidentId}`);
    expect(active.body.incident).toMatchObject({
      status: 'acknowledged',
      failureCount: 2,
      lastError: 'HTTP 502 Bad Gateway',
    });

    // Recovery auto-resolves the acknowledged incident.
    nock(HOST).get('/flow').reply(200);
    const recovered = await owner.session.post(`/api/v1/services/${serviceId}/check`);
    expect(recovered.body.incidentResolved).toMatchObject({ id: incidentId, status: 'resolved' });

    const service = (await owner.session.get(`/api/v1/services/${serviceId}`)).body
      .service as ServicePayload;
    expect(service.activeIncidentId).toBeNull();
    expect(service.status).toBe('operational');
  });
});
