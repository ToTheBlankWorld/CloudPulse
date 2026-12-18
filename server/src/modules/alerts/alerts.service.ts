import { Types, type QueryFilter } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { UserModel, type UserDocument } from '../auth/user.model.js';
import { ServiceModel } from '../services/service.model.js';
import type { PaginationMeta } from '../services/service.service.js';
import type { IncidentDocument } from '../incidents/incident.model.js';
import {
  ALERT_PROCESSING_LEASE_MS,
  AlertModel,
  PENDING_DELIVERY_DETAIL,
  toAlertDto,
  type Alert,
  type AlertDocument,
  type AlertDto,
  type AlertType,
} from './alert.model.js';
import { getEmailSender, type EmailDeliveryResult } from './email.sender.js';
import type { ListAlertsQuery } from './alert.validators.js';

export interface AlertDeliveryStatus {
  /** True when an email provider is ready to accept messages. */
  configured: boolean;
  provider: 'agentmail' | 'none';
  /** Server-level switch (ALERT_EMAIL_ENABLED). */
  alertsEnabled: boolean;
  /** Honest explanation when delivery is skipped; null when configured. */
  skipReason: string | null;
}

export interface PaginatedAlerts {
  items: AlertDto[];
  pagination: PaginationMeta;
}

interface AlertPreferences {
  emailEnabled: boolean;
  notifyOnDown: boolean;
  notifyOnRecovery: boolean;
  alertEmail: string | null;
}

function readPreferences(user: UserDocument): AlertPreferences {
  return {
    emailEnabled: user.alertPreferences?.emailEnabled ?? true,
    notifyOnDown: user.alertPreferences?.notifyOnDown ?? true,
    notifyOnRecovery: user.alertPreferences?.notifyOnRecovery ?? true,
    alertEmail: user.alertPreferences?.alertEmail ?? null,
  };
}

function recipientFor(user: UserDocument, prefs: AlertPreferences): string {
  // Stored preferences are trimmed and lowercased on write; normalise defensively.
  return (prefs.alertEmail?.trim() || user.email).trim().toLowerCase();
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

export function getDeliveryStatus(): AlertDeliveryStatus {
  const sender = getEmailSender();
  return {
    configured: sender.configured,
    provider: sender.provider,
    alertsEnabled: env.agentmail.alertsEnabled,
    skipReason: sender.skipReason,
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function formatUtc(date: Date): string {
  return `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function formatServiceStatus(status: string | null | undefined): string {
  switch (status) {
    case 'operational':
      return 'Operational';
    case 'degraded':
      return 'Degraded';
    case 'down':
      return 'Down';
    case 'paused':
      return 'Paused';
    default:
      return 'Unknown';
  }
}

function appLink(path: string): string {
  const base = (env.clientOrigins[0] ?? 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}${path}`;
}

interface ComposedEmail {
  subject: string;
  text: string;
  html: string;
}

interface ServiceAlertContext {
  name: string;
  status: string | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
}

function metricRows(service: ServiceAlertContext): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (service.lastStatusCode !== null) {
    rows.push(['HTTP status', String(service.lastStatusCode)]);
  }
  if (service.lastResponseTimeMs !== null) {
    rows.push(['Response time', `${Math.round(service.lastResponseTimeMs)} ms`]);
  }
  return rows;
}

function detailRow(label: string, value: string): string {
  return `<tr><td style="padding:4px 12px 4px 0;color:#64748b;font-size:13px;white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:4px 0;color:#0f172a;font-size:13px;">${escapeHtml(value)}</td></tr>`;
}

function emailShell(options: {
  heading: string;
  accent: string;
  intro: string;
  rows: Array<[string, string]>;
  linkUrl: string;
  linkLabel: string;
  secondaryUrl: string;
  secondaryLabel: string;
  footer: string;
}): string {
  return [
    '<div style="background:#f1f5f9;padding:24px 12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">',
    '<div style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background:#0f172a;">',
    '<div style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#94a3b8;font-weight:600;">CloudPulse</div>',
    '<div style="margin-top:3px;font-size:11px;color:#cbd5e1;">Uptime monitoring alerts</div>',
    '</div>',
    `<div style="padding:24px;"><div style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:${options.accent}1a;color:${options.accent};">${escapeHtml(options.heading)}</div>`,
    `<p style="margin:16px 0 12px;font-size:15px;line-height:1.6;color:#0f172a;">${escapeHtml(options.intro)}</p>`,
    `<table style="border-collapse:collapse;margin:8px 0 18px;">${options.rows.map(([label, value]) => detailRow(label, value)).join('')}</table>`,
    `<p style="margin:0 0 12px;"><a href="${escapeHtml(options.linkUrl)}" style="display:inline-block;padding:9px 16px;border-radius:8px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:600;text-decoration:none;">${escapeHtml(options.linkLabel)}</a></p>`,
    `<p style="margin:0 0 18px;font-size:12px;line-height:1.6;"><a href="${escapeHtml(options.secondaryUrl)}" style="color:#0d9488;text-decoration:underline;">${escapeHtml(options.secondaryLabel)}</a></p>`,
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">${escapeHtml(options.footer)}</p>`,
    '</div></div></div>',
  ].join('');
}

function composeDownAlert(
  incident: IncidentDocument,
  service: ServiceAlertContext,
): ComposedEmail {
  const serviceId = String(incident.service);
  const reason = incident.failureReason || 'Service is unreachable';
  const errorType = incident.errorType ?? 'unknown';
  const detectedAt = formatUtc(incident.startedAt);
  const currentStatus = formatServiceStatus(service.status ?? 'down');
  const link = appLink(`/services/${serviceId}`);
  const incidentsLink = appLink('/incidents');
  const subject = `[CloudPulse] ${service.name} is down`;
  const metrics = metricRows(service);
  const text = [
    `CloudPulse detected that ${service.name} is down. A new incident has been opened.`,
    '',
    `Service: ${service.name}`,
    `Incident: opened`,
    `Current status: ${currentStatus}`,
    `Severity: High`,
    `Reason: ${reason}`,
    `Failure type: ${errorType}`,
    ...metrics.map(([label, value]) => `${label}: ${value}`),
    `Event time (detected): ${detectedAt}`,
    '',
    `Dashboard: ${link}`,
    `Incidents: ${incidentsLink}`,
    '',
    'You are receiving this email because email alerts are enabled for your CloudPulse account.',
  ].join('\n');
  const html = emailShell({
    heading: 'Service down',
    accent: '#dc2626',
    intro: `${service.name} is down. A new incident has been opened and will update as checks continue.`,
    rows: [
      ['Service', service.name],
      ['Incident', 'Opened'],
      ['Current status', currentStatus],
      ['Severity', 'High'],
      ['Reason', reason],
      ['Failure type', errorType],
      ...metrics,
      ['Event time (detected)', detectedAt],
    ],
    linkUrl: link,
    linkLabel: 'Open service dashboard',
    secondaryUrl: incidentsLink,
    secondaryLabel: 'View all incidents',
    footer:
      'You are receiving this email because email alerts are enabled for your CloudPulse account. Update your preferences in Alert settings.',
  });
  return { subject, text, html };
}

function composeRecoveryAlert(
  incident: IncidentDocument,
  service: ServiceAlertContext,
): ComposedEmail {
  const serviceId = String(incident.service);
  const resolvedAt = incident.resolvedAt ?? new Date();
  const duration = formatDuration(incident.durationSec ?? 0);
  const currentStatus = formatServiceStatus(service.status ?? 'operational');
  const link = appLink(`/services/${serviceId}`);
  const incidentsLink = appLink('/incidents');
  const subject = `[CloudPulse] ${service.name} recovered`;
  const metrics = metricRows(service);
  const text = [
    `CloudPulse checks for ${service.name} are succeeding again. The active incident has been resolved.`,
    '',
    `Service: ${service.name}`,
    `Incident: resolved`,
    `Current status: ${currentStatus}`,
    `Severity: Informational`,
    `First failure: ${incident.failureReason}`,
    `Started at: ${formatUtc(incident.startedAt)}`,
    `Event time (resolved): ${formatUtc(resolvedAt)}`,
    `Duration: ${duration}`,
    `Failed checks during incident: ${incident.failureCount}`,
    ...metrics.map(([label, value]) => `${label}: ${value}`),
    '',
    `Dashboard: ${link}`,
    `Incidents: ${incidentsLink}`,
    '',
    'You are receiving this email because recovery emails are enabled for your CloudPulse account.',
  ].join('\n');
  const html = emailShell({
    heading: 'Service recovered',
    accent: '#059669',
    intro: `${service.name} is responding normally again. The active incident has been resolved automatically.`,
    rows: [
      ['Service', service.name],
      ['Incident', 'Resolved'],
      ['Current status', currentStatus],
      ['Severity', 'Informational'],
      ['First failure', incident.failureReason],
      ['Started at', formatUtc(incident.startedAt)],
      ['Event time (resolved)', formatUtc(resolvedAt)],
      ['Duration', duration],
      ['Failed checks', String(incident.failureCount)],
      ...metrics,
    ],
    linkUrl: link,
    linkLabel: 'Open service dashboard',
    secondaryUrl: incidentsLink,
    secondaryLabel: 'View all incidents',
    footer:
      'You are receiving this email because recovery emails are enabled for your CloudPulse account. Update your preferences in Alert settings.',
  });
  return { subject, text, html };
}

function composeTestAlert(
  user: UserDocument,
  prefs: AlertPreferences,
  recipient: string,
  eventAt: Date,
): ComposedEmail {
  const link = appLink('/settings/alerts');
  const incidentsLink = appLink('/incidents');
  const subject = '[CloudPulse] Test alert';
  const preferencesSummary = `Email alerts ${prefs.emailEnabled ? 'on' : 'off'} · Down alerts ${
    prefs.notifyOnDown ? 'on' : 'off'
  } · Recovery alerts ${prefs.notifyOnRecovery ? 'on' : 'off'}`;
  const text = [
    `Hi ${user.name},`,
    '',
    'This is a test alert from CloudPulse. It is sent through the same AgentMail path as real incident emails.',
    '',
    `Service: Test notification`,
    `Current status: Test`,
    `Severity: Informational`,
    `Delivery address: ${recipient}`,
    `Account email: ${user.email}`,
    `Event time: ${formatUtc(eventAt)}`,
    `Current preferences: ${preferencesSummary}`,
    '',
    `Manage alerts: ${link}`,
    `Incidents: ${incidentsLink}`,
    '',
    'Test alerts are recorded in your alert delivery log just like real incident emails. Provider acceptance does not confirm inbox delivery.',
  ].join('\n');
  const html = emailShell({
    heading: 'Test alert',
    accent: '#0d9488',
    intro: `Hi ${user.name}, this is a test alert from CloudPulse. It is sent through the same AgentMail path as real incident emails.`,
    rows: [
      ['Service', 'Test notification'],
      ['Current status', 'Test'],
      ['Severity', 'Informational'],
      ['Delivery address', recipient],
      ['Account email', user.email],
      ['Event time', formatUtc(eventAt)],
      ['Preferences', preferencesSummary],
    ],
    linkUrl: link,
    linkLabel: 'Manage alert settings',
    secondaryUrl: incidentsLink,
    secondaryLabel: 'View incidents',
    footer:
      'Test alerts are recorded in your alert delivery log just like real incident emails. AgentMail acceptance does not by itself confirm inbox delivery.',
  });
  return { subject, text, html };
}

interface EnqueueAlertInput {
  ownerId: string;
  serviceId: string | null;
  incidentId: string | null;
  type: AlertType;
  recipient: string;
  composed: ComposedEmail;
  dedupeKey: string | null;
}

/**
 * Persists an alert in the outbox and, when AgentMail is configured, schedules background
 * delivery without waiting for the provider. Incident alerts are idempotent through the unique
 * partial index on `dedupeKey`: a duplicate returns null and never sends another email.
 */
async function enqueueAlert(
  input: EnqueueAlertInput,
  options: { waitForDelivery?: boolean } = {},
): Promise<AlertDto | null> {
  const sender = getEmailSender();
  const skipReason = sender.configured
    ? null
    : (sender.skipReason ?? 'Email delivery is not configured on the server.');

  let alert: AlertDocument;
  try {
    alert = await AlertModel.create({
      owner: new Types.ObjectId(input.ownerId),
      service: input.serviceId ? new Types.ObjectId(input.serviceId) : null,
      incident: input.incidentId ? new Types.ObjectId(input.incidentId) : null,
      type: input.type,
      channel: 'email',
      recipient: input.recipient,
      subject: input.composed.subject,
      textBody: input.composed.text,
      htmlBody: input.composed.html,
      status: skipReason ? 'skipped' : 'queued',
      provider: skipReason ? 'none' : sender.provider,
      detail: skipReason ?? PENDING_DELIVERY_DETAIL,
      errorCode: null,
      attemptCount: 0,
      providerMessageId: null,
      providerThreadId: null,
      acceptedAt: null,
      deliveredAt: null,
      lockedUntil: null,
      dedupeKey: input.dedupeKey,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) return null;
    throw error;
  }

  if (skipReason) {
    return toAlertDto(alert);
  }

  const processing = scheduleAlertProcessing(String(alert._id));
  if (!options.waitForDelivery) {
    return toAlertDto(alert);
  }

  await processing;
  const updated = await AlertModel.findById(alert._id);
  return toAlertDto(updated ?? alert);
}

/** In-process worker promises keyed by alert id, used for dedupe and graceful drain. */
const inFlightAlerts = new Map<string, Promise<void>>();

async function processAlertById(alertId: string): Promise<void> {
  const now = new Date();
  const claimFilter = {
    _id: new Types.ObjectId(alertId),
    status: 'queued',
    $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
  } as QueryFilter<Alert>;
  const claimed = await AlertModel.findOneAndUpdate(
    claimFilter,
    { $set: { lockedUntil: new Date(now.getTime() + ALERT_PROCESSING_LEASE_MS) } },
    { returnDocument: 'after' },
  );
  if (!claimed) return;

  const sender = getEmailSender();
  let result: EmailDeliveryResult;
  try {
    result = await sender.send({
      to: claimed.recipient,
      subject: claimed.subject,
      text: claimed.textBody ?? '',
      html: claimed.htmlBody ?? '',
      idempotencyKey: `cloudpulse-alert-${String(claimed._id)}`,
    });
  } catch (error) {
    logger.warn(
      {
        err: error instanceof Error ? error.name : 'unknown',
        alertId: String(claimed._id),
      },
      'Unexpected alert delivery error',
    );
    result = {
      status: 'failed',
      provider: sender.provider,
      detail: 'Alert delivery failed unexpectedly.',
      errorCode: 'UNKNOWN',
      attempts: 0,
    };
  }

  const completedAt = new Date();
  const update: Record<string, unknown> = {
    provider: result.provider,
    detail: result.detail,
    errorCode: result.errorCode ?? null,
    attemptCount: result.attempts ?? 0,
    lockedUntil: null,
  };

  if (result.status === 'accepted') {
    update.status = 'accepted';
    update.acceptedAt = completedAt;
    update.providerMessageId = result.messageId ?? null;
    update.providerThreadId = result.threadId ?? null;
  } else if (result.status === 'skipped') {
    update.status = 'skipped';
    update.acceptedAt = null;
    update.providerMessageId = null;
    update.providerThreadId = null;
  } else {
    update.status = 'failed';
    update.acceptedAt = null;
    update.providerMessageId = null;
    update.providerThreadId = null;
  }

  await AlertModel.findByIdAndUpdate(claimed._id, { $set: update });
  if (result.status === 'failed') {
    logger.warn(
      {
        alertId: String(claimed._id),
        provider: result.provider,
        errorCode: result.errorCode ?? 'UNKNOWN',
        attempts: result.attempts ?? 0,
      },
      'Alert delivery failed',
    );
  }
}

/** Schedules one outbox alert, deduplicating concurrent work for the same alert id. */
export function scheduleAlertProcessing(alertId: string): Promise<void> {
  const existing = inFlightAlerts.get(alertId);
  if (existing) return existing;

  const task = processAlertById(alertId)
    .catch((error: unknown) => {
      logger.error(
        {
          alertId,
          err: error instanceof Error ? error.name : 'unknown',
        },
        'Alert outbox processing failed',
      );
    })
    .finally(() => {
      inFlightAlerts.delete(alertId);
    });
  inFlightAlerts.set(alertId, task);
  return task;
}

/** Waits until all scheduled in-process alert deliveries settle (used by tests and shutdown). */
export async function drainAlertQueue(): Promise<void> {
  while (inFlightAlerts.size > 0) {
    await Promise.allSettled([...inFlightAlerts.values()]);
  }
}

/**
 * Resumes queued alerts — on startup and from the periodic outbox sweep. Alerts with an active
 * lease are skipped; expired leases are reclaimed so an interrupted send is retried with the same
 * Idempotency-Key and cannot create a duplicate email.
 */
export async function resumeQueuedAlerts(): Promise<number> {
  const now = new Date();
  const filter = {
    status: 'queued',
    $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
  } as QueryFilter<Alert>;
  const queued = await AlertModel.find(filter).select('_id').sort({ createdAt: 1 }).limit(200).lean();
  for (const alert of queued) {
    scheduleAlertProcessing(String(alert._id));
  }
  return queued.length;
}

/** Starts the periodic outbox sweep that reclaims queued/stale alerts. */
export function startAlertOutboxWorker(intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    void resumeQueuedAlerts().catch((error: unknown) => {
      logger.error(
        { err: error instanceof Error ? error.name : 'unknown' },
        'Alert outbox sweep failed',
      );
    });
  }, Math.max(1_000, intervalMs));
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Evaluates the owner's preferences and enqueues an incident email.
 * Returns the recorded alert, or null when the event is filtered out by preferences or was
 * already recorded for this incident.
 */
export async function notifyIncidentEvent(
  incident: IncidentDocument,
  serviceName: string,
  type: 'down' | 'recovery',
): Promise<AlertDto | null> {
  const user = await UserModel.findById(incident.owner);
  if (!user) return null;

  const prefs = readPreferences(user);
  if (!prefs.emailEnabled) return null;
  if (type === 'down' && !prefs.notifyOnDown) return null;
  if (type === 'recovery' && !prefs.notifyOnRecovery) return null;

  const service = await ServiceModel.findById(incident.service)
    .select('name status lastStatusCode lastResponseTimeMs')
    .lean();
  const context: ServiceAlertContext = {
    name: serviceName || service?.name || 'Monitored service',
    status: service?.status ?? null,
    lastStatusCode:
      typeof service?.lastStatusCode === 'number' ? service.lastStatusCode : null,
    lastResponseTimeMs:
      typeof service?.lastResponseTimeMs === 'number' ? service.lastResponseTimeMs : null,
  };

  const composed =
    type === 'down'
      ? composeDownAlert(incident, context)
      : composeRecoveryAlert(incident, context);

  return enqueueAlert({
    ownerId: String(user._id),
    serviceId: String(incident.service),
    incidentId: String(incident._id),
    type,
    recipient: recipientFor(user, prefs),
    composed,
    dedupeKey: `${String(incident._id)}:${type}`,
  });
}

/**
 * Enqueues the "service is down" email for a freshly opened incident without waiting for the
 * provider. Never throws: alert delivery must not affect check processing or incident recording.
 */
export async function notifyIncidentDown(
  incident: IncidentDocument,
  serviceName: string,
): Promise<AlertDto | null> {
  try {
    return await notifyIncidentEvent(incident, serviceName, 'down');
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'unknown', incidentId: String(incident._id) },
      'Failed to process down alert',
    );
    return null;
  }
}

/**
 * Enqueues the "service recovered" email when a failed service passes a check again.
 * Manual incident resolution intentionally does not send a recovery email.
 */
export async function notifyIncidentRecovered(
  incident: IncidentDocument,
  serviceName: string,
): Promise<AlertDto | null> {
  try {
    return await notifyIncidentEvent(incident, serviceName, 'recovery');
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'unknown', incidentId: String(incident._id) },
      'Failed to process recovery alert',
    );
    return null;
  }
}

/**
 * Records and delivers a test email for the authenticated user, independent of event toggles.
 * Waits for the real provider outcome so the UI can report accepted, failed or skipped honestly.
 */
export async function sendTestAlert(userId: string): Promise<AlertDto> {
  const user = await UserModel.findById(userId);
  if (!user) {
    throw new AppError(404, 'User not found', 'USER_NOT_FOUND');
  }
  const prefs = readPreferences(user);
  const recipient = recipientFor(user, prefs);
  const composed = composeTestAlert(user, prefs, recipient, new Date());

  const alert = await enqueueAlert(
    {
      ownerId: String(user._id),
      serviceId: null,
      incidentId: null,
      type: 'test',
      recipient,
      composed,
      dedupeKey: null,
    },
    { waitForDelivery: true },
  );
  // Test alerts have no dedupe key, so creation always succeeds or throws.
  return alert!;
}

export async function listAlerts(ownerId: string, query: ListAlertsQuery): Promise<PaginatedAlerts> {
  const filter: QueryFilter<Alert> = { owner: new Types.ObjectId(ownerId) };
  if (query.status) filter.status = query.status;
  if (query.type) filter.type = query.type;
  if (query.serviceId) filter.service = new Types.ObjectId(query.serviceId);

  const skip = (query.page - 1) * query.limit;
  const [documents, total] = await Promise.all([
    AlertModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit),
    AlertModel.countDocuments(filter),
  ]);

  const serviceIds = [
    ...new Set(
      documents
        .map((document) => (document.service ? String(document.service) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const services = serviceIds.length
    ? await ServiceModel.find({ _id: { $in: serviceIds }, owner: ownerId }).select('name').lean()
    : [];
  const nameById = new Map(services.map((service) => [String(service._id), service.name]));

  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  return {
    items: documents.map((document) =>
      toAlertDto(
        document,
        document.service ? (nameById.get(String(document.service)) ?? null) : null,
      ),
    ),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
      hasNextPage: query.page < totalPages,
      hasPreviousPage: query.page > 1,
    },
  };
}
