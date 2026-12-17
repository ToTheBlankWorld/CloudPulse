import { Types, type QueryFilter } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { UserModel, type UserDocument } from '../auth/user.model.js';
import { ServiceModel } from '../services/service.model.js';
import type { PaginationMeta } from '../services/service.service.js';
import type { IncidentDocument } from '../incidents/incident.model.js';
import {
  AlertModel,
  PENDING_DELIVERY_DETAIL,
  toAlertDto,
  type Alert,
  type AlertDocument,
  type AlertDto,
  type AlertType,
} from './alert.model.js';
import {
  getEmailSender,
  type EmailDeliveryResult,
  type EmailMessage,
  type EmailSender,
} from './email.sender.js';
import type { ListAlertsQuery } from './alert.validators.js';

export interface AlertDeliveryStatus {
  /** True when an email provider is ready to accept messages. */
  configured: boolean;
  provider: 'smtp' | 'none';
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
    alertsEnabled: env.smtp.alertsEnabled,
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

function appLink(path: string): string {
  const base = (env.clientOrigins[0] ?? 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}${path}`;
}

interface ComposedEmail {
  subject: string;
  text: string;
  html: string;
}

function detailRow(label: string, value: string): string {
  return `<tr><td style="padding:4px 12px 4px 0;color:#64748b;font-size:13px;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:4px 0;color:#0f172a;font-size:13px;">${escapeHtml(value)}</td></tr>`;
}

function emailShell(options: {
  heading: string;
  accent: string;
  intro: string;
  rows: Array<[string, string]>;
  linkUrl: string;
  linkLabel: string;
  footer: string;
}): string {
  return [
    '<div style="background:#f1f5f9;padding:24px 12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">',
    `<div style="padding:20px 24px;border-bottom:1px solid #e2e8f0;"><span style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#64748b;font-weight:600;">CloudPulse</span></div>`,
    `<div style="padding:24px;"><div style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:${options.accent}1a;color:${options.accent};">${escapeHtml(options.heading)}</div>`,
    `<p style="margin:16px 0 12px;font-size:15px;line-height:1.6;color:#0f172a;">${escapeHtml(options.intro)}</p>`,
    `<table style="border-collapse:collapse;margin:8px 0 18px;">${options.rows.map(([label, value]) => detailRow(label, value)).join('')}</table>`,
    `<p style="margin:0 0 20px;"><a href="${escapeHtml(options.linkUrl)}" style="display:inline-block;padding:9px 16px;border-radius:8px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:600;text-decoration:none;">${escapeHtml(options.linkLabel)}</a></p>`,
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">${escapeHtml(options.footer)}</p>`,
    '</div></div></div>',
  ].join('');
}

function composeDownAlert(
  incident: IncidentDocument,
  serviceName: string,
): ComposedEmail {
  const serviceId = String(incident.service);
  const reason = incident.failureReason || 'Service is unreachable';
  const errorType = incident.errorType ?? 'unknown';
  const detectedAt = formatUtc(incident.startedAt);
  const link = appLink(`/services/${serviceId}`);
  const subject = `[CloudPulse] ${serviceName} is down`;
  const text = [
    `CloudPulse detected that ${serviceName} is down.`,
    '',
    `Reason: ${reason}`,
    `Failure type: ${errorType}`,
    `Detected at: ${detectedAt}`,
    '',
    `View service: ${link}`,
    `View incidents: ${appLink('/incidents')}`,
    '',
    'You are receiving this email because email alerts are enabled for your CloudPulse account.',
  ].join('\n');
  const html = emailShell({
    heading: 'Service down',
    accent: '#dc2626',
    intro: `${serviceName} is down. A new incident has been opened and will update as checks continue.`,
    rows: [
      ['Service', serviceName],
      ['Reason', reason],
      ['Failure type', errorType],
      ['Detected at', detectedAt],
    ],
    linkUrl: link,
    linkLabel: 'Open service',
    footer:
      'You are receiving this email because email alerts are enabled for your CloudPulse account. Update your preferences in Alert settings.',
  });
  return { subject, text, html };
}

function composeRecoveryAlert(
  incident: IncidentDocument,
  serviceName: string,
): ComposedEmail {
  const serviceId = String(incident.service);
  const resolvedAt = incident.resolvedAt ?? new Date();
  const duration = formatDuration(incident.durationSec ?? 0);
  const link = appLink(`/services/${serviceId}`);
  const subject = `[CloudPulse] ${serviceName} recovered`;
  const text = [
    `CloudPulse checks for ${serviceName} are succeeding again. The active incident has been resolved.`,
    '',
    `First failure: ${incident.failureReason}`,
    `Started at: ${formatUtc(incident.startedAt)}`,
    `Resolved at: ${formatUtc(resolvedAt)}`,
    `Duration: ${duration}`,
    `Failed checks during incident: ${incident.failureCount}`,
    '',
    `View service: ${link}`,
    `View incidents: ${appLink('/incidents')}`,
    '',
    'You are receiving this email because recovery emails are enabled for your CloudPulse account.',
  ].join('\n');
  const html = emailShell({
    heading: 'Service recovered',
    accent: '#059669',
    intro: `${serviceName} is responding normally again. The active incident has been resolved automatically.`,
    rows: [
      ['Service', serviceName],
      ['First failure', incident.failureReason],
      ['Started at', formatUtc(incident.startedAt)],
      ['Resolved at', formatUtc(resolvedAt)],
      ['Duration', duration],
      ['Failed checks', String(incident.failureCount)],
    ],
    linkUrl: link,
    linkLabel: 'Open service',
    footer:
      'You are receiving this email because recovery emails are enabled for your CloudPulse account. Update your preferences in Alert settings.',
  });
  return { subject, text, html };
}

function composeTestAlert(
  user: UserDocument,
  prefs: AlertPreferences,
  recipient: string,
  sentAt: Date,
): ComposedEmail {
  const link = appLink('/settings/alerts');
  const subject = '[CloudPulse] Test alert';
  const preferencesSummary = `Email alerts ${prefs.emailEnabled ? 'on' : 'off'} · Down alerts ${
    prefs.notifyOnDown ? 'on' : 'off'
  } · Recovery alerts ${prefs.notifyOnRecovery ? 'on' : 'off'}`;
  const text = [
    `Hi ${user.name},`,
    '',
    'This is a test alert from CloudPulse. If you received it, outbound email delivery is working.',
    '',
    `Delivery address: ${recipient}`,
    `Account email: ${user.email}`,
    `Sent at: ${formatUtc(sentAt)}`,
    `Current preferences: ${preferencesSummary}`,
    '',
    `Manage alerts: ${link}`,
    '',
    'Test alerts are recorded in your alert delivery log just like real incident emails.',
  ].join('\n');
  const html = emailShell({
    heading: 'Test alert',
    accent: '#0d9488',
    intro: `Hi ${user.name}, this is a test alert from CloudPulse. If you received it, outbound email delivery is working.`,
    rows: [
      ['Delivery address', recipient],
      ['Account email', user.email],
      ['Sent at', formatUtc(sentAt)],
      ['Preferences', preferencesSummary],
    ],
    linkUrl: link,
    linkLabel: 'Manage alert settings',
    footer: 'Test alerts are recorded in your alert delivery log just like real incident emails.',
  });
  return { subject, text, html };
}

interface DeliverAlertInput {
  ownerId: string;
  serviceId: string | null;
  incidentId: string | null;
  type: AlertType;
  recipient: string;
  composed: ComposedEmail;
  dedupeKey: string | null;
  sender?: EmailSender;
}

/**
 * Records the alert intent, hands it to the email provider, then persists the real outcome
 * (`sent`, `failed` or `skipped`). A unique partial index on `dedupeKey` makes incident alerts
 * idempotent: a duplicate delivery attempt returns null without sending another email.
 */
async function deliverAlert(input: DeliverAlertInput): Promise<AlertDto | null> {
  const sender = input.sender ?? getEmailSender();
  const message: EmailMessage = {
    to: input.recipient,
    subject: input.composed.subject,
    text: input.composed.text,
    html: input.composed.html,
  };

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
      // Reserved as failed until the provider reports the real outcome, so an interrupted
      // delivery never leaves behind a record that falsely claims success.
      status: 'failed',
      provider: sender.provider,
      detail: PENDING_DELIVERY_DETAIL,
      sentAt: null,
      dedupeKey: input.dedupeKey,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) return null;
    throw error;
  }

  let result: EmailDeliveryResult;
  try {
    result = await sender.send(message);
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : 'unknown', alertId: String(alert._id) },
      'Unexpected alert delivery error',
    );
    result = {
      status: 'failed',
      provider: sender.provider,
      detail: 'Alert delivery failed unexpectedly.',
    };
  }

  alert.status = result.status;
  alert.provider = result.provider;
  alert.detail = result.detail;
  alert.sentAt = result.status === 'sent' ? new Date() : null;
  await alert.save();
  return toAlertDto(alert);
}

/**
 * Evaluates the owner's preferences and records + delivers an incident email.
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

  const composed =
    type === 'down' ? composeDownAlert(incident, serviceName) : composeRecoveryAlert(incident, serviceName);

  return deliverAlert({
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
 * Delivers the "service is down" email for a freshly opened incident.
 * Never throws: alert delivery must not affect check processing or incident recording.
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
 * Delivers the "service recovered" email when a failed service passes a check again.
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

/** Records and attempts a test email for the authenticated user, independent of event toggles. */
export async function sendTestAlert(userId: string): Promise<AlertDto> {
  const user = await UserModel.findById(userId);
  if (!user) {
    throw new AppError(404, 'User not found', 'USER_NOT_FOUND');
  }
  const prefs = readPreferences(user);
  const recipient = recipientFor(user, prefs);
  const composed = composeTestAlert(user, prefs, recipient, new Date());

  const alert = await deliverAlert({
    ownerId: String(user._id),
    serviceId: null,
    incidentId: null,
    type: 'test',
    recipient,
    composed,
    dedupeKey: null,
  });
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
