import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { getDatabaseState } from '../../database/connection.js';

export const healthRouter = Router();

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
    timestamp: new Date().toISOString(),
  });
});
