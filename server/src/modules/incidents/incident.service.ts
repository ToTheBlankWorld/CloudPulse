import { Types, type QueryFilter } from 'mongoose';
import { AppError } from '../../middleware/errorHandler.js';
import { ServiceModel } from '../services/service.model.js';
import { rangeStart } from '../../utils/timeWindow.js';
import type { PaginationMeta } from '../services/service.service.js';
import {
  IncidentModel,
  toIncidentDto,
  type Incident,
  type IncidentDocument,
  type IncidentDto,
} from './incident.model.js';
import type { ListIncidentsQuery } from './incident.validators.js';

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

export interface PaginatedIncidents {
  items: IncidentDto[];
  pagination: PaginationMeta;
}

async function serviceNameMap(ownerId: string, serviceIds: string[]): Promise<Map<string, string>> {
  if (serviceIds.length === 0) return new Map();
  const services = await ServiceModel.find({ _id: { $in: serviceIds }, owner: ownerId })
    .select('name')
    .lean();
  return new Map(services.map((service) => [String(service._id), service.name]));
}

function ownedFilter(ownerId: string, serviceId?: string | null): QueryFilter<Incident> {
  const filter: QueryFilter<Incident> = { owner: new Types.ObjectId(ownerId) };
  if (serviceId) filter.service = new Types.ObjectId(serviceId);
  return filter;
}

export async function listIncidents(
  ownerId: string,
  query: ListIncidentsQuery,
): Promise<PaginatedIncidents> {
  const filter = ownedFilter(ownerId, query.serviceId);
  if (query.status) filter.status = query.status;
  if (query.active) filter.active = query.active === 'true';
  if (query.range) {
    filter.startedAt = { $gte: rangeStart(query.range) };
  }

  const skip = (query.page - 1) * query.limit;
  const [documents, total] = await Promise.all([
    IncidentModel.find(filter).sort({ startedAt: -1, _id: -1 }).skip(skip).limit(query.limit),
    IncidentModel.countDocuments(filter),
  ]);

  const names = await serviceNameMap(ownerId, [
    ...new Set(documents.map((document) => String(document.service))),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  return {
    items: documents.map((document) =>
      toIncidentDto(document, names.get(String(document.service)) ?? null),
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

async function findOwnedIncidentOrThrow(ownerId: string, incidentId: string): Promise<IncidentDocument> {
  const incident = await IncidentModel.findOne({ _id: incidentId, owner: ownerId });
  if (!incident) {
    // 404 (not 403) so other users cannot probe which incident ids exist.
    throw new AppError(404, 'Incident not found', 'INCIDENT_NOT_FOUND');
  }
  return incident;
}

export async function getIncident(ownerId: string, incidentId: string): Promise<IncidentDto> {
  const incident = await findOwnedIncidentOrThrow(ownerId, incidentId);
  const names = await serviceNameMap(ownerId, [String(incident.service)]);
  return toIncidentDto(incident, names.get(String(incident.service)) ?? null);
}

export async function acknowledgeIncident(
  ownerId: string,
  userId: string,
  incidentId: string,
): Promise<IncidentDto> {
  const incident = await findOwnedIncidentOrThrow(ownerId, incidentId);
  if (!incident.active) {
    throw new AppError(409, 'This incident is already resolved', 'INCIDENT_RESOLVED');
  }
  // Acknowledging is idempotent: the first acknowledgement timestamp is preserved.
  if (incident.status !== 'acknowledged') {
    incident.status = 'acknowledged';
    incident.acknowledgedAt = new Date();
    incident.acknowledgedBy = new Types.ObjectId(userId);
    await incident.save();
  }
  const names = await serviceNameMap(ownerId, [String(incident.service)]);
  return toIncidentDto(incident, names.get(String(incident.service)) ?? null);
}

export async function resolveIncidentManually(
  ownerId: string,
  userId: string,
  incidentId: string,
): Promise<IncidentDto> {
  const incident = await findOwnedIncidentOrThrow(ownerId, incidentId);
  if (!incident.active) {
    throw new AppError(409, 'This incident is already resolved', 'INCIDENT_RESOLVED');
  }
  const resolvedAt = new Date();
  incident.active = false;
  incident.status = 'resolved';
  incident.resolvedAt = resolvedAt;
  incident.resolvedBy = new Types.ObjectId(userId);
  incident.durationSec = Math.max(
    0,
    Math.round((resolvedAt.getTime() - incident.startedAt.getTime()) / 1000),
  );
  await incident.save();
  // Detach from the service snapshot without touching its last-check status; if the next
  // check still fails, a fresh incident will be opened.
  await ServiceModel.updateOne(
    { _id: incident.service, owner: ownerId, activeIncident: incident._id },
    { $set: { activeIncident: null } },
  );
  const names = await serviceNameMap(ownerId, [String(incident.service)]);
  return toIncidentDto(incident, names.get(String(incident.service)) ?? null);
}
