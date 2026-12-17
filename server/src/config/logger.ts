import pino from 'pino';
import { env } from './env.js';

/**
 * Structured JSON logger. Sensitive headers/fields are redacted defensively.
 */
export const logger = pino({
  level: env.isTest ? 'silent' : env.logLevel,
  base: { service: 'cloudpulse-api', env: env.nodeEnv },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'password',
      'newPassword',
      'currentPassword',
      'passwordHash',
      '*.password',
      '*.passwordHash',
      '*.newPassword',
    ],
    censor: '[redacted]',
  },
});

export type Logger = typeof logger;
