import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { getDatabaseState } from '../../database/connection.js';

export const healthRouter = Router();

/**
 * Honest schedule configuration metadata surfaced by the health endpoints.
 * Vercel Hobby schedules have a 15-minute minimum interval and a 15-minute jitter window,
 * so hosted monitoring is best-effort (roughly every 15–30 minutes), never continuous.
 */
export function getScheduleInfo() {
  return {
    monitoring: {
      cron: env.monitor.scheduleCron,
      jitterMinutes: env.monitor.scheduleJitterMinutes,
      mode: 'scheduled-tick',
      summary:
        'Hosted Vercel Hobby schedules run at most every 15 minutes with a 15-minute jitter window: checks are best-effort about every 15–30 minutes, so shorter configured intervals are not honored in the hosted deployment.',
    },
    alertOutbox: {
      cron: env.alertOutbox.scheduleCron,
      jitterMinutes: env.alertOutbox.scheduleJitterMinutes,
      mode: 'scheduled-tick',
      summary:
        'Queued alert emails are delivered by the private scheduled outbox function; on Vercel Hobby, schedule timing and jitter can add up to about 45 minutes of delay.',
    },
  };
}

healthRouter.get('/health', (_req, res) => {
  const database = getDatabaseState();
  const healthy = database === 'connected' && mongoose.connection.readyState === 1;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'cloudpulse-api',
    version: '1.0.0',
    environment: env.nodeEnv,
    database,
    uptimeSeconds: Math.round(process.uptime()),
    schedules: getScheduleInfo(),
    timestamp: new Date().toISOString(),
  });
});
