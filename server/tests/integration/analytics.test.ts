import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { CheckResultModel } from '../../src/modules/monitoring/check.model.js';
import { IncidentModel } from '../../src/modules/incidents/incident.model.js';
import { ServiceModel } from '../../src/modules/services/service.model.js';
import { TestSession, createAuthenticatedSession } from '../helpers.js';

const app = createApp();
const HOST = 'http://analytics-test.example.test';

interface CheckSeed {
  status: 'up' | 'degraded' | 'down';
  responseTimeMs: number;
  timestamp: Date;
  statusCode?: number | null;
  error?: string | null;
  errorType?: string | null;
}

interface OverviewResponse {
  overview: {
    range: string;
    from: string;
    to: string;
    services: {
      total: number;
      enabled: number;
      paused: number;
      byStatus: Record<string, number>;
    };
    checks: {
      total: number;
      up: number;
      degraded: number;
      down: number;
      availabilityPct: number | null;
      avgResponseMs: number | null;
    };
    incidents: {
      active: number;
      openedInRange: number;
      resolvedInRange: number;
      avgResolutionSec: number | null;
    };
  };
}

interface TrendPoint {
  bucketStart: string;
  total: number;
  up: number;
  degraded: number;
  down: number;
  availabilityPct: number | null;
  avgResponseMs: number | null;
}

interface TrendsResponse {
  trends: {
    range: string;
    granularity: 'hour' | 'day';
    from: string;
    to: string;
    points: TrendPoint[];
  };
}

interface ServicesAnalyticsResponse {
  services: {
    range: string;
    from: string;
    to: string;
    items: {
      serviceId: string;
      name: string;
      url: string;
      status: string;
      monitoringEnabled: boolean;
      intervalSec: number;
      lastCheckAt: string | null;
      checks: {
        total: number;
        up: number;
        degraded: number;
        down: number;
        availabilityPct: number | null;
        avgResponseMs: number | null;
      };
    }[];
  };
}

async function createService(
  session: TestSession,
  name: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const response = await session.post('/api/v1/services', {
    name,
    url: `${HOST}/${name.toLowerCase().replace(/\s+/g, '-')}`,
    intervalSec: 60,
    ...overrides,
  });
  expect(response.status).toBe(201);
  return response.body.service.id as string;
}

async function seedChecks(
  ownerId: string,
  serviceId: string,
  checks: CheckSeed[],
): Promise<void> {
  await CheckResultModel.insertMany(
    checks.map((check) => ({
      service: new Types.ObjectId(serviceId),
      owner: new Types.ObjectId(ownerId),
      timestamp: check.timestamp,
      status: check.status,
      statusCode:
        check.statusCode !== undefined
          ? check.statusCode
          : check.status === 'down'
            ? null
            : 200,
      responseTimeMs: check.responseTimeMs,
      error: check.error ?? (check.status === 'down' ? 'HTTP 503 Service Unavailable' : null),
      errorType:
        check.errorType !== undefined
          ? check.errorType
          : check.status === 'down'
            ? 'http_status'
            : null,
      trigger: 'scheduled',
    })),
  );
}

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60 * 1000);
}

function truncateHourIso(date: Date): string {
  const copy = new Date(date.getTime());
  copy.setUTCMinutes(0, 0, 0);
  return copy.toISOString();
}

describe('analytics overview', () => {
  it('aggregates availability, reachable response times, service states and incidents', async () => {
    const owner = await createAuthenticatedSession(app);
    const alpha = await createService(owner.session, 'Alpha API');
    const beta = await createService(owner.session, 'Beta API', { monitoringEnabled: false });

    await seedChecks(owner.userId, alpha, [
      { status: 'up', responseTimeMs: 100, timestamp: minutesAgo(50) },
      { status: 'degraded', responseTimeMs: 400, timestamp: minutesAgo(40) },
      { status: 'up', responseTimeMs: 200, timestamp: minutesAgo(30) },
      { status: 'down', responseTimeMs: 47, timestamp: minutesAgo(20) },
      // Outside the 24h window but inside 7d.
      { status: 'up', responseTimeMs: 900, timestamp: minutesAgo(60 * 30) },
    ]);
    await seedChecks(owner.userId, beta, [
      { status: 'down', responseTimeMs: 5, timestamp: minutesAgo(10) },
    ]);

    // Current service statuses (seeded directly): alpha operational, beta paused.
    await ServiceModel.updateOne({ _id: alpha }, { $set: { status: 'operational' } });
    const now = Date.now();
    await IncidentModel.create([
      {
        service: new Types.ObjectId(alpha),
        owner: new Types.ObjectId(owner.userId),
        status: 'open',
        active: true,
        startedAt: new Date(now - 15 * 60 * 1000),
        failureReason: 'HTTP 503 Service Unavailable',
        lastFailedAt: new Date(now - 15 * 60 * 1000),
        failureCount: 2,
      },
      {
        service: new Types.ObjectId(beta),
        owner: new Types.ObjectId(owner.userId),
        status: 'resolved',
        active: false,
        startedAt: new Date(now - 2 * 60 * 60 * 1000),
        resolvedAt: new Date(now - 60 * 60 * 1000),
        durationSec: 3600,
        failureReason: 'Connection refused by the target',
        lastFailedAt: new Date(now - 2 * 60 * 60 * 1000),
        failureCount: 1,
      },
      {
        service: new Types.ObjectId(beta),
        owner: new Types.ObjectId(owner.userId),
        status: 'resolved',
        active: false,
        startedAt: new Date(now - 5 * 60 * 60 * 1000),
        resolvedAt: new Date(now - 4 * 60 * 60 * 1000),
        durationSec: 1800,
        failureReason: 'Request timed out after 1000 ms',
        lastFailedAt: new Date(now - 5 * 60 * 60 * 1000),
        failureCount: 1,
      },
      {
        // Resolved inside the 7d window but before the 24h window.
        service: new Types.ObjectId(alpha),
        owner: new Types.ObjectId(owner.userId),
        status: 'resolved',
        active: false,
        startedAt: new Date(now - 3 * 24 * 60 * 60 * 1000),
        resolvedAt: new Date(now - 3 * 24 * 60 * 60 * 1000 + 600_000),
        durationSec: 600,
        failureReason: 'HTTP 500 Internal Server Error',
        lastFailedAt: new Date(now - 3 * 24 * 60 * 60 * 1000),
        failureCount: 1,
      },
    ]);

    const response = await owner.session.get('/api/v1/analytics/overview?range=24h');
    expect(response.status).toBe(200);
    const { overview } = response.body as OverviewResponse;
    expect(overview.range).toBe('24h');
    expect(new Date(overview.to).getTime()).toBeGreaterThan(new Date(overview.from).getTime());

    // Window has 5 checks: 2 up, 1 degraded, 2 down (one from the paused service).
    expect(overview.checks).toEqual({
      total: 5,
      up: 2,
      degraded: 1,
      down: 2,
      availabilityPct: 60,
      // Average over reachable checks only: (100 + 400 + 200) / 3; down response times excluded.
      avgResponseMs: 233,
    });

    expect(overview.services).toMatchObject({ total: 2, enabled: 1, paused: 1 });
    expect(overview.services.byStatus.operational).toBe(1);
    expect(overview.services.byStatus.paused).toBe(1);

    expect(overview.incidents).toEqual({
      active: 1,
      openedInRange: 3,
      resolvedInRange: 2,
      // Average of the two incidents resolved inside 24h: (3600 + 1800) / 2.
      avgResolutionSec: 2700,
    });

    // A wider window includes the older check and the older resolution.
    const week = (await owner.session.get('/api/v1/analytics/overview?range=7d'))
      .body as OverviewResponse;
    expect(week.overview.checks).toMatchObject({ total: 6, up: 3, degraded: 1, down: 2 });
    // Reachable-only average across the 7d window: (100 + 400 + 200 + 900) / 4.
    expect(week.overview.checks.avgResponseMs).toBe(400);
    expect(week.overview.checks.availabilityPct).toBe(66.67);
    expect(week.overview.incidents).toMatchObject({ openedInRange: 4, resolvedInRange: 3 });

    // Scoped to one service.
    const scoped = (await owner.session.get(`/api/v1/analytics/overview?range=7d&serviceId=${alpha}`))
      .body as OverviewResponse;
    expect(scoped.overview.checks).toMatchObject({ total: 5, up: 3, degraded: 1, down: 1 });
    expect(scoped.overview.services).toMatchObject({ total: 1, enabled: 1, paused: 0 });
    expect(scoped.overview.incidents).toMatchObject({ active: 1, openedInRange: 2, resolvedInRange: 1 });
  });

  it('returns null rates instead of fake zeros when nothing was recorded', async () => {
    const owner = await createAuthenticatedSession(app);
    await createService(owner.session, 'Quiet API');

    const response = await owner.session.get('/api/v1/analytics/overview');
    expect(response.status).toBe(200);
    const { overview } = response.body as OverviewResponse;
    expect(overview.range).toBe('24h');
    expect(overview.checks).toEqual({
      total: 0,
      up: 0,
      degraded: 0,
      down: 0,
      availabilityPct: null,
      avgResponseMs: null,
    });
    expect(overview.services).toMatchObject({ total: 1, enabled: 1, paused: 0 });
    expect(overview.services.byStatus.unknown).toBe(1);
    expect(overview.incidents).toEqual({
      active: 0,
      openedInRange: 0,
      resolvedInRange: 0,
      avgResolutionSec: null,
    });
  });

  it('validates query parameters, ownership and authentication', async () => {
    const owner = await createAuthenticatedSession(app);
    const other = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Owned API');

    expect((await owner.session.get('/api/v1/analytics/overview?range=1y')).status).toBe(422);
    expect((await owner.session.get('/api/v1/analytics/overview?serviceId=nope')).status).toBe(422);
    expect((await owner.session.get('/api/v1/analytics/trends?range=90d')).status).toBe(422);
    expect((await owner.session.get('/api/v1/analytics/services?serviceId=nope')).status).toBe(422);

    const foreign = await other.session.get(`/api/v1/analytics/overview?serviceId=${serviceId}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('SERVICE_NOT_FOUND');
    expect((await other.session.get(`/api/v1/analytics/trends?serviceId=${serviceId}`)).status).toBe(404);
    expect((await other.session.get(`/api/v1/analytics/services?serviceId=${serviceId}`)).status).toBe(404);

    // Other user's data is fully isolated.
    const otherOverview = (await other.session.get('/api/v1/analytics/overview'))
      .body as OverviewResponse;
    expect(otherOverview.overview.services.total).toBe(0);
    expect(otherOverview.overview.checks.total).toBe(0);

    const anonymous = await new TestSession(app).init();
    expect((await anonymous.get('/api/v1/analytics/overview')).status).toBe(401);
    expect((await anonymous.get('/api/v1/analytics/trends')).status).toBe(401);
    expect((await anonymous.get('/api/v1/analytics/services')).status).toBe(401);
  });
});

describe('analytics trends', () => {
  it('returns hourly buckets for 24h with explicit nulls for empty buckets', async () => {
    const owner = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Trend API');

    // Deterministic bucket separation: start of the current hour and two hours earlier.
    const currentHour = new Date();
    currentHour.setUTCMinutes(0, 0, 0);
    const first = new Date(currentHour.getTime() - 2 * 60 * 60 * 1000);
    const second = currentHour;
    await seedChecks(owner.userId, serviceId, [
      { status: 'up', responseTimeMs: 120, timestamp: first },
      { status: 'down', responseTimeMs: 30, timestamp: first },
      { status: 'degraded', responseTimeMs: 350, timestamp: second },
    ]);

    const response = await owner.session.get('/api/v1/analytics/trends?range=24h');
    expect(response.status).toBe(200);
    const { trends } = response.body as TrendsResponse;
    expect(trends.range).toBe('24h');
    expect(trends.granularity).toBe('hour');
    // Window spans 24h anchored at "now", so 24h + the two boundary hours are included.
    expect(trends.points).toHaveLength(25);

    for (const point of trends.points) {
      const date = new Date(point.bucketStart);
      expect(date.getUTCMinutes()).toBe(0);
      expect(date.getUTCSeconds()).toBe(0);
      expect(date.getUTCMilliseconds()).toBe(0);
      if (point.total === 0) {
        expect(point).toMatchObject({
          up: 0,
          degraded: 0,
          down: 0,
          availabilityPct: null,
          avgResponseMs: null,
        });
      }
    }
    const starts = trends.points.map((point) => new Date(point.bucketStart).getTime());
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);

    const firstBucket = trends.points.find(
      (point) => point.bucketStart === truncateHourIso(first),
    );
    expect(firstBucket).toMatchObject({
      total: 2,
      up: 1,
      degraded: 0,
      down: 1,
      availabilityPct: 50,
      avgResponseMs: 120,
    });

    const secondBucket = trends.points.find(
      (point) => point.bucketStart === truncateHourIso(second),
    );
    expect(secondBucket).toMatchObject({
      total: 1,
      up: 0,
      degraded: 1,
      down: 0,
      availabilityPct: 100,
      avgResponseMs: 350,
    });

    const emptyPoints = trends.points.filter((point) => point.total === 0);
    expect(emptyPoints.length).toBe(23);
  });

  it('uses daily buckets for 7d and 30d windows', async () => {
    const owner = await createAuthenticatedSession(app);
    const serviceId = await createService(owner.session, 'Daily API');

    await seedChecks(owner.userId, serviceId, [
      { status: 'up', responseTimeMs: 80, timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
      { status: 'down', responseTimeMs: 15, timestamp: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000) },
    ]);

    const week = (await owner.session.get('/api/v1/analytics/trends?range=7d'))
      .body as TrendsResponse;
    expect(week.trends.granularity).toBe('day');
    expect(week.trends.points).toHaveLength(8);
    for (const point of week.trends.points) {
      const date = new Date(point.bucketStart);
      expect(date.getUTCHours()).toBe(0);
      expect(date.getUTCMinutes()).toBe(0);
    }
    expect(week.trends.points.reduce((sum, point) => sum + point.total, 0)).toBe(1);
    expect(week.trends.points.some((point) => point.total === 1 && point.up === 1)).toBe(true);

    const month = (await owner.session.get('/api/v1/analytics/trends?range=30d'))
      .body as TrendsResponse;
    expect(month.trends.granularity).toBe('day');
    expect(month.trends.points).toHaveLength(31);
    expect(month.trends.points.reduce((sum, point) => sum + point.total, 0)).toBe(2);
    expect(month.trends.points.filter((point) => point.total === 0)).toHaveLength(29);

    // Scoping trends to another owned service yields an empty series, not the first service's data.
    const otherService = await createService(owner.session, 'Empty Daily API');
    const scoped = (await owner.session.get(`/api/v1/analytics/trends?range=7d&serviceId=${otherService}`))
      .body as TrendsResponse;
    expect(scoped.trends.points).toHaveLength(8);
    expect(scoped.trends.points.every((point) => point.total === 0 && point.availabilityPct === null)).toBe(
      true,
    );
  });
});

describe('analytics per-service breakdown', () => {
  it('summarises every owned service including services with no checks in the window', async () => {
    const owner = await createAuthenticatedSession(app);
    const beta = await createService(owner.session, 'Beta API');
    const alpha = await createService(owner.session, 'Alpha API');
    await createService(owner.session, 'Gamma API', { monitoringEnabled: false });

    await seedChecks(owner.userId, alpha, [
      { status: 'up', responseTimeMs: 50, timestamp: minutesAgo(20) },
      { status: 'up', responseTimeMs: 150, timestamp: minutesAgo(10) },
      { status: 'down', responseTimeMs: 22, timestamp: minutesAgo(5) },
    ]);
    await seedChecks(owner.userId, beta, [
      { status: 'up', responseTimeMs: 500, timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
    ]);

    const response = await owner.session.get('/api/v1/analytics/services?range=24h');
    expect(response.status).toBe(200);
    const { services } = response.body as ServicesAnalyticsResponse;
    expect(services.range).toBe('24h');
    expect(services.items.map((item) => item.name)).toEqual(['Alpha API', 'Beta API', 'Gamma API']);

    const alphaItem = services.items[0]!;
    expect(alphaItem).toMatchObject({
      serviceId: alpha,
      name: 'Alpha API',
      status: 'unknown',
      monitoringEnabled: true,
      intervalSec: 60,
      checks: {
        total: 3,
        up: 2,
        degraded: 0,
        down: 1,
        availabilityPct: 66.67,
        avgResponseMs: 100,
      },
    });

    // Beta's only check is 2 days old: zero checks inside 24h → null rates, not zeros.
    const betaItem = services.items[1]!;
    expect(betaItem).toMatchObject({
      serviceId: beta,
      checks: {
        total: 0,
        up: 0,
        degraded: 0,
        down: 0,
        availabilityPct: null,
        avgResponseMs: null,
      },
    });

    const gammaItem = services.items[2]!;
    expect(gammaItem).toMatchObject({
      name: 'Gamma API',
      status: 'paused',
      monitoringEnabled: false,
      checks: {
        total: 0,
        up: 0,
        degraded: 0,
        down: 0,
        availabilityPct: null,
        avgResponseMs: null,
      },
    });

    const scoped = (await owner.session.get(`/api/v1/analytics/services?range=7d&serviceId=${beta}`))
      .body as ServicesAnalyticsResponse;
    expect(scoped.services.items).toHaveLength(1);
    expect(scoped.services.items[0]?.serviceId).toBe(beta);
    expect(scoped.services.items[0]?.checks).toMatchObject({
      total: 1,
      up: 1,
      availabilityPct: 100,
      avgResponseMs: 500,
    });
  });
});
