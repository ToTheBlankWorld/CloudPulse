import nock from 'nock';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { AlertModel } from '../../src/modules/alerts/alert.model.js';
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
  status: 'sent' | 'failed' | 'skipped';
  provider: string;
  detail: string | null;
  sentAt: string | null;
  createdAt: string;
}

interface FakeSender extends EmailSender {
  sent: EmailMessage[];
}

function createFakeSender(
  outcome: (message: EmailMessage) => Promise<EmailDeliveryResult> | EmailDeliveryResult = async () => ({
    status: 'sent',
    provider: 'smtp',
    detail: 'Accepted by the SMTP server.',
  }),
): FakeSender {
  const sent: EmailMessage[] = [];
  return {
    provider: 'smtp',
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

function failNextCheck(): void {
  nock(HOST).get('/health').reply(503, 'unavailable');
}

function succeedNextCheck(): void {
  nock(HOST).get('/health').reply(200, 'ok');
}

async function listAlerts(session: TestSession, query = ''): Promise<{ items: AlertPayload[]; pagination: Record<string, unknown> }> {
  const response = await session.get(`/api/v1/alerts${query}`);
  expect(response.status).toBe(200);
  return response.body as { items: AlertPayload[]; pagination: Record<string, unknown> };
}

afterEach(() => {
  resetEmailSender();
  nock.cleanAll();
});

describe('alert delivery status and honest skipped state', () => {
  it('reports unconfigured SMTP and records incident, recovery and test alerts as skipped', async () => {
    const { session, user } = await createAuthenticatedSession(app);
    const service = await createService(session);

    const statusResponse = await session.get('/api/v1/alerts/status');
    expect(statusResponse.status).toBe(200);
    expect(statusResponse.body.delivery).toEqual({
      configured: false,
      provider: 'none',
      alertsEnabled: true,
      skipReason: expect.stringContaining('SMTP is not configured'),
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
      sentAt: null,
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
      sentAt: null,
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
      sentAt: null,
    });
    expect(testResponse.body.alert.detail).toContain('SMTP is not configured');

    // Test alerts are not deduplicated: a second request records another attempt.
    const secondTest = await session.post('/api/v1/alerts/test');
    expect(secondTest.status).toBe(201);
    expect((await listAlerts(session)).items).toHaveLength(4);
  });
});

describe('alert delivery with a configured provider', () => {
  it('sends one down email per incident, checks dedupe and emails recovery with duration', async () => {
    const sender = createFakeSender();
    setEmailSender(sender);
    const { session, user } = await createAuthenticatedSession(app);
    const service = await createService(session);

    const statusResponse = await session.get('/api/v1/alerts/status');
    expect(statusResponse.body.delivery).toMatchObject({ configured: true, provider: 'smtp' });

    failNextCheck();
    const firstFailure = await runCheck(session, service.id);
    expect(firstFailure.incidentOpened).not.toBeNull();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ to: user.email, subject: '[CloudPulse] Alert API is down' });
    expect(sender.sent[0]?.text).toContain('HTTP 503 Service Unavailable');
    expect(sender.sent[0]?.text).toContain(`/services/${service.id}`);
    expect(sender.sent[0]?.html).toContain('Alert API');

    // Two more failures on the same active incident update the incident but never re-send.
    failNextCheck();
    const secondFailure = await runCheck(session, service.id);
    expect(secondFailure.incidentOpened).toBeNull();
    failNextCheck();
    await runCheck(session, service.id);
    expect(sender.sent).toHaveLength(1);

    let listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      type: 'down',
      status: 'sent',
      provider: 'smtp',
      incidentId: firstFailure.incidentOpened!.id,
      detail: 'Accepted by the SMTP server.',
    });
    expect(listed.items[0]?.sentAt).not.toBeNull();

    succeedNextCheck();
    const recovery = await runCheck(session, service.id);
    expect(recovery.incidentResolved).not.toBeNull();
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]).toMatchObject({ to: user.email, subject: '[CloudPulse] Alert API recovered' });
    expect(sender.sent[1]?.text).toContain('Duration:');
    expect(sender.sent[1]?.text).toContain('Failed checks during incident: 3');

    listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({ type: 'recovery', status: 'sent' });
    expect(listed.items[0]?.sentAt).not.toBeNull();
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
    expect(sender.sent).toHaveLength(0);

    succeedNextCheck();
    await runCheck(session, service.id);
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
    const opened = await runCheck(session, service.id);
    const incidentId = opened.incidentOpened!.id;
    expect(sender.sent).toHaveLength(1);

    const resolved = await session.post(`/api/v1/incidents/${incidentId}/resolve`);
    expect(resolved.status).toBe(200);
    expect(sender.sent).toHaveLength(1);

    // The next failed check opens a fresh incident and therefore sends a fresh down alert.
    failNextCheck();
    const reopened = await runCheck(session, service.id);
    expect(reopened.incidentOpened).not.toBeNull();
    expect(reopened.incidentOpened!.id).not.toBe(incidentId);
    expect(sender.sent).toHaveLength(2);

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items.every((item) => item.type === 'down' && item.status === 'sent')).toBe(true);
    expect(new Set(listed.items.map((item) => item.incidentId)).size).toBe(2);
  });

  it('records failed deliveries without breaking checks or incidents', async () => {
    const sender = createFakeSender(async (message) => {
      if (message.subject.includes('down')) {
        throw new Error('socket hang up');
      }
      return {
        status: 'failed',
        provider: 'smtp',
        detail: 'SMTP delivery failed. Check the server SMTP settings and logs.',
      };
    });
    setEmailSender(sender);
    const { session } = await createAuthenticatedSession(app);
    const service = await createService(session);

    failNextCheck();
    const opened = await runCheck(session, service.id);
    expect(opened.incidentOpened).not.toBeNull();
    expect(opened.service.id).toBe(service.id);

    succeedNextCheck();
    const recovery = await runCheck(session, service.id);
    expect(recovery.incidentResolved).not.toBeNull();

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      type: 'recovery',
      status: 'failed',
      detail: 'SMTP delivery failed. Check the server SMTP settings and logs.',
      sentAt: null,
    });
    expect(listed.items[1]).toMatchObject({
      type: 'down',
      status: 'failed',
      detail: 'Alert delivery failed unexpectedly.',
      sentAt: null,
    });
    expect(JSON.stringify(listed)).not.toContain('socket hang up');
  });

  it('sends a test alert to the custom address and reports the provider outcome', async () => {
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
      status: 'sent',
      provider: 'smtp',
      recipient: 'ops@example.com',
      serviceId: null,
      incidentId: null,
    });
    expect(response.body.alert.sentAt).not.toBeNull();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ to: 'ops@example.com', subject: '[CloudPulse] Test alert' });
    expect(sender.sent[0]?.text).toContain(`Account email: ${user.email}`);
    expect(sender.sent[0]?.text).toContain('Email alerts off');

    const listed = await listAlerts(session);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.serviceName).toBeNull();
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

    await session.post('/api/v1/alerts/test');
    await session.post('/api/v1/alerts/test');

    const all = await listAlerts(session, '?limit=2');
    expect(all.items).toHaveLength(2);
    expect(all.pagination).toMatchObject({ page: 1, limit: 2, total: 5, totalPages: 3, hasNextPage: true, hasPreviousPage: false });
    // Newest first: the two test alerts.
    expect(all.items.every((item) => item.type === 'test')).toBe(true);

    const pageThree = await listAlerts(session, '?limit=2&page=3');
    expect(pageThree.items).toHaveLength(1);
    expect(pageThree.pagination).toMatchObject({ page: 3, hasNextPage: false, hasPreviousPage: true });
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
    expect(tests.items.every((item) => item.status === 'sent')).toBe(true);

    const invalidStatus = await session.get('/api/v1/alerts?status=delivered');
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
    await runCheck(owner.session, service.id);
    await owner.session.post('/api/v1/alerts/test');

    expect((await listAlerts(owner.session)).items).toHaveLength(2);
    expect((await listAlerts(other.session)).items).toHaveLength(0);

    const anonymous = await new TestSession(app).init();
    expect((await anonymous.get('/api/v1/alerts')).status).toBe(401);
    expect((await anonymous.get('/api/v1/alerts/status')).status).toBe(401);
    expect((await anonymous.post('/api/v1/alerts/test')).status).toBe(401);
  });
});
