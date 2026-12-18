import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * Idempotency ledger for Vercel schedule dispatches. The platform may deliver the same
 * scheduled occurrence more than once; the unique (schedule, executionId) pair lets the
 * handler skip duplicate deliveries of an occurrence it has already started.
 */
const scheduleRunSchema = new Schema(
  {
    schedule: { type: String, required: true },
    executionId: { type: String, required: true },
    scheduledAt: { type: Date, default: null },
    status: { type: String, enum: ['running', 'completed', 'failed'], required: true, default: 'running' },
    summary: { type: Schema.Types.Mixed, default: null },
    errorCode: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

scheduleRunSchema.index({ schedule: 1, executionId: 1 }, { unique: true });
// Keep the idempotency ledger bounded; schedule executions older than 7 days are irrelevant.
scheduleRunSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export type ScheduleRun = InferSchemaType<typeof scheduleRunSchema>;

export const ScheduleRunModel = model<ScheduleRun>('ScheduleRun', scheduleRunSchema);
