import { Types } from 'mongoose';
import { IncidentModel, type IncidentDocument } from './incident.model.js';

export interface FailureRecordInput {
  serviceId: string;
  ownerId: string;
  failedAt: Date;
  error: string;
  errorType: string | null;
}

export interface FailureRecordResult {
  incident: IncidentDocument;
  /** True when this call opened a brand new incident. */
  opened: boolean;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

/**
 * Records a failed check against the service's active incident.
 * - If an active incident exists, its failure count is incremented and the latest error updated
 *   (status/acknowledgement is preserved).
 * - Otherwise a new incident is opened.
 * The partial unique index on `{ service }` for `active: true` guarantees that two concurrent
 * failures can never open two active incidents for the same service.
 */
export async function recordFailureForService(input: FailureRecordInput): Promise<FailureRecordResult> {
  const serviceId = new Types.ObjectId(input.serviceId);
  const ownerId = new Types.ObjectId(input.ownerId);
  const activeFilter = { service: serviceId, active: true };

  const existing = await IncidentModel.exists(activeFilter);

  const upsert = () =>
    IncidentModel.findOneAndUpdate(
      activeFilter,
      {
        $setOnInsert: {
          owner: ownerId,
          service: serviceId,
          status: 'open',
          active: true,
          startedAt: input.failedAt,
          failureReason: input.error,
          acknowledgedAt: null,
          acknowledgedBy: null,
          resolvedAt: null,
          resolvedBy: null,
          durationSec: null,
        },
        $set: {
          lastError: input.error,
          lastFailedAt: input.failedAt,
          errorType: input.errorType,
        },
        $inc: { failureCount: 1 },
      },
      { upsert: true, returnDocument: 'after', runValidators: true },
    );

  try {
    const incident = await upsert();
    return { incident: incident!, opened: !existing };
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    // A concurrent check opened the incident first; attach this failure to it.
    const incident = await IncidentModel.findOneAndUpdate(
      activeFilter,
      {
        $set: { lastError: input.error, lastFailedAt: input.failedAt, errorType: input.errorType },
        $inc: { failureCount: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    );
    if (!incident) throw error;
    return { incident, opened: false };
  }
}

/**
 * Resolves the service's active incident once checks succeed again.
 * Returns the resolved incident (with the final duration recorded) or null if none was active.
 */
export async function resolveActiveIncidentForService(
  serviceId: string,
  resolvedAt: Date,
): Promise<IncidentDocument | null> {
  const incident = await IncidentModel.findOne({ service: serviceId, active: true });
  if (!incident) return null;

  incident.active = false;
  incident.status = 'resolved';
  incident.resolvedAt = resolvedAt;
  incident.durationSec = Math.max(0, Math.round((resolvedAt.getTime() - incident.startedAt.getTime()) / 1000));
  // Automatic recovery is attributed to the system (null user).
  incident.resolvedBy = null;
  await incident.save();
  return incident;
}
