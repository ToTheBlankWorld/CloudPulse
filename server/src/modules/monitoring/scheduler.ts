import { randomUUID } from 'node:crypto';
import type { QueryFilter } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ServiceModel, type Service, type ServiceDocument } from '../services/service.model.js';
import { runScheduledCheck } from './check.service.js';

/** Time reserved after a probe for incident writes, service finalization and alert enqueueing. */
export const MONITOR_COMPLETION_RESERVE_MS = 3_000;

export interface MonitoringTickOptions {
  /** Maximum probes that may run at the same time. */
  concurrency?: number;
  /** Hard cap on services claimed in this tick. */
  maxServices?: number;
  /** Wall-clock budget for the whole tick. Work that cannot finish before it is deferred. */
  maxDurationMs?: number;
  /** How long a worker owns a claimed service before another invocation may reclaim it. */
  leaseMs?: number;
  /** Safety margin reserved after a probe for completion writes. */
  completionReserveMs?: number;
}

export interface MonitoringTickSummary {
  claimed: number;
  completed: number;
  skipped: number;
  failed: number;
  deferred: number;
  leaseRecovered: number;
  budgetExhausted: boolean;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
}

/**
 * Clears a monitoring lease only if this worker still owns it. Optionally rewrites nextCheckAt
 * (used when a claimed service is released before probing because the execution budget is short).
 */
export async function releaseMonitoringLease(
  serviceId: string,
  leaseId: string,
  options: { nextCheckAt?: Date | null } = {},
): Promise<boolean> {
  const set: Record<string, unknown> = { checkLeaseId: null, checkLeaseUntil: null };
  if (options.nextCheckAt !== undefined) set.nextCheckAt = options.nextCheckAt;
  const result = await ServiceModel.updateOne({ _id: serviceId, checkLeaseId: leaseId }, { $set: set });
  return result.modifiedCount > 0;
}

function claimFilter(now: Date): QueryFilter<Service> {
  return {
    monitoringEnabled: true,
    $and: [
      // Never steal an active lease.
      { $or: [{ checkLeaseUntil: null }, { checkLeaseUntil: { $lte: now } }] },
      // Either due normally, or holding an expired lease that must be recovered even if its
      // reserved nextCheckAt is still in the future (e.g. a long interval interrupted mid-check).
      {
        $or: [
          { nextCheckAt: { $ne: null, $lte: now } },
          { checkLeaseUntil: { $ne: null, $lte: now } },
        ],
      },
    ],
  } as QueryFilter<Service>;
}

/**
 * Reusable bounded monitoring tick used by the local in-process scheduler and the Vercel
 * scheduled function. Atomically leases due services (or services with expired leases), runs
 * probes with bounded concurrency and wall-clock budget, and never starts work that cannot finish
 * inside that budget.
 */
export async function runMonitoringTick(
  options: MonitoringTickOptions = {},
): Promise<MonitoringTickSummary> {
  const startedAt = new Date();
  const startedMs = startedAt.getTime();
  const maxDurationMs = Math.max(1, options.maxDurationMs ?? env.monitor.tickBudgetMs);
  const deadlineMs = startedMs + maxDurationMs;
  const concurrency = Math.max(1, options.concurrency ?? env.monitor.concurrency);
  const maxServices = Math.max(1, options.maxServices ?? env.monitor.maxServicesPerTick);
  const leaseMs = Math.max(1, options.leaseMs ?? env.monitor.leaseMs);
  const completionReserveMs = Math.max(0, options.completionReserveMs ?? MONITOR_COMPLETION_RESERVE_MS);

  const summary: MonitoringTickSummary = {
    claimed: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    deferred: 0,
    leaseRecovered: 0,
    budgetExhausted: false,
    durationMs: 0,
    startedAt: startedAt.toISOString(),
    finishedAt: startedAt.toISOString(),
  };
  let remainingSlots = maxServices;

  async function claimOne(): Promise<{ service: ServiceDocument; leaseId: string } | null> {
    while (remainingSlots > 0 && !summary.budgetExhausted) {
      const now = new Date();
      if (deadlineMs - now.getTime() <= completionReserveMs) {
        summary.budgetExhausted = true;
        return null;
      }

      const leaseId = randomUUID();
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const document = await ServiceModel.findOneAndUpdate(
        claimFilter(now),
        [
          {
            $set: {
              checkLeaseId: leaseId,
              checkLeaseUntil: leaseUntil,
              // Reservation until the check completes; the executor sets the final nextCheckAt.
              nextCheckAt: {
                $add: [now, { $multiply: ['$intervalSec', 1000] }],
              },
            },
          },
        ],
        { sort: { nextCheckAt: 1, _id: 1 }, returnDocument: 'before', updatePipeline: true },
      );
      if (!document) return null;

      remainingSlots -= 1;
      if (document.checkLeaseUntil && document.checkLeaseUntil.getTime() <= now.getTime()) {
        summary.leaseRecovered += 1;
      }

      // Do not start a probe that cannot finish (plus completion reserve) before the tick deadline.
      if (deadlineMs - Date.now() < document.timeoutMs + completionReserveMs) {
        await releaseMonitoringLease(String(document._id), leaseId, { nextCheckAt: new Date() });
        summary.deferred += 1;
        summary.budgetExhausted = true;
        return null;
      }

      summary.claimed += 1;
      return { service: document, leaseId };
    }
    return null;
  }

  async function processClaimed(service: ServiceDocument, leaseId: string): Promise<void> {
    const serviceId = String(service._id);
    try {
      const result = await runScheduledCheck(serviceId, leaseId);
      if (!result) {
        summary.skipped += 1;
        return;
      }
      summary.completed += 1;
      logger.debug(
        {
          serviceId,
          status: result.service.status,
          statusCode: result.check.statusCode,
          responseTimeMs: result.check.responseTimeMs,
          incidentOpened: Boolean(result.incidentOpened),
          incidentResolved: Boolean(result.incidentResolved),
        },
        'Scheduled check completed',
      );
    } catch (error) {
      summary.failed += 1;
      logger.error({ err: error, serviceId }, 'Scheduled check failed unexpectedly');
    } finally {
      // Normal completion clears the lease inside the conditional finalization. This also releases
      // leases left behind by a skipped/errored check, without touching a lease another worker owns.
      try {
        await releaseMonitoringLease(serviceId, leaseId);
      } catch (error) {
        logger.warn({ err: error, serviceId }, 'Could not release monitoring lease');
      }
    }
  }

  async function worker(): Promise<void> {
    while (!summary.budgetExhausted) {
      const claim = await claimOne();
      if (!claim) return;
      await processClaimed(claim.service, claim.leaseId);
    }
  }

  const workerCount = Math.min(concurrency, maxServices);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const finishedAt = new Date();
  summary.durationMs = finishedAt.getTime() - startedMs;
  summary.finishedAt = finishedAt.toISOString();
  return summary;
}

export interface MonitorSchedulerOptions {
  tickMs?: number;
  concurrency?: number;
  /** Cap on number of concurrent batches claimed within one tick. */
  maxRoundsPerTick?: number;
}

export interface MonitorScheduler {
  start(): void;
  stop(): Promise<void>;
  /** Runs one full scheduling pass (claims due services and checks them). Exposed for tests. */
  runTick(): Promise<void>;
  isRunning(): boolean;
}

/**
 * Local in-process monitoring scheduler (development and self-hosted Node process). Serverless
 * deployments call `runMonitoringTick` from a scheduled Vercel Function instead of this timer.
 */
export function createMonitorScheduler(options: MonitorSchedulerOptions = {}): MonitorScheduler {
  const tickMs = options.tickMs ?? env.monitor.tickMs;
  const concurrency = Math.max(1, options.concurrency ?? env.monitor.concurrency);
  const maxRoundsPerTick = Math.max(1, options.maxRoundsPerTick ?? 20);

  let timer: NodeJS.Timeout | null = null;
  let activeTick: Promise<void> | null = null;

  async function executeTick(): Promise<void> {
    await runMonitoringTick({
      concurrency,
      maxServices: concurrency * maxRoundsPerTick,
      maxDurationMs: env.monitor.tickBudgetMs,
      leaseMs: env.monitor.leaseMs,
    });
  }

  function runTick(): Promise<void> {
    if (activeTick) return activeTick;
    activeTick = executeTick().finally(() => {
      activeTick = null;
    });
    return activeTick;
  }

  function start(): void {
    if (timer) return;
    if (!env.monitor.enabled) {
      logger.warn('Monitoring scheduler disabled by MONITOR_ENABLED=false');
      return;
    }
    timer = setInterval(() => {
      void runTick().catch((error: unknown) => {
        logger.error({ err: error }, 'Monitoring scheduler tick failed');
      });
    }, tickMs);
    logger.info(
      { tickMs, concurrency, allowedIntervals: env.monitor.allowedIntervals },
      'Monitoring scheduler started',
    );
    // Kick off an immediate pass so newly created due services are not delayed by one tick.
    void runTick().catch((error: unknown) => {
      logger.error({ err: error }, 'Initial monitoring scheduler tick failed');
    });
  }

  async function stop(): Promise<void> {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (activeTick) {
      await activeTick.catch(() => undefined);
    }
  }

  return {
    start,
    stop,
    runTick,
    isRunning: () => timer !== null,
  };
}

export const monitorScheduler = createMonitorScheduler();