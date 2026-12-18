import { Types, type QueryFilter } from 'mongoose';
import { AppError } from '../../middleware/errorHandler.js';
import { escapeRegex, validateTargetUrlSync } from '../monitoring/ssrf.js';
import { deleteMonitoringDataForService } from '../monitoring/check.service.js';
import {
  ServiceModel,
  toServiceDto,
  type Service,
  type ServiceDocument,
  type ServiceDto,
} from './service.model.js';
import type {
  CreateServiceInput,
  ListServicesQuery,
  UpdateServiceInput,
} from './service.validators.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface PaginatedServices {
  items: ServiceDto[];
  pagination: PaginationMeta;
}

async function findOwnedOrThrow(ownerId: string, serviceId: string): Promise<ServiceDocument> {
  const service = await ServiceModel.findOne({ _id: serviceId, owner: ownerId });
  if (!service) {
    // 404 (not 403) so other users cannot probe which service ids exist.
    throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  }
  return service;
}

export async function createService(ownerId: string, input: CreateServiceInput): Promise<ServiceDto> {
  const normalizedUrl = validateTargetUrlSync(input.url).toString();
  const hostname = new URL(normalizedUrl).hostname.toLowerCase();
  const enabled = input.monitoringEnabled;
  const now = new Date();

  const service = await ServiceModel.create({
    owner: new Types.ObjectId(ownerId),
    name: input.name,
    url: normalizedUrl,
    hostname,
    intervalSec: input.intervalSec,
    timeoutMs: input.timeoutMs,
    slowThresholdMs: input.slowThresholdMs,
    monitoringEnabled: enabled,
    status: enabled ? 'unknown' : 'paused',
    // Due immediately: the scheduler picks it up on its next tick.
    nextCheckAt: enabled ? now : null,
  });

  return toServiceDto(service);
}

export async function listServices(
  ownerId: string,
  query: ListServicesQuery,
): Promise<PaginatedServices> {
  const filter: QueryFilter<Service> = { owner: new Types.ObjectId(ownerId) };

  if (query.status) filter.status = query.status;
  if (query.enabled) filter.monitoringEnabled = query.enabled === 'true';
  if (query.search) {
    const pattern = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: pattern }, { url: pattern }];
  }

  const direction: 1 | -1 = query.order === 'asc' ? 1 : -1;
  const sort: Record<string, 1 | -1> = { [query.sort]: direction, _id: direction };
  const skip = (query.page - 1) * query.limit;

  const [documents, total] = await Promise.all([
    ServiceModel.find(filter).sort(sort).skip(skip).limit(query.limit),
    ServiceModel.countDocuments(filter),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  return {
    items: documents.map(toServiceDto),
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

export async function getService(ownerId: string, serviceId: string): Promise<ServiceDto> {
  const service = await findOwnedOrThrow(ownerId, serviceId);
  return toServiceDto(service);
}

export async function updateService(
  ownerId: string,
  serviceId: string,
  input: UpdateServiceInput,
): Promise<ServiceDto> {
  const service = await findOwnedOrThrow(ownerId, serviceId);
  const now = new Date();
  let scheduleSoon = false;
  let resetSnapshot = false;

  if (input.url !== undefined) {
    const normalizedUrl = validateTargetUrlSync(input.url).toString();
    if (normalizedUrl !== service.url) {
      service.url = normalizedUrl;
      service.hostname = new URL(normalizedUrl).hostname.toLowerCase();
      resetSnapshot = true;
      scheduleSoon = true;
    }
  }
  if (input.name !== undefined && input.name !== service.name) {
    service.name = input.name;
  }
  if (input.intervalSec !== undefined && input.intervalSec !== service.intervalSec) {
    service.intervalSec = input.intervalSec;
    scheduleSoon = true;
  }
  if (input.timeoutMs !== undefined) service.timeoutMs = input.timeoutMs;
  if (input.slowThresholdMs !== undefined) service.slowThresholdMs = input.slowThresholdMs;

  if (resetSnapshot) {
    service.lastCheckAt = null;
    service.lastStatusCode = null;
    service.lastResponseTimeMs = null;
    service.lastError = null;
    service.lastErrorType = null;
    service.consecutiveFailures = 0;
    service.consecutiveSuccesses = 0;
    service.lastStatusChangeAt = null;
    service.status = service.monitoringEnabled ? 'unknown' : 'paused';
  }

  if (input.monitoringEnabled !== undefined && input.monitoringEnabled !== service.monitoringEnabled) {
    service.monitoringEnabled = input.monitoringEnabled;
    if (input.monitoringEnabled) {
      // Re-enabling starts a fresh observation window; the next tick checks immediately.
      service.status = 'unknown';
      service.consecutiveFailures = 0;
      service.consecutiveSuccesses = 0;
      service.lastError = null;
      service.lastErrorType = null;
      service.nextCheckAt = now;
      service.checkLeaseId = null;
      service.checkLeaseUntil = null;
    } else {
      service.status = 'paused';
      service.nextCheckAt = null;
      service.checkLeaseId = null;
      service.checkLeaseUntil = null;
    }
  } else if (!service.monitoringEnabled) {
    service.nextCheckAt = null;
    service.checkLeaseId = null;
    service.checkLeaseUntil = null;
  } else if (scheduleSoon) {
    service.nextCheckAt = now;
  }

  await service.save();
  return toServiceDto(service);
}

export async function deleteService(ownerId: string, serviceId: string): Promise<void> {
  const deleted = await ServiceModel.findOneAndDelete({ _id: serviceId, owner: ownerId });
  if (!deleted) {
    throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  }
  // Cascade: remove recorded checks and incidents owned by this service.
  await deleteMonitoringDataForService(serviceId);
}
