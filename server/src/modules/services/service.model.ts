import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';

export const SERVICE_STATUSES = ['unknown', 'operational', 'degraded', 'down', 'paused'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

const serviceSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    url: { type: String, required: true, trim: true, maxlength: 2048 },
    hostname: { type: String, required: true, lowercase: true, trim: true },
    intervalSec: { type: Number, required: true, min: 1, max: 86400 },
    timeoutMs: { type: Number, required: true, min: 250, max: 30000, default: 10000 },
    slowThresholdMs: { type: Number, required: true, min: 200, max: 30000, default: 2000 },
    monitoringEnabled: { type: Boolean, required: true, default: true },

    status: {
      type: String,
      enum: SERVICE_STATUSES,
      required: true,
      default: 'unknown',
    },
    lastCheckAt: { type: Date, default: null },
    lastStatusCode: { type: Number, default: null },
    lastResponseTimeMs: { type: Number, default: null },
    lastError: { type: String, default: null },
    lastErrorType: { type: String, default: null },
    consecutiveFailures: { type: Number, default: 0 },
    consecutiveSuccesses: { type: Number, default: 0 },
    lastStatusChangeAt: { type: Date, default: null },
    nextCheckAt: { type: Date, default: null },
    /** Worker lease for scheduled checks; prevents overlapping serverless invocations probing once. */
    checkLeaseId: { type: String, default: null },
    checkLeaseUntil: { type: Date, default: null },
    activeIncident: { type: Schema.Types.ObjectId, ref: 'Incident', default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// Scheduler claim query: due/unleased or expired-lease enabled services ordered by nextCheckAt.
serviceSchema.index({ monitoringEnabled: 1, nextCheckAt: 1 });
serviceSchema.index({ monitoringEnabled: 1, checkLeaseUntil: 1 });
// Owner dashboards: most recent services first.
serviceSchema.index({ owner: 1, createdAt: -1 });
serviceSchema.index({ owner: 1, status: 1 });

export type Service = InferSchemaType<typeof serviceSchema>;
export type ServiceDocument = HydratedDocument<Service>;

export const ServiceModel = model<Service>('Service', serviceSchema);

export interface ServiceDto {
  id: string;
  name: string;
  url: string;
  hostname: string;
  intervalSec: number;
  timeoutMs: number;
  slowThresholdMs: number;
  monitoringEnabled: boolean;
  status: ServiceStatus;
  lastCheckAt: string | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
  lastError: string | null;
  lastErrorType: string | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastStatusChangeAt: string | null;
  nextCheckAt: string | null;
  activeIncidentId: string | null;
  createdAt: string;
  updatedAt: string;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function toServiceDto(service: ServiceDocument): ServiceDto {
  const activeIncident = service.activeIncident as Types.ObjectId | null | undefined;
  return {
    id: String(service._id),
    name: service.name,
    url: service.url,
    hostname: service.hostname,
    intervalSec: service.intervalSec,
    timeoutMs: service.timeoutMs,
    slowThresholdMs: service.slowThresholdMs,
    monitoringEnabled: service.monitoringEnabled,
    status: service.status as ServiceStatus,
    lastCheckAt: iso(service.lastCheckAt),
    lastStatusCode: service.lastStatusCode ?? null,
    lastResponseTimeMs: service.lastResponseTimeMs ?? null,
    lastError: service.lastError ?? null,
    lastErrorType: service.lastErrorType ?? null,
    consecutiveFailures: service.consecutiveFailures ?? 0,
    consecutiveSuccesses: service.consecutiveSuccesses ?? 0,
    lastStatusChangeAt: iso(service.lastStatusChangeAt),
    nextCheckAt: iso(service.nextCheckAt),
    activeIncidentId: activeIncident ? String(activeIncident) : null,
    createdAt: service.createdAt.toISOString(),
    updatedAt: service.updatedAt.toISOString(),
  };
}
