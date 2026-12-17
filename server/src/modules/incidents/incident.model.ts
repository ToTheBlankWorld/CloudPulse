import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';

export const INCIDENT_STATUSES = ['open', 'acknowledged', 'resolved'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

const incidentSchema = new Schema(
  {
    service: { type: Schema.Types.ObjectId, ref: 'Service', required: true, index: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },

    status: { type: String, enum: INCIDENT_STATUSES, required: true, default: 'open' },
    /** True only while the incident is open or acknowledged; drives deduplication. */
    active: { type: Boolean, required: true, default: true },

    startedAt: { type: Date, required: true },
    acknowledgedAt: { type: Date, default: null },
    acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    durationSec: { type: Number, default: null },

    failureReason: { type: String, required: true },
    errorType: { type: String, default: null },
    lastError: { type: String, default: null },
    lastFailedAt: { type: Date, required: true },
    failureCount: { type: Number, required: true, default: 1 },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// Incident history per owner and per service, newest first.
incidentSchema.index({ owner: 1, startedAt: -1 });
incidentSchema.index({ owner: 1, status: 1, startedAt: -1 });
incidentSchema.index({ service: 1, startedAt: -1 });
// At most one active (open or acknowledged) incident per service.
incidentSchema.index(
  { service: 1 },
  { unique: true, partialFilterExpression: { active: true }, name: 'one_active_incident_per_service' },
);

export type Incident = InferSchemaType<typeof incidentSchema>;
export type IncidentDocument = HydratedDocument<Incident>;

export const IncidentModel = model<Incident>('Incident', incidentSchema);

export interface IncidentDto {
  id: string;
  serviceId: string;
  serviceName?: string | null;
  status: IncidentStatus;
  active: boolean;
  startedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  durationSec: number | null;
  failureReason: string;
  errorType: string | null;
  lastError: string | null;
  lastFailedAt: string;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function toIncidentDto(incident: IncidentDocument, serviceName?: string | null): IncidentDto {
  const serviceRef = incident.service as Types.ObjectId | string;
  return {
    id: String(incident._id),
    serviceId: String(serviceRef),
    ...(serviceName !== undefined ? { serviceName } : {}),
    status: incident.status as IncidentStatus,
    active: incident.active,
    startedAt: incident.startedAt.toISOString(),
    acknowledgedAt: iso(incident.acknowledgedAt),
    resolvedAt: iso(incident.resolvedAt),
    durationSec: incident.durationSec ?? null,
    failureReason: incident.failureReason,
    errorType: incident.errorType ?? null,
    lastError: incident.lastError ?? null,
    lastFailedAt: incident.lastFailedAt.toISOString(),
    failureCount: incident.failureCount,
    createdAt: incident.createdAt.toISOString(),
    updatedAt: incident.updatedAt.toISOString(),
  };
}
