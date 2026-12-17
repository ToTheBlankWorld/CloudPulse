import { Types, type QueryFilter } from 'mongoose';
import { AppError } from '../../middleware/errorHandler.js';
import { ServiceModel, toServiceDto, type ServiceDto } from '../services/service.model.js';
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

async function executeCheck(serviceId: string, trigger: CheckTrigger): Promise<CheckRunResult | null> {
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

  const outcome = await checkUrl(service.url, {
    timeoutMs: service.timeoutMs,
    slowThresholdMs: service.slowThresholdMs,
  });
  const finishedAt = new Date();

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

  // Reload the service because it may have been edited, paused or deleted while the probe ran.
  const fresh = await ServiceModel.findById(serviceId);
  if (!fresh) {
    await checkDoc.deleteOne();
    if (trigger === 'manual') throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
    return null;
  }

  const previousStatus = fresh.status;
  const stillEnabled = fresh.monitoringEnabled;
  const outcomeStatus = nextStatusFromOutcome(outcome);

  let incidentOpened: IncidentDto | null = null;
  let incidentResolved: IncidentDto | null = null;
  let openedIncidentDoc: IncidentDocument | null = null;
  let resolvedIncidentDoc: IncidentDocument | null = null;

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

  if (outcome.status === 'down') {
    fresh.consecutiveFailures = (fresh.consecutiveFailures ?? 0) + 1;
    fresh.consecutiveSuccesses = 0;
  } else {
    fresh.consecutiveSuccesses = (fresh.consecutiveSuccesses ?? 0) + 1;
    fresh.consecutiveFailures = 0;
  }

  if (fresh.status !== previousStatus) {
    fresh.lastStatusChangeAt = finishedAt;
  }

  fresh.nextCheckAt = stillEnabled
    ? new Date(finishedAt.getTime() + fresh.intervalSec * 1000)
    : null;

  // save() only writes modified paths, so concurrent metadata edits (e.g. rename) are preserved.
  await fresh.save();

  // Alert delivery is best-effort and recorded with its real outcome; failures here never
  // propagate into check processing. Down alerts fire only when a new incident opens and
  // recovery alerts only when checks resolve an incident automatically.
  if (openedIncidentDoc) {
    await notifyIncidentDown(openedIncidentDoc, fresh.name);
  }
  if (resolvedIncidentDoc) {
    await notifyIncidentRecovered(resolvedIncidentDoc, fresh.name);
  }

  return {
    service: toServiceDto(fresh),
    check: toCheckResultDto(checkDoc, fresh.name),
    incidentOpened,
    incidentResolved,
  };
}

/**
 * Runs a check for a service with in-process deduplication: if a check for the same service is
 * already running, the caller receives that same promise instead of starting a parallel probe.
 */
export function runServiceCheck(serviceId: string, trigger: CheckTrigger): Promise<CheckRunResult | null> {
  const existing = inFlightChecks.get(serviceId);
  if (existing) return existing;

  const run = executeCheck(serviceId, trigger).finally(() => {
    inFlightChecks.delete(serviceId);
  });
  inFlightChecks.set(serviceId, run);
  return run;
}

/** Manual check wrapper that guarantees a non-null result (throws when the service is gone). */
export async function runManualCheck(serviceId: string): Promise<CheckRunResult> {
  const result = await runServiceCheck(serviceId, 'manual');
  if (!result) throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  return result;
}

/** Scheduler entry point: silently skips services that vanished or were paused after being claimed. */
export function runScheduledCheck(serviceId: string): Promise<CheckRunResult | null> {
  return runServiceCheck(serviceId, 'scheduled');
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
