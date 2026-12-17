import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';
import { env } from '../../config/env.js';
import { CHECK_ERROR_TYPES, CHECK_STATUSES, CHECK_TRIGGERS } from './checker.js';
import type { CheckErrorType, CheckStatus, CheckTrigger } from './checker.js';

const checkResultSchema = new Schema(
  {
    service: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    timestamp: { type: Date, required: true },
    status: { type: String, enum: CHECK_STATUSES, required: true },
    statusCode: { type: Number, default: null },
    responseTimeMs: { type: Number, required: true, min: 0 },
    error: { type: String, default: null },
    errorType: { type: String, enum: [...CHECK_ERROR_TYPES, null], default: null },
    trigger: { type: String, enum: CHECK_TRIGGERS, required: true, default: 'scheduled' },
  },
  {
    timestamps: false,
    versionKey: false,
  },
);

// Per-service history (newest first) and the detail page's response-time charts.
checkResultSchema.index({ service: 1, timestamp: -1 });
// Owner-wide history + analytics aggregations in a time window.
checkResultSchema.index({ owner: 1, timestamp: -1 });
checkResultSchema.index({ service: 1, status: 1, timestamp: -1 });
// Automatic retention: MongoDB's TTL monitor removes documents older than CHECK_RETENTION_DAYS.
checkResultSchema.index(
  { timestamp: 1 },
  { expireAfterSeconds: env.monitor.checkRetentionDays * 24 * 60 * 60, name: 'check_retention_ttl' },
);

export type CheckResult = InferSchemaType<typeof checkResultSchema>;
export type CheckResultDocument = HydratedDocument<CheckResult>;

export const CheckResultModel = model<CheckResult>('CheckResult', checkResultSchema);

export interface CheckResultDto {
  id: string;
  serviceId: string;
  serviceName: string | null;
  timestamp: string;
  status: CheckStatus;
  statusCode: number | null;
  responseTimeMs: number;
  error: string | null;
  errorType: CheckErrorType | null;
  trigger: CheckTrigger;
}

export function toCheckResultDto(
  check: CheckResultDocument,
  serviceName: string | null = null,
): CheckResultDto {
  const serviceRef = check.service as Types.ObjectId | string;
  return {
    id: String(check._id),
    serviceId: String(serviceRef),
    serviceName,
    timestamp: check.timestamp.toISOString(),
    status: check.status as CheckStatus,
    statusCode: check.statusCode ?? null,
    responseTimeMs: check.responseTimeMs,
    error: check.error ?? null,
    errorType: (check.errorType ?? null) as CheckErrorType | null,
    trigger: check.trigger as CheckTrigger,
  };
}
