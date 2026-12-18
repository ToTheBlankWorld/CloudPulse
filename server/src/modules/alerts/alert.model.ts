import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';

export const ALERT_TYPES = ['down', 'recovery', 'test'] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_STATUSES = ['queued', 'accepted', 'delivered', 'failed', 'skipped'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_CHANNELS = ['email'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** Detail recorded while an alert is waiting in the persistent outbox. */
export const PENDING_DELIVERY_DETAIL = 'Alert is queued for AgentMail delivery.';

/** How long a worker owns a queued alert before another worker may reclaim it. */
export const ALERT_PROCESSING_LEASE_MS = 60_000;

const alertSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    service: { type: Schema.Types.ObjectId, ref: 'Service', default: null, index: true },
    incident: { type: Schema.Types.ObjectId, ref: 'Incident', default: null },

    type: { type: String, enum: ALERT_TYPES, required: true },
    channel: { type: String, enum: ALERT_CHANNELS, required: true, default: 'email' },
    recipient: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true },
    /** Rendered bodies persisted so the outbox can deliver after a restart. Not exposed in the API. */
    textBody: { type: String, default: '' },
    htmlBody: { type: String, default: '' },

    status: { type: String, enum: ALERT_STATUSES, required: true },
    provider: { type: String, required: true },
    detail: { type: String, default: null },
    errorCode: { type: String, default: null },
    attemptCount: { type: Number, default: 0 },
    providerMessageId: { type: String, default: null },
    providerThreadId: { type: String, default: null },
    /** When AgentMail accepted the message. Acceptance is not proof of inbox delivery. */
    acceptedAt: { type: Date, default: null },
    /** Reserved for provider delivery evidence (AgentMail webhook `message.delivered`). */
    deliveredAt: { type: Date, default: null },
    /** Worker lease for queued alerts; expired leases are reclaimed safely. */
    lockedUntil: { type: Date, default: null },
    /** Token identifying the worker that currently owns the lease. */
    lockId: { type: String, default: null },

    /**
     * Set for incident alerts (`<incidentId>:<type>`) and null for test alerts.
     * The unique partial index guarantees at most one down and one recovery alert per incident.
     */
    dedupeKey: { type: String, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// Delivery log per owner, newest first.
alertSchema.index({ owner: 1, createdAt: -1 });
alertSchema.index({ owner: 1, status: 1, createdAt: -1 });
// Outbox scans: queued alerts waiting for a worker or with an expired lease.
alertSchema.index({ status: 1, lockedUntil: 1, createdAt: 1 });
alertSchema.index(
  { dedupeKey: 1 },
  {
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: 'string' } },
    name: 'one_alert_per_incident_type',
  },
);

export type Alert = InferSchemaType<typeof alertSchema>;
export type AlertDocument = HydratedDocument<Alert>;

export const AlertModel = model<Alert>('Alert', alertSchema);

export interface AlertDto {
  id: string;
  serviceId: string | null;
  /** Resolved at read time; absent on creation responses. */
  serviceName?: string | null;
  incidentId: string | null;
  type: AlertType;
  channel: AlertChannel;
  recipient: string;
  subject: string;
  status: AlertStatus;
  provider: string;
  detail: string | null;
  errorCode: string | null;
  attemptCount: number;
  providerMessageId: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function refId(value: unknown): string | null {
  if (!value) return null;
  return String(value);
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function toAlertDto(alert: AlertDocument, serviceName?: string | null): AlertDto {
  const serviceRef = alert.service as Types.ObjectId | string | null | undefined;
  return {
    id: String(alert._id),
    serviceId: refId(serviceRef),
    ...(serviceName !== undefined ? { serviceName } : {}),
    incidentId: refId(alert.incident as Types.ObjectId | string | null | undefined),
    type: alert.type as AlertType,
    channel: alert.channel as AlertChannel,
    recipient: alert.recipient,
    subject: alert.subject,
    status: alert.status as AlertStatus,
    provider: alert.provider,
    detail: alert.detail ?? null,
    errorCode: alert.errorCode ?? null,
    attemptCount: alert.attemptCount ?? 0,
    providerMessageId: alert.providerMessageId ?? null,
    acceptedAt: iso(alert.acceptedAt),
    deliveredAt: iso(alert.deliveredAt),
    createdAt: alert.createdAt.toISOString(),
    updatedAt: alert.updatedAt.toISOString(),
  };
}
