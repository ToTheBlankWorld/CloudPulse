import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './database/connection.js';
import { monitorScheduler } from './modules/monitoring/scheduler.js';
import {
  drainAlertQueue,
  resumeQueuedAlerts,
  startAlertOutboxWorker,
} from './modules/alerts/alerts.service.js';

type ShutdownHook = () => Promise<void> | void;

const shutdownHooks: ShutdownHook[] = [];

/** Registers a cleanup hook (scheduler, transports) executed during graceful shutdown. */
export function onShutdown(hook: ShutdownHook): void {
  shutdownHooks.push(hook);
}

async function main(): Promise<void> {
  await connectDatabase();

  const app = createApp();
  const server: Server = await new Promise((resolve, reject) => {
    const instance = app.listen(env.port, () => resolve(instance));
    instance.once('error', reject);
  });
  logger.info({ port: env.port, env: env.nodeEnv }, 'CloudPulse API listening');

  // Background monitoring runs inside the API process (single instance per deployment).
  monitorScheduler.start();
  onShutdown(() => monitorScheduler.stop());

  // Resume any alerts that were queued before the last shutdown/crash, then keep sweeping
  // for queued alerts whose processing lease expired. Delivery never blocks monitoring.
  try {
    const resumed = await resumeQueuedAlerts();
    if (resumed > 0) logger.info({ count: resumed }, 'Resumed queued alert deliveries');
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.name : 'unknown' },
      'Could not resume queued alerts on startup',
    );
  }
  const stopAlertOutbox = startAlertOutboxWorker();
  onShutdown(() => stopAlertOutbox());
  onShutdown(async () => {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      drainAlertQueue(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5_000);
      }),
    ]);
    if (timer) clearTimeout(timer);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown started');

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 15000);
    forceTimer.unref();

    try {
      for (const hook of shutdownHooks) {
        try {
          await hook();
        } catch (error) {
          logger.error({ err: error }, 'Shutdown hook failed');
        }
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await disconnectDatabase();
      logger.info('Graceful shutdown complete');
      process.exit(exitCode);
    } catch (error) {
      logger.error({ err: error }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'Uncaught exception');
    void shutdown('uncaughtException', 1);
  });
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, 'Failed to start CloudPulse API');
  process.exit(1);
});
