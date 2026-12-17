import { Types, type PipelineStage } from 'mongoose';
import { AppError } from '../../middleware/errorHandler.js';
import { CheckResultModel } from '../monitoring/check.model.js';
import { IncidentModel } from '../incidents/incident.model.js';
import { ServiceModel, type ServiceStatus } from '../services/service.model.js';
import { resolveWindow, type AnalyticsRange, type TimeWindow } from '../../utils/timeWindow.js';
import type { AnalyticsQuery } from './analytics.validators.js';

export interface CheckStatsDto {
  total: number;
  up: number;
  degraded: number;
  down: number;
  /** (up + degraded) / total * 100; null when there are no checks in the window. */
  availabilityPct: number | null;
  /** Mean response time over reachable checks (up + degraded); null when none are reachable. */
  avgResponseMs: number | null;
}

export interface AnalyticsOverviewDto {
  range: AnalyticsRange;
  from: string;
  to: string;
  services: {
    total: number;
    enabled: number;
    paused: number;
    byStatus: Record<ServiceStatus, number>;
  };
  checks: CheckStatsDto;
  incidents: {
    active: number;
    openedInRange: number;
    resolvedInRange: number;
    avgResolutionSec: number | null;
  };
}

export interface TrendPointDto extends CheckStatsDto {
  bucketStart: string;
}

export interface AnalyticsTrendsDto {
  range: AnalyticsRange;
  granularity: 'hour' | 'day';
  from: string;
  to: string;
  points: TrendPointDto[];
}

export interface ServiceAnalyticsItemDto {
  serviceId: string;
  name: string;
  url: string;
  status: ServiceStatus;
  monitoringEnabled: boolean;
  intervalSec: number;
  lastCheckAt: string | null;
  checks: CheckStatsDto;
}

export interface AnalyticsServicesDto {
  range: AnalyticsRange;
  from: string;
  to: string;
  items: ServiceAnalyticsItemDto[];
}

interface GroupedCheckRow {
  _id: Types.ObjectId | Date | null;
  total: number;
  up: number;
  degraded: number;
  down: number;
  avgResponseMs: number | null;
}

const EMPTY_CHECKS: CheckStatsDto = {
  total: 0,
  up: 0,
  degraded: 0,
  down: 0,
  availabilityPct: null,
  avgResponseMs: null,
};

function toAvailability(up: number, degraded: number, total: number): number | null {
  if (total === 0) return null;
  return Math.round(((up + degraded) / total) * 10000) / 100;
}

function toAvgMs(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round(value);
}

function toCheckStats(row: Partial<GroupedCheckRow> | undefined): CheckStatsDto {
  if (!row) return { ...EMPTY_CHECKS };
  const up = row.up ?? 0;
  const degraded = row.degraded ?? 0;
  const down = row.down ?? 0;
  const total = row.total ?? up + degraded + down;
  return {
    total,
    up,
    degraded,
    down,
    availabilityPct: toAvailability(up, degraded, total),
    avgResponseMs: toAvgMs(row.avgResponseMs),
  };
}

/** Aggregation grouping shared by overview, services and trends (translates to bucket/owner/service). */
function statsGroupStage(idExpression: unknown): PipelineStage.Group {
  return {
    $group: {
      _id: idExpression,
      total: { $sum: 1 },
      up: { $sum: { $cond: [{ $eq: ['$status', 'up'] }, 1, 0] } },
      degraded: { $sum: { $cond: [{ $eq: ['$status', 'degraded'] }, 1, 0] } },
      down: { $sum: { $cond: [{ $eq: ['$status', 'down'] }, 1, 0] } },
      avgResponseMs: {
        $avg: {
          $cond: [{ $in: ['$status', ['up', 'degraded']] }, '$responseTimeMs', null],
        },
      },
    },
  };
}

async function resolveOwnedServiceId(
  ownerId: string,
  serviceId: string | undefined,
): Promise<Types.ObjectId | null> {
  if (!serviceId) return null;
  const owned = await ServiceModel.exists({ _id: serviceId, owner: ownerId });
  if (!owned) {
    throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  }
  return new Types.ObjectId(serviceId);
}

function checkMatch(ownerId: string, window: TimeWindow, serviceId: Types.ObjectId | null) {
  const match: Record<string, unknown> = {
    owner: new Types.ObjectId(ownerId),
    timestamp: { $gte: window.from, $lte: window.to },
  };
  if (serviceId) match.service = serviceId;
  return match;
}

function incidentScope(ownerId: string, serviceId: Types.ObjectId | null): Record<string, unknown> {
  const filter: Record<string, unknown> = { owner: new Types.ObjectId(ownerId) };
  if (serviceId) filter.service = serviceId;
  return filter;
}

export async function getOverview(ownerId: string, query: AnalyticsQuery): Promise<AnalyticsOverviewDto> {
  const now = new Date();
  const window = resolveWindow(query.range, now);
  const serviceId = await resolveOwnedServiceId(ownerId, query.serviceId);
  const owner = new Types.ObjectId(ownerId);

  const serviceFilter: Record<string, unknown> = { owner };
  if (serviceId) serviceFilter._id = serviceId;

  const [checkRows, services, activeIncidents, openedInRange, resolutionRows] = await Promise.all([
    CheckResultModel.aggregate<GroupedCheckRow>([
      { $match: checkMatch(ownerId, window, serviceId) },
      statsGroupStage(null),
    ]),
    ServiceModel.find(serviceFilter).select('status monitoringEnabled').lean(),
    IncidentModel.countDocuments({ ...incidentScope(ownerId, serviceId), active: true }),
    IncidentModel.countDocuments({
      ...incidentScope(ownerId, serviceId),
      startedAt: { $gte: window.from, $lte: window.to },
    }),
    IncidentModel.aggregate<{ _id: null; count: number; avgDurationSec: number | null }>([
      {
        $match: {
          ...incidentScope(ownerId, serviceId),
          resolvedAt: { $gte: window.from, $lte: window.to },
        },
      },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          avgDurationSec: { $avg: '$durationSec' },
        },
      },
    ]),
  ]);

  const byStatus: Record<ServiceStatus, number> = {
    unknown: 0,
    operational: 0,
    degraded: 0,
    down: 0,
    paused: 0,
  };
  for (const service of services) {
    byStatus[service.status as ServiceStatus] += 1;
  }

  const resolution = resolutionRows[0];
  return {
    range: query.range,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    services: {
      total: services.length,
      enabled: services.filter((service) => service.monitoringEnabled).length,
      paused: services.filter((service) => !service.monitoringEnabled).length,
      byStatus,
    },
    checks: toCheckStats(checkRows[0]),
    incidents: {
      active: activeIncidents,
      openedInRange,
      resolvedInRange: resolution?.count ?? 0,
      avgResolutionSec:
        resolution?.avgDurationSec === null || resolution?.avgDurationSec === undefined
          ? null
          : Math.round(resolution.avgDurationSec),
    },
  };
}

function truncateUtc(date: Date, unit: 'hour' | 'day'): Date {
  const copy = new Date(date.getTime());
  copy.setUTCMinutes(0, 0, 0);
  if (unit === 'day') copy.setUTCHours(0, 0, 0, 0);
  return copy;
}

function addUnits(date: Date, unit: 'hour' | 'day', amount: number): Date {
  const copy = new Date(date.getTime());
  if (unit === 'hour') copy.setUTCHours(copy.getUTCHours() + amount);
  else copy.setUTCDate(copy.getUTCDate() + amount);
  return copy;
}

export async function getTrends(ownerId: string, query: AnalyticsQuery): Promise<AnalyticsTrendsDto> {
  const now = new Date();
  const window = resolveWindow(query.range, now);
  const serviceId = await resolveOwnedServiceId(ownerId, query.serviceId);
  const granularity: 'hour' | 'day' = query.range === '24h' ? 'hour' : 'day';

  const rows = await CheckResultModel.aggregate<GroupedCheckRow>([
    { $match: checkMatch(ownerId, window, serviceId) },
    statsGroupStage({
      $dateTrunc: { date: '$timestamp', unit: granularity, timezone: 'UTC' },
    }),
  ]);

  const byBucket = new Map<string, GroupedCheckRow>();
  for (const row of rows) {
    if (!row._id) continue;
    byBucket.set(new Date(row._id as Date).toISOString(), row);
  }

  // Emit every bucket in the window so gaps are explicit `null` values rather than fake zeros.
  const points: TrendPointDto[] = [];
  const firstBucket = truncateUtc(window.from, granularity);
  const lastBucket = truncateUtc(window.to, granularity);
  for (
    let cursor = firstBucket;
    cursor.getTime() <= lastBucket.getTime() && points.length < 1000;
    cursor = addUnits(cursor, granularity, 1)
  ) {
    const key = cursor.toISOString();
    const stats = toCheckStats(byBucket.get(key));
    points.push({ bucketStart: key, ...stats });
  }

  return {
    range: query.range,
    granularity,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    points,
  };
}

interface ServiceCheckRow {
  _id: Types.ObjectId;
  total: number;
  up: number;
  degraded: number;
  down: number;
  avgResponseMs: number | null;
}

export async function getServiceBreakdown(
  ownerId: string,
  query: AnalyticsQuery,
): Promise<AnalyticsServicesDto> {
  const now = new Date();
  const window = resolveWindow(query.range, now);
  const serviceId = await resolveOwnedServiceId(ownerId, query.serviceId);
  const owner = new Types.ObjectId(ownerId);

  const serviceFilter: Record<string, unknown> = { owner };
  if (serviceId) serviceFilter._id = serviceId;

  const services = await ServiceModel.find(serviceFilter)
    .select('name url status monitoringEnabled intervalSec lastCheckAt')
    .sort({ name: 1, _id: 1 })
    .lean();

  if (services.length === 0) {
    return {
      range: query.range,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      items: [],
    };
  }

  const serviceIds = services.map((service) => service._id);
  const rows = await CheckResultModel.aggregate<ServiceCheckRow>([
    {
      $match: {
        owner,
        service: { $in: serviceIds },
        timestamp: { $gte: window.from, $lte: window.to },
      },
    },
    statsGroupStage('$service'),
  ]);
  const byService = new Map(rows.map((row) => [String(row._id), row]));

  const items: ServiceAnalyticsItemDto[] = services.map((service) => ({
    serviceId: String(service._id),
    name: service.name,
    url: service.url,
    status: service.status as ServiceStatus,
    monitoringEnabled: service.monitoringEnabled,
    intervalSec: service.intervalSec,
    lastCheckAt: service.lastCheckAt ? service.lastCheckAt.toISOString() : null,
    checks: toCheckStats(byService.get(String(service._id))),
  }));

  return {
    range: query.range,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    items,
  };
}
