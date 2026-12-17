import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';

export const ALERT_TYPES = ['down', 'recovery', 'test'] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_STATUSES = ['sent', 'failed', 'skipped'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_CHANNELS = ['email'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** Reason recorded on alerts that were never handed to an email provider. */
export const PENDING_DELIVERY_DETAIL = 'Delivery has not completed.';

const alertSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    service: { type: Schema.Types.ObjectId, ref: 'Service', default: null, index: true },
    incident: { type: Schema.Types.ObjectId, ref: 'Incident', default: null },

    type: { type: String, enum: ALERT_TYPES, required: true },
    channel: { type: String, enum: ALERT_CHANNELS, required: true, default: 'email' },
    recipient: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true },

    status: { type: String, enum: ALERT_STATUSES, required: true },
    provider: { type: String, required: true },
    detail: { type: String, default: null },
    sentAt: { type: Date, default: null },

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
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function refId(value: unknown): string | null {
  if (!value) return null;
  return String(value);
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
    sentAt: alert.sentAt ? alert.sentAt.toISOString() : null,
    createdAt: alert.createdAt.toISOString(),
    updatedAt: alert.updatedAt.toISOString(),
  };
}
