import { handleSchedule, type ScheduleMetadata } from '@vercel/schedules';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { connectDatabase } from '../database/connection.js';
import {
  runAlertOutboxTick,
  type AlertOutboxTickSummary,
} from '../modules/alerts/alerts.service.js';
import {
  runMonitoringTick,
  type MonitoringTickSummary,
} from '../modules/monitoring/scheduler.js';
import { ScheduleRunModel } from './schedule-run.model.js';

export interface ScheduleExecutionResult<TSummary> {
  duplicate: boolean;
  summary: TSummary | null;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

async function claimExecution(schedule: string, metadata: ScheduleMetadata): Promise<boolean> {
  // Ensure the unique (schedule, executionId) index exists before the first claim on a fresh DB.
  await ScheduleRunModel.init();
  try {
    await ScheduleRunModel.create({
      schedule,
      executionId: metadata.executionId,
      scheduledAt: metadata.scheduledAt,
    });
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

/** Exported for tests: claims an occurrence once and records completed/failed status. */
export async function runIdempotentSchedule<TSummary>(
  schedule: string,
  metadata: ScheduleMetadata,
  run: () => Promise<TSummary>,
): Promise<ScheduleExecutionResult<TSummary>> {
  await connectDatabase();
  const claimed = await claimExecution(schedule, metadata);
  if (!claimed) {
    logger.info(
      {
        schedule,
        executionId: metadata.executionId,
        scheduledAt: metadata.scheduledAt.toISOString(),
      },
      'Duplicate schedule dispatch skipped',
    );
    return { duplicate: true, summary: null };
  }

  try {
    const summary = await run();
    await ScheduleRunModel.updateOne(
      { schedule, executionId: metadata.executionId },
      { $set: { status: 'completed', summary, completedAt: new Date() } },
    );
    logger.info(
      {
        schedule,
        executionId: metadata.executionId,
        scheduledAt: metadata.scheduledAt.toISOString(),
        summary,
      },
      'Scheduled function completed',
    );
    return { duplicate: false, summary };
  } catch (error) {
    const errorCode = error instanceof Error ? error.name : 'UnknownError';
    await ScheduleRunModel.updateOne(
      { schedule, executionId: metadata.executionId },
      { $set: { status: 'failed', errorCode, completedAt: new Date() } },
    ).catch(() => undefined);
    logger.error(
      { schedule, executionId: metadata.executionId, errorCode },
      'Scheduled function failed',
    );
    throw error;
  }
}

/** Idempotent, bounded monitoring tick used by the private Vercel scheduled function. */
export function runScheduledMonitoring(
  metadata: ScheduleMetadata,
): Promise<ScheduleExecutionResult<MonitoringTickSummary>> {
  return runIdempotentSchedule('monitoring', metadata, () =>
    runMonitoringTick({
      maxDurationMs: env.monitor.tickBudgetMs,
      maxServices: env.monitor.maxServicesPerTick,
      concurrency: env.monitor.concurrency,
      leaseMs: env.monitor.leaseMs,
    }),
  );
}

/** Idempotent, bounded outbox drain used by the private Vercel scheduled function. */
export function runScheduledOutbox(
  metadata: ScheduleMetadata,
): Promise<ScheduleExecutionResult<AlertOutboxTickSummary>> {
  return runIdempotentSchedule('alert-outbox', metadata, () =>
    runAlertOutboxTick({
      concurrency: env.alertOutbox.concurrency,
      maxAlerts: env.alertOutbox.maxAlertsPerTick,
      maxDurationMs: env.alertOutbox.tickBudgetMs,
    }),
  );
}

/**
 * Web-standard POST handler for the private monitoring function. Only the scheduler can invoke
 * functions that declare the schedule/v1beta trigger, so no public URL or CRON_SECRET exists.
 */
export function createMonitoringScheduleHandler(): (request: Request) => Promise<Response> {
  return handleSchedule(async (metadata) => {
    await runScheduledMonitoring(metadata);
  });
}

/** Web-standard POST handler for the private alert outbox function. */
export function createOutboxScheduleHandler(): (request: Request) => Promise<Response> {
  return handleSchedule(async (metadata) => {
    await runScheduledOutbox(metadata);
  });
}
