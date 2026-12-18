import { Types, type QueryFilter } from 'mongoose';
import { AppError } from '../../middleware/errorHandler.js';
import { ServiceModel, toServiceDto, type Service, type ServiceDocument, type ServiceDto } from '../services/service.model.js';
import { recordFailureForService, resolveActiveIncidentForService } from '../incidents/incident.service.js';
import { IncidentModel, toIncidentDto, type IncidentDocument, type IncidentDto } from '../incidents/incident.model.js';
import { notifyIncidentDown, notifyIncidentRecovered } from '../alerts/alerts.service.js';
import { AlertModel } from '../alerts/alert.model.js';
import { CheckResultModel, toCheckResultDto, type CheckResult, type CheckResultDto } from './check.model.js';
import { checkUrl, type CheckOutcome, type CheckTrigger } from './checker.js';
import type { ListChecksQuery } from './check.validators.js';
import type { PaginationMeta } from '../services/service.service.js';
import { rangeStart } from '../../utils/timeWindow.js';

export interface CheckRunResult {
  service: ServiceDto;
  check: CheckResultDto;
  incidentOpened: IncidentDto | null;
  incidentResolved: IncidentDto | null;
}

export interface PaginatedChecks {
  items: CheckResultDto[];
  pagination: PaginationMeta;
}

/** In-process guard so a scheduled and a manual check never race for the same service. */
const inFlightChecks = new Map<string, Promise<CheckRunResult | null>>();

function nextStatusFromOutcome(outcome: CheckOutcome): 'operational' | 'degraded' | 'down' {
  if (outcome.status === 'up') return 'operational';
  if (outcome.status === 'degraded') return 'degraded';
  return 'down';
}

function leaseMatches(service: { checkLeaseId?: string | null; checkLeaseUntil?: Date | null }, leaseId: string, at: Date): boolean {
  return (
    service.checkLeaseId === leaseId &&
    service.checkLeaseUntil instanceof Date &&
    service.checkLeaseUntil.getTime() > at.getTime()
  );
}

async function executeCheck(
  serviceId: string,
  trigger: CheckTrigger,
  leaseId?: string,
): Promise<CheckRunResult | null> {
  const service = await ServiceModel.findById(serviceId);
  if (!service) {
    if (trigger === 'manual') throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
    return null;
  }
  if (!service.monitoringEnabled) {
    if (trigger === 'manual') {
      throw new AppError(
        409,
        'Monitoring is paused for this service. Resume monitoring to run a check.',
        'SERVICE_PAUSED',
      );
    }
    return null;
  }
  // Scheduled checks must still own a live lease before starting an outbound probe.
  if (leaseId && !leaseMatches(service, leaseId, new Date())) {
    return null;
  }

  const outcome = await checkUrl(service.url, {
    timeoutMs: service.timeoutMs,
    slowThresholdMs: service.slowThresholdMs,
  });
  const finishedAt = new Date();

  // Reload the service because it may have been edited, paused, deleted or reclaimed while the probe ran.
  const fresh = await ServiceModel.findById(serviceId);
  if (!fresh) {
    if (trigger === 'manual') throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
    return null;
  }
  // If another worker reclaimed the expired lease while this probe ran, discard this stale result
  // before writing a check, incident or notification.
  if (leaseId && !leaseMatches(fresh, leaseId, finishedAt)) {
    return null;
  }

  const checkDoc = await CheckResultModel.create({
    service: service._id,
    owner: service.owner,
    timestamp: finishedAt,
    status: outcome.status,
    statusCode: outcome.statusCode,
    responseTimeMs: outcome.responseTimeMs,
    error: outcome.error,
    errorType: outcome.errorType,
    trigger,
  });

  const previousStatus = fresh.status;
  const stillEnabled = fresh.monitoringEnabled;
  const outcomeStatus = nextStatusFromOutcome(outcome);
  const nextStatus = stillEnabled ? outcomeStatus : 'paused';
  const consecutiveFailures =
    outcome.status === 'down' ? (fresh.consecutiveFailures ?? 0) + 1 : 0;
  const consecutiveSuccesses =
    outcome.status === 'down' ? 0 : (fresh.consecutiveSuccesses ?? 0) + 1;
  const nextCheckAt = stillEnabled
    ? new Date(finishedAt.getTime() + fresh.intervalSec * 1000)
    : null;

  let saved: ServiceDocument;
  let incidentOpened: IncidentDto | null = null;
  let incidentResolved: IncidentDto | null = null;
  let openedIncidentDoc: IncidentDocument | null = null;
  let resolvedIncidentDoc: IncidentDocument | null = null;

  if (leaseId) {
    // Scheduled completion is fenced by lease ownership and writes only check-derived fields,
    // preserving concurrent metadata edits (e.g. rename). Finalize the service and release the
    // lease BEFORE any incident side effects so a stale worker cannot leave incident writes behind.
    const updated = await ServiceModel.findOneAndUpdate(
      {
        _id: serviceId,
        checkLeaseId: leaseId,
        checkLeaseUntil: { $gt: new Date() },
      } as QueryFilter<Service>,
      {
        $set: {
          status: nextStatus,
          lastCheckAt: finishedAt,
          lastStatusCode: outcome.statusCode,
          lastResponseTimeMs: outcome.responseTimeMs,
          lastError: outcome.error,
          lastErrorType: outcome.errorType,
          consecutiveFailures,
          consecutiveSuccesses,
          nextCheckAt,
          checkLeaseId: null,
          checkLeaseUntil: null,
          ...(nextStatus !== previousStatus ? { lastStatusChangeAt: finishedAt } : {}),
        },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      await checkDoc.deleteOne();
      return null;
    }
    saved = updated;

    if (stillEnabled) {
      if (outcome.status === 'down') {
        const { incident, opened } = await recordFailureForService({
          serviceId,
          ownerId: String(fresh.owner),
          failedAt: finishedAt,
          error: outcome.error ?? 'Service is unreachable',
          errorType: outcome.errorType,
        });
        await ServiceModel.updateOne({ _id: serviceId }, { $set: { activeIncident: incident._id } });
        saved.activeIncident = incident._id;
        if (opened) {
          incidentOpened = toIncidentDto(incident, saved.name);
          openedIncidentDoc = incident;
        }
      } else {
        const resolved = await resolveActiveIncidentForService(serviceId, finishedAt);
        await ServiceModel.updateOne({ _id: serviceId }, { $set: { activeIncident: null } });
        saved.activeIncident = null;
        if (resolved) {
          incidentResolved = toIncidentDto(resolved, saved.name);
          resolvedIncidentDoc = resolved;
        }
      }
    }
  } else {
    // Manual checks are not lease-fenced. save() only writes modified paths, so concurrent
    // metadata edits (e.g. rename) are preserved.
    if (stillEnabled) {
      if (outcome.status === 'down') {
        const { incident, opened } = await recordFailureForService({
          serviceId,
          ownerId: String(fresh.owner),
          failedAt: finishedAt,
          error: outcome.error ?? 'Service is unreachable',
          errorType: outcome.errorType,
        });
        fresh.activeIncident = incident._id;
        if (opened) {
          incidentOpened = toIncidentDto(incident, fresh.name);
          openedIncidentDoc = incident;
        }
      } else {
        const resolved = await resolveActiveIncidentForService(serviceId, finishedAt);
        fresh.activeIncident = null;
        if (resolved) {
          incidentResolved = toIncidentDto(resolved, fresh.name);
          resolvedIncidentDoc = resolved;
        }
      }
      fresh.status = outcomeStatus;
    } else {
      // Paused while the probe was in flight: keep the recorded result, stay paused.
      fresh.status = 'paused';
    }

    fresh.lastCheckAt = finishedAt;
    fresh.lastStatusCode = outcome.statusCode;
    fresh.lastResponseTimeMs = outcome.responseTimeMs;
    fresh.lastError = outcome.error;
    fresh.lastErrorType = outcome.errorType;
    fresh.consecutiveFailures = consecutiveFailures;
    fresh.consecutiveSuccesses = consecutiveSuccesses;
    if (fresh.status !== previousStatus) fresh.lastStatusChangeAt = finishedAt;
    fresh.nextCheckAt = nextCheckAt;
    await fresh.save();
    saved = fresh;
  }

  // Alert delivery is best-effort and recorded with its real outcome; failures here never
  // propagate into check processing. Down alerts fire only when a new incident opens and
  // recovery alerts only when checks resolve an incident automatically.
  if (openedIncidentDoc) {
    await notifyIncidentDown(openedIncidentDoc, saved.name);
  }
  if (resolvedIncidentDoc) {
    await notifyIncidentRecovered(resolvedIncidentDoc, saved.name);
  }

  return {
    service: toServiceDto(saved),
    check: toCheckResultDto(checkDoc, saved.name),
    incidentOpened,
    incidentResolved,
  };
}

/**
 * Runs a check for a service with in-process deduplication: if a check for the same service is
 * already running, the caller receives that same promise instead of starting a parallel probe.
 */
export function runServiceCheck(
  serviceId: string,
  trigger: CheckTrigger,
  leaseId?: string,
): Promise<CheckRunResult | null> {
  // Scheduled checks are fenced by their lease id so a reclaimed lease can run a fresh probe
  // while the stale probe's result is discarded. Manual checks dedupe with each other.
  const key = leaseId ? `lease:${leaseId}:${serviceId}` : `${trigger}:${serviceId}`;
  const existing = inFlightChecks.get(key);
  if (existing) return existing;

  const run = executeCheck(serviceId, trigger, leaseId).finally(() => {
    inFlightChecks.delete(key);
  });
  inFlightChecks.set(key, run);
  return run;
}

/** Manual check wrapper that guarantees a non-null result (throws when the service is gone). */
export async function runManualCheck(serviceId: string): Promise<CheckRunResult> {
  const result = await runServiceCheck(serviceId, 'manual');
  if (!result) throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  return result;
}

/** Scheduler entry point: silently skips services that vanished, were paused or lost their lease. */
export function runScheduledCheck(
  serviceId: string,
  leaseId?: string,
): Promise<CheckRunResult | null> {
  return runServiceCheck(serviceId, 'scheduled', leaseId);
}

export interface CheckListScope {
  ownerId: string;
  /** When set, restricts results to one service (ownership already verified by the caller). */
  serviceId?: string;
}

export async function listChecks(scope: CheckListScope, query: ListChecksQuery): Promise<PaginatedChecks> {
  const filter: QueryFilter<CheckResult> = { owner: new Types.ObjectId(scope.ownerId) };
  const serviceFilter = scope.serviceId ?? query.serviceId;
  if (serviceFilter) filter.service = new Types.ObjectId(serviceFilter);
  if (query.status) filter.status = query.status;

  if (query.range) {
    filter.timestamp = { $gte: rangeStart(query.range) };
  }

  const skip = (query.page - 1) * query.limit;
  const [documents, total] = await Promise.all([
    CheckResultModel.find(filter).sort({ timestamp: -1, _id: -1 }).skip(skip).limit(query.limit),
    CheckResultModel.countDocuments(filter),
  ]);

  const serviceIds = [...new Set(documents.map((doc) => String(doc.service)))];
  const services = serviceIds.length
    ? await ServiceModel.find({ _id: { $in: serviceIds }, owner: scope.ownerId }).select('name').lean()
    : [];
  const nameById = new Map(services.map((service) => [String(service._id), service.name]));

  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  return {
    items: documents.map((doc) => toCheckResultDto(doc, nameById.get(String(doc.service)) ?? null)),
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

/**
 * Removes all monitoring data for a service (used by the service deletion cascade):
 * check history, incidents and alert delivery records.
 */
export async function deleteMonitoringDataForService(serviceId: string): Promise<void> {
  await Promise.all([
    CheckResultModel.deleteMany({ service: serviceId }),
    IncidentModel.deleteMany({ service: serviceId }),
    AlertModel.deleteMany({ service: serviceId }),
  ]);
}
