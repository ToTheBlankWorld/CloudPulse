import nock from 'nock';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { CheckResultModel } from '../../src/modules/monitoring/check.model.js';
import { IncidentModel } from '../../src/modules/incidents/incident.model.js';
import { ServiceModel } from '../../src/modules/services/service.model.js';
import { createMonitorScheduler } from '../../src/modules/monitoring/scheduler.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const app = createApp();
const HOST = 'http://monitor-test.example.test';

interface ServicePayload {
  id: string;
  name: string;
  status: string;
  monitoringEnabled: boolean;
  intervalSec: number;
  activeIncidentId: string | null;
  lastCheckAt: string | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
  lastError: string | null;
  lastErrorType: string | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastStatusChangeAt: string | null;
  nextCheckAt: string | null;
}

interface CheckPayload {
  id: string;
  serviceId: string;
  serviceName: string | null;
  status: string;
  statusCode: number | null;
  responseTimeMs: number;
  error: string | null;
  errorType: string | null;
  trigger: string;
  timestamp: string;
}

interface IncidentPayload {
  id: string;
  serviceId: string;
  status: string;
  active: boolean;
  failureCount: number;
  failureReason: string;
  errorType: string | null;
  durationSec: number | null;
  startedAt: string;
  resolvedAt: string | null;
  lastError: string | null;
}

interface CheckRunResponse {
  service: ServicePayload;
  check: CheckPayload;
  incidentOpened: IncidentPayload | null;
  incidentResolved: IncidentPayload | null;
}

async function createService(
  session: TestSession,
  overrides: Record<string, unknown> = {},
): Promise<ServicePayload> {
  const response = await session.post('/api/v1/services', {
    name: 'Monitored API',
    url: `${HOST}/health`,
    intervalSec: 30,
    timeoutMs: 2000,
    slowThresholdMs: 1500,
    ...overrides,
  });
  expect(response.status).toBe(201);
  return response.body.service as ServicePayload;
}

async function manualCheck(session: TestSession, serviceId: string): Promise<CheckRunResponse> {
  const response = await session.post(`/api/v1/services/${serviceId}/check`);
  expect(response.status).toBe(200);
  return response.body as CheckRunResponse;
}

afterEach(() => {
  nock.cleanAll();
});

describe('manual checks', () => {
  it('runs a real HTTP probe, persists the check and updates the service snapshot', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    nock(HOST).get('/health').reply(200, 'ok');

    const result = await manualCheck(session, service.id);
    expect(result.service).toMatchObject({
      status: 'operational',
      lastStatusCode: 200,
      lastError: null,
      lastErrorType: null,
      consecutiveSuccesses: 1,
      consecutiveFailures: 0,
    });
    expect(result.service.lastCheckAt).not.toBeNull();
    expect(result.service.lastResponseTimeMs).toBeGreaterThanOrEqual(0);
    expect(new Date(result.service.nextCheckAt!).getTime()).toBeGreaterThan(Date.now());
    expect(result.check).toMatchObject({
      serviceId: service.id,
      serviceName: 'Monitored API',
      status: 'up',
      statusCode: 200,
      error: null,
      errorType: null,
      trigger: 'manual',
    });
    expect(result.incidentOpened).toBeNull();
    expect(result.incidentResolved).toBeNull();

    const stored = await CheckResultModel.find({ service: service.id }).lean();
    expect(stored).toHaveLength(1);
    expect(nock.isDone()).toBe(true);
  });

  it('marks slow but reachable responses as degraded', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { slowThresholdMs: 300, timeoutMs: 4000 });

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    nock(HOST).get('/health').reply(async () => {
      await sleep(450);
      return [200, 'ok'];
    });

    const result = await manualCheck(session, service.id);
    expect(result.service.status).toBe('degraded');
    expect(result.service.lastStatusCode).toBe(200);
    expect(result.service.lastResponseTimeMs).toBeGreaterThanOrEqual(400);
    expect(result.check.status).toBe('degraded');
    expect(result.check.error).toBeNull();
    expect(result.incidentOpened).toBeNull();
  });

  it('records a down result when the request times out', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { timeoutMs: 1000, slowThresholdMs: 1000 });

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    nock(HOST).get('/health').reply(async () => {
      await sleep(2500);
      return [200, 'ok'];
    });

    const result = await manualCheck(session, service.id);
    expect(result.service.status).toBe('down');
    expect(result.service.lastErrorType).toBe('timeout');
    expect(result.service.lastError).toBe('Request timed out after 1000 ms');
    expect(result.check).toMatchObject({
      status: 'down',
      statusCode: null,
      errorType: 'timeout',
      error: 'Request timed out after 1000 ms',
    });
    expect(result.incidentOpened).not.toBeNull();
  });

  it('opens one incident across repeated failures and resolves it on recovery', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    // First failure opens an incident.
    nock(HOST).get('/health').reply(503, 'unavailable');
    const first = await manualCheck(session, service.id);
    expect(first.service.status).toBe('down');
    expect(first.service.lastStatusCode).toBe(503);
    expect(first.service.lastError).toBe('HTTP 503 Service Unavailable');
    expect(first.check.errorType).toBe('http_status');
    expect(first.incidentOpened).toMatchObject({
      serviceId: service.id,
      status: 'open',
      active: true,
      failureCount: 1,
      failureReason: 'HTTP 503 Service Unavailable',
    });
    expect(first.service.activeIncidentId).toBe(first.incidentOpened!.id);
    expect(first.service.consecutiveFailures).toBe(1);
    expect(first.service.consecutiveSuccesses).toBe(0);
    const firstIncidentId = first.incidentOpened!.id;

    // Second failure is deduplicated into the same incident.
    nock(HOST).get('/health').reply(500);
    const second = await manualCheck(session, service.id);
    expect(second.incidentOpened).toBeNull();
    expect(second.incidentResolved).toBeNull();
    expect(second.service.activeIncidentId).toBe(firstIncidentId);
    expect(second.service.consecutiveFailures).toBe(2);
    expect(second.check.error).toBe('HTTP 500 Internal Server Error');

    expect(await IncidentModel.countDocuments({ service: service.id })).toBe(1);
    const activeIncident = await IncidentModel.findById(firstIncidentId).lean();
    expect(activeIncident).toMatchObject({
      status: 'open',
      active: true,
      failureCount: 2,
      lastError: 'HTTP 500 Internal Server Error',
    });

    // Recovery resolves the incident automatically.
    nock(HOST).get('/health').reply(200);
    const third = await manualCheck(session, service.id);
    expect(third.service.status).toBe('operational');
    expect(third.service.activeIncidentId).toBeNull();
    expect(third.service.consecutiveSuccesses).toBe(1);
    expect(third.service.consecutiveFailures).toBe(0);
    expect(third.incidentOpened).toBeNull();
    expect(third.incidentResolved).toMatchObject({
      id: firstIncidentId,
      status: 'resolved',
      active: false,
    });
    expect(third.incidentResolved!.resolvedAt).not.toBeNull();
    expect(third.incidentResolved!.durationSec).toBeGreaterThanOrEqual(0);

    // Another healthy check resolves nothing further.
    nock(HOST).get('/health').reply(200);
    const fourth = await manualCheck(session, service.id);
    expect(fourth.incidentResolved).toBeNull();
    expect(await IncidentModel.countDocuments({ service: service.id, active: true })).toBe(0);
    expect(await IncidentModel.countDocuments({ service: service.id })).toBe(1);
  });

  it('deduplicates concurrent manual checks for the same service', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    nock(HOST).get('/health').reply(async () => {
      await sleep(250);
      return [200, 'ok'];
    });

    const [first, second] = await Promise.all([
      session.post(`/api/v1/services/${service.id}/check`),
      session.post(`/api/v1/services/${service.id}/check`),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.check.id).toBe(second.body.check.id);
    expect(await CheckResultModel.countDocuments({ service: service.id })).toBe(1);
  });

  it('rejects checks on paused services with 409 and does not probe the target', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { monitoringEnabled: false });
    expect(service.status).toBe('paused');

    const response = await session.post(`/api/v1/services/${service.id}/check`);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('SERVICE_PAUSED');
    expect(await CheckResultModel.countDocuments({ service: service.id })).toBe(0);
  });

  it('validates identifiers, ownership and authentication for manual checks', async () => {
    const owner = await createAuthenticatedSession(app);
    const intruder = await createAuthenticatedSession(app);
    const service = await createService(owner.session);

    expect((await owner.session.post('/api/v1/services/not-an-id/check')).status).toBe(400);
    expect((await owner.session.post('/api/v1/services/507f1f77bcf86cd799439011/check')).status).toBe(404);
    expect((await intruder.session.post(`/api/v1/services/${service.id}/check`)).status).toBe(404);

    const anonymous = await new TestSession(app).init();
    expect((await anonymous.post(`/api/v1/services/${service.id}/check`)).status).toBe(401);
    expect(await CheckResultModel.countDocuments({ service: service.id })).toBe(0);
  });
});

describe('check history', () => {
  it('lists checks per service with filters and pagination, newest first', async () => {
    const { session } = await createAuthenticatedSession(app);
    const alpha = await createService(session, { name: 'Alpha API', url: `${HOST}/alpha` });
    const beta = await createService(session, { name: 'Beta API', url: `${HOST}/beta` });

    nock(HOST).get('/alpha').reply(200);
    await manualCheck(session, alpha.id);
    nock(HOST).get('/alpha').reply(502);
    await manualCheck(session, alpha.id);
    nock(HOST).get('/beta').reply(200);
    await manualCheck(session, beta.id);

    const all = await session.get(`/api/v1/services/${alpha.id}/checks`);
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items.map((item: CheckPayload) => item.status)).toEqual(['down', 'up']);
    expect(all.body.items.every((item: CheckPayload) => item.serviceName === 'Alpha API')).toBe(true);
    expect(all.body.pagination).toMatchObject({ page: 1, limit: 20, total: 2, totalPages: 1 });

    const downOnly = await session.get(`/api/v1/services/${alpha.id}/checks?status=down`);
    expect(downOnly.body.items).toHaveLength(1);
    expect(downOnly.body.items[0].statusCode).toBe(502);

    const page2 = await session.get(`/api/v1/services/${alpha.id}/checks?limit=1&page=2`);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.items[0].status).toBe('up');
    expect(page2.body.pagination).toMatchObject({
      page: 2,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: false,
      hasPreviousPage: true,
    });

    const invalidStatus = await session.get(`/api/v1/services/${alpha.id}/checks?status=exploded`);
    expect(invalidStatus.status).toBe(422);
  });

  it('lists checks across all services with optional service filter and owner isolation', async () => {
    const owner = await createAuthenticatedSession(app);
    const other = await createAuthenticatedSession(app);
    const alpha = await createService(owner.session, { name: 'Alpha API', url: `${HOST}/alpha` });
    const beta = await createService(owner.session, { name: 'Beta API', url: `${HOST}/beta` });

    nock(HOST).get('/alpha').reply(200);
    await manualCheck(owner.session, alpha.id);
    nock(HOST).get('/beta').reply(503);
    await manualCheck(owner.session, beta.id);

    const all = await owner.session.get('/api/v1/monitoring/checks');
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items[0]).toMatchObject({ serviceName: 'Beta API', status: 'down' });
    expect(all.body.items[1]).toMatchObject({ serviceName: 'Alpha API', status: 'up' });

    const filtered = await owner.session.get(`/api/v1/monitoring/checks?serviceId=${alpha.id}`);
    expect(filtered.body.items).toHaveLength(1);
    expect(filtered.body.items[0].serviceId).toBe(alpha.id);

    const recent = await owner.session.get('/api/v1/monitoring/checks?range=24h');
    expect(recent.body.items).toHaveLength(2);

    const invalidService = await owner.session.get('/api/v1/monitoring/checks?serviceId=nope');
    expect(invalidService.status).toBe(422);

    // Another user cannot read the owner's checks.
    const otherAll = await other.session.get('/api/v1/monitoring/checks');
    expect(otherAll.body.items).toHaveLength(0);
    const otherService = await other.session.get(`/api/v1/services/${alpha.id}/checks`);
    expect(otherService.status).toBe(404);
    const otherFiltered = await other.session.get(`/api/v1/monitoring/checks?serviceId=${alpha.id}`);
    expect(otherFiltered.body.items).toHaveLength(0);
  });
});

describe('service deletion cascade', () => {
  it('removes recorded checks and incidents when a service is deleted', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    nock(HOST).get('/health').reply(503);
    await manualCheck(session, service.id);
    expect(await CheckResultModel.countDocuments({ service: service.id })).toBe(1);
    expect(await IncidentModel.countDocuments({ service: service.id })).toBe(1);

    const removed = await session.delete(`/api/v1/services/${service.id}`);
    expect(removed.status).toBe(204);
    expect(await CheckResultModel.countDocuments({ service: service.id })).toBe(0);
    expect(await IncidentModel.countDocuments({ service: service.id })).toBe(0);
  });
});

describe('monitoring scheduler', () => {
  it('claims due services, runs scheduled checks and advances nextCheckAt', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { name: 'Scheduled API', url: `${HOST}/scheduled` });

    nock(HOST).get('/scheduled').reply(200);

    const scheduler = createMonitorScheduler({ concurrency: 2 });
    await scheduler.runTick();

    const updated = (await session.get(`/api/v1/services/${service.id}`)).body
      .service as ServicePayload;
    expect(updated.status).toBe('operational');
    expect(updated.lastStatusCode).toBe(200);
    expect(updated.lastCheckAt).not.toBeNull();
    expect(new Date(updated.nextCheckAt!).getTime()).toBeGreaterThan(Date.now() + 20_000);

    const checks = await CheckResultModel.find({ service: service.id }).lean();
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ status: 'up', trigger: 'scheduled', statusCode: 200 });
    expect(nock.isDone()).toBe(true);
  });

  it('skips paused services and services whose next check is in the future', async () => {
    const { session } = await createAuthenticatedSession(app);
    const paused = await createService(session, {
      name: 'Paused API',
      url: `${HOST}/paused`,
      monitoringEnabled: false,
    });
    const future = await createService(session, { name: 'Future API', url: `${HOST}/future` });
    await ServiceModel.updateOne(
      { _id: future.id },
      { $set: { nextCheckAt: new Date(Date.now() + 60_000) } },
    );

    const scheduler = createMonitorScheduler({ concurrency: 5 });
    await scheduler.runTick();

    expect(await CheckResultModel.countDocuments({ service: paused.id })).toBe(0);
    expect(await CheckResultModel.countDocuments({ service: future.id })).toBe(0);
    const pausedAfter = await ServiceModel.findById(paused.id).lean();
    expect(pausedAfter).toMatchObject({ status: 'paused', nextCheckAt: null });
  });

  it('does not run the same due service twice when ticks overlap', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { name: 'One Shot API', url: `${HOST}/once` });

    // Only one interceptor exists: a duplicate probe would hit the network and fail.
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    nock(HOST).get('/once').reply(async () => {
      await sleep(150);
      return [200, 'ok'];
    });

    const scheduler = createMonitorScheduler({ concurrency: 2 });
    await Promise.all([scheduler.runTick(), scheduler.runTick()]);

    const checks = await CheckResultModel.find({ service: service.id }).lean();
    expect(checks).toHaveLength(1);
    expect(checks[0]?.status).toBe('up');
    const updated = await ServiceModel.findById(service.id).lean();
    expect(updated?.status).toBe('operational');
    expect(nock.isDone()).toBe(true);
  });

  it('opens incidents for scheduled failures and resolves them on later success', async () => {
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session, { name: 'Flaky API', url: `${HOST}/flaky` });

    nock(HOST).get('/flaky').reply(503);
    const scheduler = createMonitorScheduler({ concurrency: 2 });
    await scheduler.runTick();

    const down = await ServiceModel.findById(service.id).lean();
    expect(down).toMatchObject({ status: 'down', consecutiveFailures: 1 });
    expect(down?.activeIncident).not.toBeNull();
    expect(await IncidentModel.countDocuments({ service: service.id, active: true })).toBe(1);

    // Make it due again, then let it succeed.
    await ServiceModel.updateOne(
      { _id: service.id },
      { $set: { nextCheckAt: new Date(Date.now() - 1000) } },
    );
    nock(HOST).get('/flaky').reply(200);
    await scheduler.runTick();

    const up = await ServiceModel.findById(service.id).lean();
    expect(up).toMatchObject({ status: 'operational', consecutiveSuccesses: 1, activeIncident: null });
    expect(await IncidentModel.countDocuments({ service: service.id, active: true })).toBe(0);
    const resolved = await IncidentModel.findOne({ service: service.id }).lean();
    expect(resolved).toMatchObject({ status: 'resolved', active: false });
  });
});
