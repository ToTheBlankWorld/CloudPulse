import pino, { type LoggerOptions } from 'pino';
import { env } from './env.js';

/**
 * Sensitive request headers and credential fields that must never reach log output.
 * Exported so the redaction contract can be unit tested against a real Pino instance.
 */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'apiKey',
  'AGENTMAIL_API_KEY',
  'authorization',
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'accessToken',
  'refreshToken',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.apiKey',
  '*.AGENTMAIL_API_KEY',
  '*.authorization',
  '*.passwordHash',
  '*.accessToken',
  '*.refreshToken',
  '*.cookie',
] as const;

/** Shared options for the structured JSON application logger. */
export const loggerOptions: LoggerOptions = {
  level: env.isTest ? 'silent' : env.logLevel,
  base: { service: 'cloudpulse-api', env: env.nodeEnv },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [...LOG_REDACT_PATHS],
    censor: '[redacted]',
  },
};

export const logger = pino(loggerOptions);

export type Logger = typeof logger;
