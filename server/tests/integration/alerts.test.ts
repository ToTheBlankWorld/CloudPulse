import { Types } from 'mongoose';
import nock from 'nock';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  AlertModel,
  PENDING_DELIVERY_DETAIL,
  type AlertDocument,
} from '../../src/modules/alerts/alert.model.js';
import {
  drainAlertQueue,
  resumeQueuedAlerts,
} from '../../src/modules/alerts/alerts.service.js';
import {
  resetEmailSender,
  setEmailSender,
  type EmailDeliveryResult,
  type EmailMessage,
  type EmailSender,
} from '../../src/modules/alerts/email.sender.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const app = createApp();
const HOST = 'http://alert-test.example.test';

interface AlertPayload {
  id: string;
  serviceId: string | null;
  serviceName?: string | null;
  incidentId: string | null;
  type: 'down' | 'recovery' | 'test';
  channel: 'email';
  recipient: string;
  subject: string;
  status: 'queued' | 'accepted' | 'delivered' | 'failed' | 'skipped';
  provider: string;
  detail: string | null;
  errorCode: string | null;
  attemptCount: number;
  providerMessageId: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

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
    messageId: `msg_test_${messageCounter}`,
    threadId: `thr_test_${messageCounter}`,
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

async function createService(
  session: TestSession,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; name: string }> {
  const response = await session.post('/api/v1/services', {
    name: 'Alert API',
    url: `${HOST}/health`,
    intervalSec: 30,
    timeoutMs: 2000,
    slowThresholdMs: 1500,
    ...overrides,
  });
  expect(response.status).toBe(201);
  return response.body.service as { id: string; name: string };
}

async function runCheck(session: TestSession, serviceId: string) {
  const response = await session.post(`/api/v1/services/${serviceId}/check`);
  expect(response.status).toBe(200);
  return response.body as {
    service: { id: string };
    check: { status: string };
    incidentOpened: { id: string } | null;
    incidentResolved: { id: string } | null;
  };
}

async function runCheckAndDrain(session: TestSession, serviceId: string) {
  const result = await runCheck(session, serviceId);
  await drainAlertQueue();
  return result;
}

function failNextCheck(status = 503): void {
  nock(HOST).get('/health').reply(status, 'unavailable');
}

function succeedNextCheck(): void {
  nock(HOST).get('/health').reply(200, 'ok');
}

async function listAlerts(
  session: TestSession,
  query = '',
): Promise<{ items: AlertPayload[]; pagination: Record<string, unknown> }> {
  const response = await session.get(`/api/v1/alerts${query}`);
  expect(response.status).toBe(200);
  return response.body as { items: AlertPayload[]; pagination: Record<string, unknown> };
}

afterEach(async () => {
  await drainAlertQueue();
  resetEmailSender();
  nock.cleanAll();
});

describe('alert delivery status and honest skipped state', () => {
  it('reports unconfigured AgentMail and records incident, recovery and test alerts as skipped', async () => {
    const { session, user } = await createAuthenticatedSession(app);
    const service = await createService(session);

    const statusResponse = await session.get('/api/v1/alerts/status');
    expect(statusResponse.status).toBe(200);
    expect(statusResponse.body.delivery).toEqual({
      configured: false,
      provider: 'none',
      alertsEnabled: true,
      skipReason: expect.stringContaining('AGENTMAIL_API_KEY is missing'),
    });

    failNextCheck();
    const down = await runCheck(session, service.id);
    expect(down.incidentOpened).not.toBeNull();

    let listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      type: 'down',
      status: 'skipped',
      provider: 'none',
      channel: 'email',
      recipient: user.email,
      serviceId: service.id,
      incidentId: down.incidentOpened!.id,
      acceptedAt: null,
      deliveredAt: null,
      attemptCount: 0,
    });
    expect(listed.items[0]?.serviceName).toBe('Alert API');
    expect(listed.items[0]?.detail).toContain('recorded as skipped');
    expect(listed.items[0]?.subject).toContain('Alert API is down');

    succeedNextCheck();
    const recovery = await runCheck(session, service.id);
    expect(recovery.incidentResolved).not.toBeNull();

    listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      type: 'recovery',
      status: 'skipped',
      incidentId: down.incidentOpened!.id,
      acceptedAt: null,
      deliveredAt: null,
    });
    expect(listed.items[0]?.subject).toContain('Alert API recovered');
    expect(listed.items[1]?.type).toBe('down');

    const testResponse = await session.post('/api/v1/alerts/test');
    expect(testResponse.status).toBe(201);
    expect(testResponse.body.alert).toMatchObject({
      type: 'test',
      status: 'skipped',
      provider: 'none',
      recipient: user.email,
      serviceId: null,
      incidentId: null,
      acceptedAt: null,
      deliveredAt: null,
    });
    expect(testResponse.body.alert.detail).toContain('AGENTMAIL_API_KEY is missing');

    // Test alerts are not deduplicated: a second request records another attempt.
    const secondTest = await session.post('/api/v1/alerts/test');
    expect(secondTest.status).toBe(201);
    expect((await listAlerts(session)).items).toHaveLength(4);
  });
});

describe('alert delivery with AgentMail configured', () => {
  it('sends one down email per incident, checks dedupe and emails recovery with real telemetry', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session, user } = await createAuthenticatedSession(app);
    const service = await createService(session);

    const statusResponse = await session.get('/api/v1/alerts/status');
    expect(statusResponse.body.delivery).toMatchObject({
      configured: true,
      provider: 'agentmail',
      skipReason: null,
    });

    failNextCheck();
    const firstFailure = await runCheck(session, service.id);
    expect(firstFailure.incidentOpened).not.toBeNull();
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      to: user.email,
      subject: '[CloudPulse] Alert API is down',
      idempotencyKey: expect.stringMatching(/^cloudpulse-alert-/),
    });
    expect(sender.sent[0]?.text).toContain('Service: Alert API');
    expect(sender.sent[0]?.text).toContain('Incident: opened');
    expect(sender.sent[0]?.text).toContain('Current status: Down');
    expect(sender.sent[0]?.text).toContain('Severity: High');
    expect(sender.sent[0]?.text).toContain('HTTP status: 503');
    expect(sender.sent[0]?.text).toContain('Response time:');
    expect(sender.sent[0]?.text).toContain('Event time (detected):');
    expect(sender.sent[0]?.text).toContain(`Dashboard: http://localhost:5173/services/${service.id}`);
    expect(sender.sent[0]?.html).toContain('CloudPulse');
    expect(sender.sent[0]?.html).toContain('Alert API');
    expect(sender.sent[0]?.html).toContain('Open service dashboard');

    // Two more failures on the same active incident update the incident but never re-send.
    failNextCheck();
    const secondFailure = await runCheck(session, service.id);
    expect(secondFailure.incidentOpened).toBeNull();
    await drainAlertQueue();
    failNextCheck();
    await runCheck(session, service.id);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);

    let listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      type: 'down',
      status: 'accepted',
      provider: 'agentmail',
      incidentId: firstFailure.incidentOpened!.id,
      detail: 'Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.',
      errorCode: null,
      attemptCount: 1,
      deliveredAt: null,
    });
    expect(listed.items[0]?.acceptedAt).not.toBeNull();
    expect(listed.items[0]?.providerMessageId).toMatch(/^msg_test_/);

    succeedNextCheck();
    const recovery = await runCheck(session, service.id);
    expect(recovery.incidentResolved).not.toBeNull();
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]).toMatchObject({
      to: user.email,
      subject: '[CloudPulse] Alert API recovered',
    });
    expect(sender.sent[1]?.text).toContain('Current status: Operational');
    expect(sender.sent[1]?.text).toContain('Severity: Informational');
    expect(sender.sent[1]?.text).toContain('HTTP status: 200');
    expect(sender.sent[1]?.text).toContain('Response time:');
    expect(sender.sent[1]?.text).toContain('Event time (resolved):');
    expect(sender.sent[1]?.text).toContain('Duration:');
    expect(sender.sent[1]?.text).toContain('Failed checks during incident: 3');

    listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      type: 'recovery',
      status: 'accepted',
      provider: 'agentmail',
      deliveredAt: null,
    });
    expect(listed.items[0]?.acceptedAt).not.toBeNull();
  });

  it('queues incident email without blocking the check, then records acceptance after the provider responds', async () => {
    let releaseSend!: (result: EmailDeliveryResult) => void;
    const gate = new Promise<EmailDeliveryResult>((resolve) => {
      releaseSend = resolve;
    });
    const sender = createFakeSender(() => gate);
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    failNextCheck();
    const opened = await runCheck(session, service.id);
    expect(opened.incidentOpened).not.toBeNull();

    let listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      type: 'down',
      status: 'queued',
      provider: 'agentmail',
      detail: PENDING_DELIVERY_DETAIL,
      acceptedAt: null,
      deliveredAt: null,
    });
    expect(listed.items[0]?.errorCode).toBeNull();
    expect(sender.sent).toHaveLength(1);

    releaseSend(acceptedResult());
    await drainAlertQueue();

    listed = await listAlerts(session);
    expect(listed.items[0]).toMatchObject({
      status: 'accepted',
      provider: 'agentmail',
      deliveredAt: null,
      errorCode: null,
      attemptCount: 1,
    });
    expect(listed.items[0]?.acceptedAt).not.toBeNull();
  });

  it('honours alert preferences and sends to the custom delivery address', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    // Master switch off: no alert records, no emails.
    let prefsResponse = await session.patch('/api/v1/users/me', {
      alertPreferences: { emailEnabled: false },
    });
    expect(prefsResponse.status).toBe(200);

    failNextCheck();
    const opened = await runCheck(session, service.id);
    expect(opened.incidentOpened).not.toBeNull();
    succeedNextCheck();
    await runCheck(session, service.id);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(0);
    expect((await listAlerts(session)).items).toHaveLength(0);

    // Down alerts off, recovery alerts on, custom address (normalised to lowercase by the API).
    prefsResponse = await session.patch('/api/v1/users/me', {
      alertPreferences: {
        emailEnabled: true,
        notifyOnDown: false,
        notifyOnRecovery: true,
        alertEmail: 'OnCall@Example.com',
      },
    });
    expect(prefsResponse.status).toBe(200);
    expect(prefsResponse.body.user.alertPreferences.alertEmail).toBe('oncall@example.com');

    failNextCheck();
    const secondOpen = await runCheck(session, service.id);
    expect(secondOpen.incidentOpened).not.toBeNull();
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(0);

    succeedNextCheck();
    await runCheck(session, service.id);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.to).toBe('oncall@example.com');
    expect(sender.sent[0]?.subject).toContain('recovered');

    // Recovery off, down on: only the next down alert is delivered.
    await session.patch('/api/v1/users/me', {
      alertPreferences: { notifyOnDown: true, notifyOnRecovery: false },
    });
    failNextCheck();
    await runCheck(session, service.id);
    succeedNextCheck();
    await runCheck(session, service.id);
    await drainAlertQueue();

    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]?.to).toBe('oncall@example.com');
    expect(sender.sent[1]?.subject).toBe('[CloudPulse] Alert API is down');

    const listed = await listAlerts(session);
    expect(listed.items.map((item) => item.type)).toEqual(['down', 'recovery']);
  });

  it('does not send a recovery email for a manually resolved incident, and reopens with a new alert', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    failNextCheck();
    const opened = await runCheckAndDrain(session, service.id);
    const incidentId = opened.incidentOpened!.id;
    expect(sender.sent).toHaveLength(1);

    const resolved = await session.post(`/api/v1/incidents/${incidentId}/resolve`);
    expect(resolved.status).toBe(200);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);

    // The next failed check opens a fresh incident and therefore sends a fresh down alert.
    failNextCheck();
    const reopened = await runCheckAndDrain(session, service.id);
    expect(reopened.incidentOpened).not.toBeNull();
    expect(reopened.incidentOpened!.id).not.toBe(incidentId);
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[0]?.idempotencyKey).not.toBe(sender.sent[1]?.idempotencyKey);

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(
      listed.items.every((item) => item.type === 'down' && item.status === 'accepted'),
    ).toBe(true);
    expect(new Set(listed.items.map((item) => item.incidentId)).size).toBe(2);
  });

  it('records failed deliveries without breaking checks or incidents and never leaks raw errors', async () => {
    const sender = createFakeSender(async (message) => {
      if (message.subject.includes('down')) {
        throw new Error('socket hang up with secret token');
      }
      return {
        status: 'failed',
        provider: 'agentmail',
        detail: 'AgentMail rejected the API credentials. Check AGENTMAIL_API_KEY on the server.',
        errorCode: 'UNAUTHORIZED',
        attempts: 1,
      };
    });
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    failNextCheck();
    const opened = await runCheckAndDrain(session, service.id);
    expect(opened.incidentOpened).not.toBeNull();
    expect(opened.service.id).toBe(service.id);

    succeedNextCheck();
    const recovery = await runCheckAndDrain(session, service.id);
    expect(recovery.incidentResolved).not.toBeNull();

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      type: 'recovery',
      status: 'failed',
      provider: 'agentmail',
      detail: 'AgentMail rejected the API credentials. Check AGENTMAIL_API_KEY on the server.',
      errorCode: 'UNAUTHORIZED',
      acceptedAt: null,
      deliveredAt: null,
      attemptCount: 1,
    });
    expect(listed.items[1]).toMatchObject({
      type: 'down',
      status: 'failed',
      provider: 'agentmail',
      detail: 'Alert delivery failed unexpectedly.',
      errorCode: 'UNKNOWN',
      acceptedAt: null,
      deliveredAt: null,
    });
    expect(JSON.stringify(listed)).not.toContain('socket hang up');
    expect(JSON.stringify(listed)).not.toContain('secret token');
  });

  it('sends a test alert to the custom address and reports provider acceptance honestly', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session, user } = await createAuthenticatedSession(app);

    await session.patch('/api/v1/users/me', {
      alertPreferences: { alertEmail: 'ops@example.com', emailEnabled: false },
    });

    const response = await session.post('/api/v1/alerts/test');
    expect(response.status).toBe(201);
    expect(response.body.alert).toMatchObject({
      type: 'test',
      status: 'accepted',
      provider: 'agentmail',
      recipient: 'ops@example.com',
      serviceId: null,
      incidentId: null,
      errorCode: null,
      attemptCount: 1,
      deliveredAt: null,
    });
    expect(response.body.alert.acceptedAt).not.toBeNull();
    expect(response.body.alert.providerMessageId).toMatch(/^msg_test_/);
    expect(response.body.alert.detail).toContain('not yet confirmed');
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      to: 'ops@example.com',
      subject: '[CloudPulse] Test alert',
    });
    expect(sender.sent[0]?.text).toContain('Service: Test notification');
    expect(sender.sent[0]?.text).toContain('Current status: Test');
    expect(sender.sent[0]?.text).toContain('Severity: Informational');
    expect(sender.sent[0]?.text).toContain('Event time:');
    expect(sender.sent[0]?.text).toContain(`Account email: ${user.email}`);
    expect(sender.sent[0]?.text).toContain('Email alerts off');

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.serviceName).toBeNull();
  });

  it('returns a failed test alert when the provider rejects the message', async () => {
    const sender = createFakeSender(() => ({
      status: 'failed',
      provider: 'agentmail',
      detail:
        'AgentMail rejected the recipient address. Check the delivery address in your alert settings.',
      errorCode: 'INVALID_RECIPIENT',
      attempts: 1,
    }));
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);

    const response = await session.post('/api/v1/alerts/test');
    expect(response.status).toBe(201);
    expect(response.body.alert).toMatchObject({
      type: 'test',
      status: 'failed',
      provider: 'agentmail',
      errorCode: 'INVALID_RECIPIENT',
      detail:
        'AgentMail rejected the recipient address. Check the delivery address in your alert settings.',
      acceptedAt: null,
      deliveredAt: null,
      attemptCount: 1,
    });
    expect(sender.sent).toHaveLength(1);
  });

  it('resumes queued outbox alerts on startup with a deterministic idempotency key and skips active leases', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session, userId } = await createAuthenticatedSession(app);

    const queued = (await AlertModel.create({
      owner: new Types.ObjectId(userId),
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
      dedupeKey: null,
    })) as AlertDocument;

    const leased = await AlertModel.create({
      owner: new Types.ObjectId(userId),
      service: null,
      incident: null,
      type: 'test',
      channel: 'email',
      recipient: 'operator@example.test',
      subject: '[CloudPulse] Leased alert',
      textBody: 'leased plain body',
      htmlBody: '<p>leased html body</p>',
      status: 'queued',
      provider: 'agentmail',
      detail: PENDING_DELIVERY_DETAIL,
      errorCode: null,
      attemptCount: 0,
      providerMessageId: null,
      providerThreadId: null,
      acceptedAt: null,
      deliveredAt: null,
      lockedUntil: new Date(Date.now() + 60_000),
      dedupeKey: null,
    });

    expect(await resumeQueuedAlerts()).toBe(1);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      subject: '[CloudPulse] Queued alert',
      text: 'queued plain body',
      html: '<p>queued html body</p>',
      idempotencyKey: `cloudpulse-alert-${String(queued._id)}`,
    });

    const refreshed = await AlertModel.findById(queued._id);
    expect(refreshed?.status).toBe('accepted');
    expect(refreshed?.providerMessageId).toMatch(/^msg_test_/);
    expect(refreshed?.deliveredAt).toBeNull();

    // Already accepted alerts and actively leased alerts are not processed again.
    expect(await resumeQueuedAlerts()).toBe(0);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(1);

    // An expired lease is safely reclaimed.
    await AlertModel.findByIdAndUpdate(leased._id, {
      $set: { lockedUntil: new Date(Date.now() - 1_000) },
    });
    expect(await resumeQueuedAlerts()).toBe(1);
    await drainAlertQueue();
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]?.idempotencyKey).toBe(`cloudpulse-alert-${String(leased._id)}`);

    // The delivered status is never fabricated by the send path.
    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items.every((item) => item.status === 'accepted')).toBe(true);
    expect(listed.items.every((item) => item.deliveredAt === null)).toBe(true);
  });
});

describe('alert history, filtering and access control', () => {
  it('filters by status, type and service, paginates, and deletes alerts with the service', async () => {
    setEmailSender(createFakeSender());
    const { session } = await createAuthenticatedSession(app);
    const alpha = await createService(session, { name: 'Alpha API' });
    const beta = await createService(session, { name: 'Beta API', url: `${HOST}/beta` });

    failNextCheck();
    await runCheck(session, alpha.id);
    succeedNextCheck();
    await runCheck(session, alpha.id);
    nock(HOST).get('/beta').reply(500, 'error');
    await runCheck(session, beta.id);
    await drainAlertQueue();

    await session.post('/api/v1/alerts/test');
    await session.post('/api/v1/alerts/test');

    const all = await listAlerts(session, '?limit=2');
    expect(all.items).toHaveLength(2);
    expect(all.pagination).toMatchObject({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    // Newest first: the two test alerts.
    expect(all.items.every((item) => item.type === 'test')).toBe(true);

    const pageThree = await listAlerts(session, '?limit=2&page=3');
    expect(pageThree.items).toHaveLength(1);
    expect(pageThree.pagination).toMatchObject({
      page: 3,
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(pageThree.items[0]).toMatchObject({ type: 'down', serviceName: 'Alpha API' });

    const down = await listAlerts(session, '?type=down');
    expect(down.items).toHaveLength(2);
    expect(down.items.every((item) => item.type === 'down')).toBe(true);

    const recovery = await listAlerts(session, '?type=recovery');
    expect(recovery.items).toHaveLength(1);
    expect(recovery.items[0]?.serviceName).toBe('Alpha API');

    const alphaAlerts = await listAlerts(session, `?serviceId=${alpha.id}`);
    expect(alphaAlerts.items).toHaveLength(2);
    expect(alphaAlerts.items.every((item) => item.serviceId === alpha.id)).toBe(true);

    const tests = await listAlerts(session, '?type=test');
    expect(tests.items).toHaveLength(2);
    expect(tests.items.every((item) => item.status === 'accepted')).toBe(true);

    const accepted = await listAlerts(session, '?status=accepted');
    expect(accepted.items).toHaveLength(5);

    // `delivered` is a valid filter value, but nothing is marked delivered without provider evidence.
    const delivered = await listAlerts(session, '?status=delivered');
    expect(delivered.items).toHaveLength(0);

    const invalidStatus = await session.get('/api/v1/alerts?status=pending');
    expect(invalidStatus.status).toBe(422);
    expect(invalidStatus.body.error.code).toBe('VALIDATION_ERROR');
    const invalidService = await session.get('/api/v1/alerts?serviceId=not-an-id');
    expect(invalidService.status).toBe(422);

    // Deleting the service cascades to its alerts.
    const deleted = await session.delete(`/api/v1/services/${beta.id}`);
    expect(deleted.status).toBe(204);
    const afterDelete = await listAlerts(session, '?type=down');
    expect(afterDelete.items).toHaveLength(1);
    expect(afterDelete.items[0]?.serviceId).toBe(alpha.id);
    expect(await AlertModel.countDocuments({ service: beta.id })).toBe(0);
  });

  it('isolates alert history between users and requires authentication', async () => {
    setEmailSender(createFakeSender());
    const owner = await createAuthenticatedSession(app);
    const other = await createAuthenticatedSession(app);
    const service = await createService(owner.session);

    failNextCheck();
    await runCheckAndDrain(owner.session, service.id);
    await owner.session.post('/api/v1/alerts/test');

    expect((await listAlerts(owner.session)).items).toHaveLength(2);
    expect((await listAlerts(other.session)).items).toHaveLength(0);

    const anonymous = await new TestSession(app).init();
    expect((await anonymous.get('/api/v1/alerts')).status).toBe(401);
    expect((await anonymous.get('/api/v1/alerts/status')).status).toBe(401);
    expect((await anonymous.post('/api/v1/alerts/test')).status).toBe(401);
  });
});
