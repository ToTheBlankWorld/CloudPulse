import http from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose, { Types } from 'mongoose';
import nock from 'nock';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectDatabase } from '../../src/database/connection.js';
import { AlertModel, PENDING_DELIVERY_DETAIL } from '../../src/modules/alerts/alert.model.js';
import {
  ALERT_SEND_WORST_CASE_MS,
  runAlertOutboxTick,
} from '../../src/modules/alerts/alerts.service.js';
import {
  resetEmailSender,
  setEmailSender,
  type EmailDeliveryResult,
  type EmailMessage,
  type EmailSender,
} from '../../src/modules/alerts/email.sender.js';
import { IncidentModel } from '../../src/modules/incidents/incident.model.js';
import { CheckResultModel } from '../../src/modules/monitoring/check.model.js';
import {
  releaseMonitoringLease,
  runMonitoringTick,
} from '../../src/modules/monitoring/scheduler.js';
import { ServiceModel } from '../../src/modules/services/service.model.js';
import {
  createServerlessApp,
  createServerlessNodeHandler,
  restoreRewrittenApiUrl,
} from '../../src/serverless/api.js';
import { ScheduleRunModel } from '../../src/serverless/schedule-run.model.js';
import {
  createMonitoringScheduleHandler,
  createOutboxScheduleHandler,
  runIdempotentSchedule,
  runScheduledMonitoring,
  runScheduledOutbox,
} from '../../src/serverless/schedules.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const HOST = 'http://serverless-test.example.test';

interface FakeSender extends EmailSender {
  sent: EmailMessage[];
}

let messageCounter = 0;

function acceptedResult(): EmailDeliveryResult {
  messageCounter += 1;
  return {
    status: 'accepted',
    provider: 'agentmail',
    detail: 'Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.',
    errorCode: null,
    messageId: `msg_serverless_${messageCounter}`,
    threadId: `thr_serverless_${messageCounter}`,
    attempts: 1,
  };
}

function createFakeSender(
  outcome: (message: EmailMessage) => Promise<EmailDeliveryResult> | EmailDeliveryResult = () =>
    acceptedResult(),
): FakeSender {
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

async function createDueService(overrides: Record<string, unknown> = {}) {
  const url = (overrides.url as string | undefined) ?? `${HOST}/health`;
  return ServiceModel.create({
    owner: new Types.ObjectId(),
    name: 'Serverless API',
    url,
    hostname: new URL(url).hostname,
    intervalSec: 30,
    timeoutMs: 2000,
    slowThresholdMs: 1500,
    monitoringEnabled: true,
    nextCheckAt: new Date(Date.now() - 5_000),
    ...overrides,
  });
}

async function createQueuedAlert(overrides: Record<string, unknown> = {}) {
  return AlertModel.create({
    owner: new Types.ObjectId(),
    service: null,
    incident: null,
    type: 'test',
    channel: 'email',
    recipient: 'operator@example.test',
    subject: '[CloudPulse] Queued alert',
    textBody: 'queued plain body',
    htmlBody: '<p>queued html body</p>',
    status: 'queued',
    provider: 'agentmail',
    detail: PENDING_DELIVERY_DETAIL,
    errorCode: null,
    attemptCount: 0,
    providerMessageId: null,
    providerThreadId: null,
    acceptedAt: null,
    deliveredAt: null,
    lockedUntil: null,
    lockId: null,
    dedupeKey: null,
    ...overrides,
  });
}

function scheduleMetadata(executionId = 'exec-1') {
  return {
    scheduleId: 'sched-monitor',
    executionId,
    name: 'cloudpulse-monitor',
    namespace: 'blankusers-projects',
    scheduledAt: new Date(),
    source: 'static',
    expression: '*/15 * * * *',
  };
}

function scheduleRequest(
  executionId = 'exec-1',
  overrides: Record<string, string> = {},
): Request {
  const headers = new Headers({
    'ce-specversion': '1.0',
    'ce-type': 'com.vercel.schedule.v1beta',
    'ce-source': 'vercel-schedules',
    'ce-id': executionId,
    'ce-vssscheduledat': new Date().toISOString(),
    'ce-vssscheduleid': 'sched-monitor',
    'ce-vssschedulename': 'cloudpulse-monitor',
    'ce-vssnamespace': 'blankusers-projects',
    'ce-vssschedulesource': 'static',
    'ce-vssexpression': '*/15 * * * *',
    ...overrides,
  });
  return new Request('https://cloudpulse.example.test/api/monitor', { method: 'POST', headers });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
    await sleep(10);
  }
}

afterEach(() => {
  resetEmailSender();
  nock.cleanAll();
  vi.restoreAllMocks();
});

describe('Vercel API entry point routing', () => {
  it('restores the path forwarded by the vercel rewrite and strips __path', () => {
    expect(restoreRewrittenApiUrl('/api/index?__path=v1/services&status=down')).toBe(
      '/api/v1/services?status=down',
    );
    expect(restoreRewrittenApiUrl('/api/index?__path=health')).toBe('/api/health');
    expect(restoreRewrittenApiUrl('/api/index?foo=bar&__path=v1/auth/me&x=1')).toBe(
      '/api/v1/auth/me?foo=bar&x=1',
    );
    expect(restoreRewrittenApiUrl('/api/health')).toBe('/api/health');
    // Dot segments are encoded so the forwarded value cannot escape the /api prefix.
    expect(restoreRewrittenApiUrl('/api/index?__path=..%2Fhealth')).toBe('/api/%2E%2E/health');
  });

  it('serves nested API routes through the Node handler wrapper and preserves query strings', async () => {
    const server = http.createServer(createServerlessNodeHandler());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const health = await fetch(`${base}/api/index?__path=v1%2Fhealth&probe=1`);
      expect(health.status).toBe(200);
      const body = (await health.json()) as {
        status: string;
        schedules: { monitoring: { cron: string; jitterMinutes: number } };
      };
      expect(body.status).toBe('ok');
      expect(body.schedules.monitoring).toMatchObject({
        cron: '*/15 * * * *',
        jitterMinutes: 15,
      });

      const csrf = await fetch(`${base}/api/index?__path=v1%2Fauth%2Fcsrf`);
      expect(csrf.status).toBe(200);
      expect(csrf.headers.get('set-cookie')).toContain('cp_csrf=');

      const traversal = await fetch(`${base}/api/index?__path=..%2Fhealth`);
      expect(traversal.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps auth, cookies, CSRF, nested API routes and schedule metadata in the serverless app', async () => {
    const serverlessApp = createServerlessApp();
    const { session } = await createAuthenticatedSession(serverlessApp);

    const health = await session.get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.body.schedules).toMatchObject({
      monitoring: { cron: '*/15 * * * *', jitterMinutes: 15, mode: 'scheduled-tick' },
      alertOutbox: { cron: '*/30 * * * *', jitterMinutes: 15, mode: 'scheduled-tick' },
    });
    expect(health.body.schedules.monitoring.summary).toContain('15–30 minutes');

    const status = await session.get('/api/v1/alerts/status');
    expect(status.status).toBe(200);
    expect(status.body.outboxSchedule).toMatchObject({
      cron: '*/30 * * * *',
      jitterMinutes: 15,
    });

    const created = await session.post('/api/v1/services', {
      name: 'Serverless Service',
      url: `${HOST}/ok`,
      intervalSec: 30,
      timeoutMs: 2000,
      slowThresholdMs: 1500,
    });
    expect(created.status).toBe(201);
    const listed = await session.get('/api/v1/services');
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);

    // CSRF protection still applies to the serverless Express app.
    const noCsrf = await request(serverlessApp)
      .post('/api/v1/services')
      .send({ name: 'Blocked', url: `${HOST}/blocked` });
    expect(noCsrf.status).toBe(403);

    // A fresh session can still log in with the httpOnly cookies issued by the app.
    const login = await new TestSession(serverlessApp).init();
    const registered = await session.get('/api/v1/auth/me');
    expect(registered.status).toBe(200);
    const wrongCsrf = await login.agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', 'wrong-token')
      .send({ email: registered.body.user.email, password: 'CloudPulse123' });
    expect(wrongCsrf.status).toBe(403);
  });

  it('returns 503 for non-health routes when the database is unavailable and keeps health honest', async () => {
    const readySpy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0);
    try {
      const failingApp = createServerlessApp({
        connect: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      });

      const health = await request(failingApp).get('/api/v1/health');
      expect(health.status).toBe(503);
      expect(health.body).toMatchObject({
        status: 'degraded',
        database: 'disconnected',
        schedules: { monitoring: { cron: '*/15 * * * *' } },
      });

      const services = await request(failingApp).get('/api/v1/services');
      expect(services.status).toBe(503);
      expect(services.body).toMatchObject({
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Database is temporarily unavailable',
        },
      });

      const csrf = await request(failingApp).get('/api/v1/auth/csrf');
      expect(csrf.status).toBe(503);
    } finally {
      readySpy.mockRestore();
    }
  });

  it('shares one MongoDB connection attempt across concurrent callers and retries after failure', async () => {
    const readySpy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0);
    let rejectAttempt!: (error: Error) => void;
    const failedAttempt = new Promise<typeof mongoose>((_resolve, reject) => {
      rejectAttempt = reject;
    });
    const connectSpy = vi
      .spyOn(mongoose, 'connect')
      .mockImplementationOnce(() => failedAttempt as ReturnType<typeof mongoose.connect>);

    try {
      const first = connectDatabase('mongodb://127.0.0.1:1/cloudpulse');
      const second = connectDatabase('mongodb://127.0.0.1:1/cloudpulse');
      expect(connectSpy).toHaveBeenCalledTimes(1);
      rejectAttempt(new Error('connection failed'));
      await expect(first).rejects.toThrow('connection failed');
      await expect(second).rejects.toThrow('connection failed');

      connectSpy.mockResolvedValueOnce(mongoose as never);
      await connectDatabase('mongodb://127.0.0.1:1/cloudpulse');
      expect(connectSpy).toHaveBeenCalledTimes(2);
    } finally {
      readySpy.mockRestore();
      connectSpy.mockRestore();
    }
  });
});

describe('scheduled Vercel function handlers', () => {
  it('rejects requests that are not schedule CloudEvents', async () => {
    const handler = createMonitoringScheduleHandler();
    const response = await handler(
      new Request('https://cloudpulse.example.test/api/monitor', { method: 'POST' }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('ce-specversion');
  });

  it('runs one bounded monitoring tick per executionId and skips duplicate dispatches', async () => {
    const service = await createDueService({ url: `${HOST}/scheduled-handler` });
    nock(HOST).get('/scheduled-handler').reply(200);
    const handler = createMonitoringScheduleHandler();

    const first = await handler(scheduleRequest('exec-monitor-1'));
    expect(first.status).toBe(200);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);

    const duplicate = await handler(scheduleRequest('exec-monitor-1'));
    expect(duplicate.status).toBe(200);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);

    const run = await ScheduleRunModel.findOne({
      schedule: 'monitoring',
      executionId: 'exec-monitor-1',
    }).lean();
    expect(run).toMatchObject({
      status: 'completed',
      summary: { claimed: 1, completed: 1 },
    });
  });

  it('handles concurrent duplicate schedule invocations without double probing', async () => {
    const service = await createDueService({ url: `${HOST}/concurrent-handler` });
    nock(HOST)
      .get('/concurrent-handler')
      .reply(async () => {
        await sleep(120);
        return [200, 'ok'];
      });
    const handler = createMonitoringScheduleHandler();

    const [first, second] = await Promise.all([
      handler(scheduleRequest('exec-concurrent-1')),
      handler(scheduleRequest('exec-concurrent-1')),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);
    expect(
      await ScheduleRunModel.countDocuments({ schedule: 'monitoring', executionId: 'exec-concurrent-1' }),
    ).toBe(1);
  });

  it('records failed schedule runs and does not re-run a failed executionId', async () => {
    const metadata = scheduleMetadata('exec-failure-1');
    let runs = 0;
    await expect(
      runIdempotentSchedule('monitoring', metadata, async () => {
        runs += 1;
        throw new Error('probe batch failed');
      }),
    ).rejects.toThrow('probe batch failed');
    expect(runs).toBe(1);

    const failed = await ScheduleRunModel.findOne({
      schedule: 'monitoring',
      executionId: 'exec-failure-1',
    }).lean();
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'Error' });

    const duplicate = await runIdempotentSchedule('monitoring', metadata, async () => {
      runs += 1;
      return { unexpected: true };
    });
    expect(duplicate).toEqual({ duplicate: true, summary: null });
    expect(runs).toBe(1);
  });

  it('drains the persistent outbox from the scheduled outbox function', async () => {
    const alert = await createQueuedAlert();
    const sender = createFakeSender();
    setEmailSender(sender);
    const handler = createOutboxScheduleHandler();

    const response = await handler(scheduleRequest('exec-outbox-1'));
    expect(response.status).toBe(200);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.idempotencyKey).toBe(`cloudpulse-alert-${String(alert._id)}`);

    const refreshed = await AlertModel.findById(alert._id);
    expect(refreshed?.status).toBe('accepted');
    expect(refreshed?.acceptedAt).not.toBeNull();
    expect(refreshed?.deliveredAt).toBeNull();
  });
});

describe('bounded monitoring tick for serverless invocations', () => {
  it('claims a due service once across concurrent invocations', async () => {
    const service = await createDueService({ url: `${HOST}/once-concurrent` });
    nock(HOST)
      .get('/once-concurrent')
      .reply(async () => {
        await sleep(150);
        return [200, 'ok'];
      });

    const summaries = await Promise.all([
      runMonitoringTick({ concurrency: 3, maxServices: 10, maxDurationMs: 60_000 }),
      runMonitoringTick({ concurrency: 3, maxServices: 10, maxDurationMs: 60_000 }),
    ]);

    expect(summaries.reduce((total, item) => total + item.claimed, 0)).toBe(1);
    expect(summaries.reduce((total, item) => total + item.completed, 0)).toBe(1);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);
    const updated = await ServiceModel.findById(service._id).lean();
    expect(updated).toMatchObject({ status: 'operational', checkLeaseId: null });
  });

  it('does not steal an active lease and recovers an expired lease', async () => {
    const service = await createDueService({
      url: `${HOST}/lease`,
      checkLeaseId: 'still-running-worker',
      checkLeaseUntil: new Date(Date.now() + 60_000),
    });
    const active = await runMonitoringTick({
      concurrency: 2,
      maxServices: 5,
      maxDurationMs: 60_000,
    });
    expect(active.claimed).toBe(0);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(0);

    // Simulate an interrupted invocation: expired lease with a future reservation.
    await ServiceModel.updateOne(
      { _id: service._id },
      {
        $set: {
          checkLeaseId: 'interrupted-worker',
          checkLeaseUntil: new Date(Date.now() - 1_000),
          nextCheckAt: new Date(Date.now() + 60_000),
        },
      },
    );
    nock(HOST).get('/lease').reply(200);
    const recovered = await runMonitoringTick({
      concurrency: 2,
      maxServices: 5,
      maxDurationMs: 60_000,
    });
    expect(recovered).toMatchObject({ claimed: 1, completed: 1, leaseRecovered: 1 });
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);
    const refreshed = await ServiceModel.findById(service._id).lean();
    expect(refreshed).toMatchObject({ status: 'operational', checkLeaseId: null, checkLeaseUntil: null });
  });

  it('discards stale probe results after a lease is reclaimed and does not create stale incidents', async () => {
    const service = await createDueService({ url: `${HOST}/stale` });
    nock(HOST)
      .get('/stale')
      .reply(async () => {
        await sleep(650);
        return [500, 'stale failure'];
      });
    nock(HOST).get('/stale').reply(200, 'fresh success');

    const firstTick = runMonitoringTick({
      concurrency: 1,
      maxServices: 1,
      maxDurationMs: 60_000,
      leaseMs: 120,
    });
    await sleep(250);
    const secondTick = await runMonitoringTick({
      concurrency: 1,
      maxServices: 1,
      maxDurationMs: 60_000,
      leaseMs: 10_000,
    });
    const firstSummary = await firstTick;

    expect(secondTick).toMatchObject({ claimed: 1, completed: 1, leaseRecovered: 1 });
    expect(firstSummary.skipped).toBe(1);
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);
    const check = await CheckResultModel.findOne({ service: service._id }).lean();
    expect(check?.status).toBe('up');
    const refreshed = await ServiceModel.findById(service._id).lean();
    expect(refreshed).toMatchObject({ status: 'operational', consecutiveFailures: 0 });
    expect(refreshed?.activeIncident).toBeNull();
    expect(await IncidentModel.countDocuments({ service: service._id })).toBe(0);
  });

  it('defers work that cannot finish inside the execution budget and respects maxServices', async () => {
    const slow = await createDueService({ url: `${HOST}/slow`, timeoutMs: 30_000 });
    const deferred = await runMonitoringTick({
      concurrency: 1,
      maxServices: 5,
      maxDurationMs: 4_000,
      completionReserveMs: 3_000,
    });
    expect(deferred).toMatchObject({ claimed: 0, deferred: 1, budgetExhausted: true });
    expect(await CheckResultModel.countDocuments({ service: slow._id })).toBe(0);
    const released = await ServiceModel.findById(slow._id).lean();
    expect(released?.checkLeaseId).toBeNull();
    expect(released?.nextCheckAt?.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);

    // Release helper never clears another worker's lease.
    await ServiceModel.updateOne(
      { _id: slow._id },
      { $set: { checkLeaseId: 'other-worker', checkLeaseUntil: new Date(Date.now() + 30_000) } },
    );
    expect(await releaseMonitoringLease(String(slow._id), 'wrong-lease')).toBe(false);
    const stillOwned = await ServiceModel.findById(slow._id).lean();
    expect(stillOwned?.checkLeaseId).toBe('other-worker');
    await ServiceModel.updateOne(
      { _id: slow._id },
      { $set: { checkLeaseId: null, checkLeaseUntil: null } },
    );

    const services = await Promise.all([
      createDueService({ url: `${HOST}/cap-1` }),
      createDueService({ url: `${HOST}/cap-2` }),
      createDueService({ url: `${HOST}/cap-3` }),
    ]);
    // Remove the slow service from this cap check by pausing it.
    await ServiceModel.updateOne({ _id: slow._id }, { $set: { monitoringEnabled: false } });
    nock(HOST).get('/cap-1').reply(200);
    nock(HOST).get('/cap-2').reply(200);
    const capped = await runMonitoringTick({
      concurrency: 2,
      maxServices: 2,
      maxDurationMs: 60_000,
      leaseMs: 5_000,
      completionReserveMs: 0,
    });
    expect(capped).toMatchObject({ claimed: 2, completed: 2 });
    const remaining = await CheckResultModel.countDocuments({
      service: { $in: services.map((item) => item._id) },
    });
    expect(remaining).toBe(2);
  });
});

describe('bounded alert outbox tick for serverless invocations', () => {
  it('processes concurrent invocations with atomic claims and deterministic idempotency keys', async () => {
    const alerts = await Promise.all([
      createQueuedAlert({ subject: 'One' }),
      createQueuedAlert({ subject: 'Two' }),
      createQueuedAlert({ subject: 'Three' }),
    ]);
    const sender = createFakeSender(async () => {
      await sleep(80);
      return acceptedResult();
    });
    setEmailSender(sender);

    const summaries = await Promise.all([
      runAlertOutboxTick({
        concurrency: 2,
        maxAlerts: 10,
        maxDurationMs: 60_000,
        minStartBudgetMs: 0,
      }),
      runAlertOutboxTick({
        concurrency: 2,
        maxAlerts: 10,
        maxDurationMs: 60_000,
        minStartBudgetMs: 0,
      }),
    ]);

    expect(summaries.reduce((total, item) => total + item.claimed, 0)).toBe(3);
    expect(summaries.reduce((total, item) => total + item.accepted, 0)).toBe(3);
    expect(sender.sent).toHaveLength(3);
    expect(new Set(sender.sent.map((message) => message.idempotencyKey)).size).toBe(3);
    for (const alert of alerts) {
      const refreshed = await AlertModel.findById(alert._id).lean();
      expect(refreshed?.status).toBe('accepted');
      expect(refreshed?.acceptedAt).not.toBeNull();
      expect(refreshed?.deliveredAt).toBeNull();
    }
  });

  it('reclaims an interrupted lease and fences a stale sender result', async () => {
    const alert = await createQueuedAlert({ subject: 'Slow send' });
    let releaseFirst!: (result: EmailDeliveryResult) => void;
    const firstSend = new Promise<EmailDeliveryResult>((resolve) => {
      releaseFirst = resolve;
    });
    const sent: EmailMessage[] = [];
    let call = 0;
    setEmailSender({
      provider: 'agentmail',
      configured: true,
      skipReason: null,
      async send(message) {
        sent.push(message);
        call += 1;
        if (call === 1) return firstSend;
        return acceptedResult();
      },
    });

    const firstTick = runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 1,
      maxDurationMs: 60_000,
      leaseMs: 100,
      minStartBudgetMs: 0,
    });
    await waitFor(() => sent.length === 1);
    await sleep(160);

    const secondTick = await runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 1,
      maxDurationMs: 60_000,
      leaseMs: 60_000,
      minStartBudgetMs: 0,
    });
    expect(secondTick).toMatchObject({ claimed: 1, accepted: 1 });
    const acceptedAlert = await AlertModel.findById(alert._id).lean();
    expect(acceptedAlert?.status).toBe('accepted');
    const acceptedMessageId = acceptedAlert?.providerMessageId;

    releaseFirst({
      status: 'failed',
      provider: 'agentmail',
      detail: 'late failure from stale worker',
      errorCode: 'PROVIDER_UNAVAILABLE',
      attempts: 3,
    });
    const firstSummary = await firstTick;
    expect(firstSummary).toMatchObject({ claimed: 1, leaseLost: 1, failed: 0 });

    const finalAlert = await AlertModel.findById(alert._id).lean();
    expect(finalAlert?.status).toBe('accepted');
    expect(finalAlert?.providerMessageId).toBe(acceptedMessageId);
    expect(finalAlert?.deliveredAt).toBeNull();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.idempotencyKey).toBe(`cloudpulse-alert-${String(alert._id)}`);
    expect(sent[1]?.idempotencyKey).toBe(`cloudpulse-alert-${String(alert._id)}`);
  });

  it('recovers a queued alert whose previous invocation was interrupted', async () => {
    const alert = await createQueuedAlert({
      lockedUntil: new Date(Date.now() + 60_000),
      lockId: 'dead-invocation',
    });
    const sender = createFakeSender();
    setEmailSender(sender);

    const skipped = await runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 5,
      maxDurationMs: 60_000,
      minStartBudgetMs: 0,
    });
    expect(skipped).toMatchObject({ claimed: 0, accepted: 0 });
    expect(sender.sent).toHaveLength(0);

    await AlertModel.updateOne(
      { _id: alert._id },
      { $set: { lockedUntil: new Date(Date.now() - 1_000) } },
    );
    const recovered = await runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 5,
      maxDurationMs: 60_000,
      minStartBudgetMs: 0,
    });
    expect(recovered).toMatchObject({ claimed: 1, accepted: 1 });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.idempotencyKey).toBe(`cloudpulse-alert-${String(alert._id)}`);
    const refreshed = await AlertModel.findById(alert._id).lean();
    expect(refreshed).toMatchObject({ status: 'accepted', lockId: null, lockedUntil: null });
    expect(refreshed?.deliveredAt).toBeNull();
  });

  it('does not start a send that cannot finish inside the execution budget', async () => {
    const alert = await createQueuedAlert();
    const sender = createFakeSender();
    setEmailSender(sender);

    const deferred = await runAlertOutboxTick({
      concurrency: 2,
      maxAlerts: 5,
      maxDurationMs: 1_000,
      minStartBudgetMs: ALERT_SEND_WORST_CASE_MS,
    });
    expect(deferred).toMatchObject({ claimed: 0, budgetExhausted: true });
    expect(sender.sent).toHaveLength(0);
    const untouched = await AlertModel.findById(alert._id).lean();
    expect(untouched).toMatchObject({ status: 'queued', lockedUntil: null, lockId: null });
  });

  it('records failed sends honestly and never retries a failed alert automatically', async () => {
    const alert = await createQueuedAlert({ subject: 'Rejected send' });
    const sender = createFakeSender(() => ({
      status: 'failed',
      provider: 'agentmail',
      detail: 'AgentMail rejected the message.',
      errorCode: 'INVALID_RECIPIENT',
      attempts: 1,
    }));
    setEmailSender(sender);

    const summary = await runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 5,
      maxDurationMs: 60_000,
      minStartBudgetMs: 0,
    });
    expect(summary).toMatchObject({ claimed: 1, failed: 1, accepted: 0 });
    const refreshed = await AlertModel.findById(alert._id).lean();
    expect(refreshed).toMatchObject({
      status: 'failed',
      errorCode: 'INVALID_RECIPIENT',
      acceptedAt: null,
      deliveredAt: null,
    });

    const second = await runAlertOutboxTick({
      concurrency: 1,
      maxAlerts: 5,
      maxDurationMs: 60_000,
      minStartBudgetMs: 0,
    });
    expect(second).toMatchObject({ claimed: 0, failed: 0 });
    expect(sender.sent).toHaveLength(1);
  });
});

describe('scheduled outbox idempotency', () => {
  it('skips duplicate executionIds for the outbox schedule', async () => {
    const alert = await createQueuedAlert();
    const sender = createFakeSender();
    setEmailSender(sender);
    const metadata = { ...scheduleMetadata('exec-outbox-direct'), name: 'cloudpulse-alert-outbox' };

    const first = await runScheduledOutbox(metadata);
    expect(first.duplicate).toBe(false);
    expect(first.summary).toMatchObject({ claimed: 1, accepted: 1 });
    const duplicate = await runScheduledOutbox(metadata);
    expect(duplicate).toEqual({ duplicate: true, summary: null });
    expect(sender.sent).toHaveLength(1);
    expect(await ScheduleRunModel.countDocuments({ executionId: 'exec-outbox-direct' })).toBe(1);
    const refreshed = await AlertModel.findById(alert._id).lean();
    expect(refreshed?.status).toBe('accepted');
    expect(refreshed?.deliveredAt).toBeNull();
  });

  it('skips duplicate monitoring executionIds', async () => {
    const service = await createDueService({ url: `${HOST}/scheduled-direct` });
    nock(HOST).get('/scheduled-direct').reply(200);
    const metadata = scheduleMetadata('exec-monitor-direct');

    const first = await runScheduledMonitoring(metadata);
    expect(first.duplicate).toBe(false);
    expect(first.summary).toMatchObject({ claimed: 1, completed: 1 });
    const duplicate = await runScheduledMonitoring(metadata);
    expect(duplicate).toEqual({ duplicate: true, summary: null });
    expect(await CheckResultModel.countDocuments({ service: service._id })).toBe(1);
  });
});
