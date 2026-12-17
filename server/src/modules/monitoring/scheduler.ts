import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ServiceModel, type ServiceDocument } from '../services/service.model.js';
import { runScheduledCheck } from './check.service.js';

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
 * Background monitoring scheduler.
 *
 * Each tick atomically claims due services with `findOneAndUpdate` (advancing `nextCheckAt`
 * by the service's interval as a reservation), then executes the claimed checks with bounded
 * concurrency. Only one tick runs at a time, and the check executor deduplicates per-service
 * in-flight probes. A single scheduler instance is expected per backend deployment.
 */
export function createMonitorScheduler(options: MonitorSchedulerOptions = {}): MonitorScheduler {
  const tickMs = options.tickMs ?? env.monitor.tickMs;
  const concurrency = Math.max(1, options.concurrency ?? env.monitor.concurrency);
  const maxRoundsPerTick = Math.max(1, options.maxRoundsPerTick ?? 20);

  let timer: NodeJS.Timeout | null = null;
  let activeTick: Promise<void> | null = null;

  async function claimDueServices(limit: number): Promise<ServiceDocument[]> {
    const claimed: ServiceDocument[] = [];
    for (let index = 0; index < limit; index += 1) {
      const now = new Date();
      const document = await ServiceModel.findOneAndUpdate(
        { monitoringEnabled: true, nextCheckAt: { $ne: null, $lte: now } },
        [
          {
            $set: {
              // Reservation until the check completes; the executor sets the final nextCheckAt.
              nextCheckAt: {
                $add: [now, { $multiply: ['$intervalSec', 1000] }],
              },
            },
          },
        ],
        { sort: { nextCheckAt: 1, _id: 1 }, returnDocument: 'before', updatePipeline: true },
      );
      if (!document) break;
      claimed.push(document);
    }
    return claimed;
  }

  async function checkClaimed(service: ServiceDocument): Promise<void> {
    const serviceId = String(service._id);
    try {
      const result = await runScheduledCheck(serviceId);
      if (result) {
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
      }
    } catch (error) {
      logger.error({ err: error, serviceId }, 'Scheduled check failed unexpectedly');
    }
  }

  async function executeTick(): Promise<void> {
    for (let round = 0; round < maxRoundsPerTick; round += 1) {
      const batch = await claimDueServices(concurrency);
      if (batch.length === 0) break;
      await Promise.all(batch.map((service) => checkClaimed(service)));
      if (batch.length < concurrency) break;
    }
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
