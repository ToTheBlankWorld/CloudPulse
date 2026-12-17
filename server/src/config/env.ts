import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Loads `.env` from (in order of precedence, first existing wins):
 *   process.env.ENV_FILE -> server/.env -> <repo root>/.env
 * Real environment variables always win over file values (override: false).
 * Test runs never load real `.env` files; Vitest injects isolated test values.
 */
function loadDotenvFiles(): void {
  if (process.env.NODE_ENV === 'test') return;
  const candidates = [
    process.env.ENV_FILE,
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '..', '.env'),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      dotenv.config({ path: file, quiet: true, override: false });
    }
  }
}

const booleanish = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
  }
  return value;
}, z.boolean());

const csv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean),
    );

const TEST_ACCESS_SECRET = 'test-access-secret-0123456789abcdef0123456789abcdef';
const TEST_REFRESH_SECRET = 'test-refresh-secret-0123456789abcdef0123456789abcdef';

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CLIENT_ORIGIN: csv('http://localhost:5173'),
  MONGODB_URI: z
    .string()
    .min(1)
    .default('mongodb://127.0.0.1:27017/cloudpulse_test'),

  JWT_ACCESS_SECRET: z.string().min(32).default(TEST_ACCESS_SECRET),
  JWT_REFRESH_SECRET: z.string().min(32).default(TEST_REFRESH_SECRET),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COOKIE_DOMAIN: z.string().optional().default(''),
  COOKIE_SECURE: booleanish.default(false),
  // Number of reverse-proxy hops in front of the API (Express `trust proxy`).
  // 1 in production (single Render proxy) unless overridden; 0 (disabled) outside production.
  TRUST_PROXY_HOPS: z.preprocess(
    (value) => (value === '' || value === undefined ? undefined : value),
    z.coerce.number().int().min(0).max(10).optional(),
  ),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
  API_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(600),
  RATE_LIMIT_ENABLED: booleanish.default(true),

  MONITOR_ENABLED: booleanish.default(true),
  MONITOR_TICK_MS: z.coerce.number().int().min(250).max(600000).default(5000),
  MONITOR_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  MONITOR_ALLOWED_INTERVALS: csv('30,60,300,900,1800,3600'),
  CHECK_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  MONITOR_ALLOW_PRIVATE_TARGETS: booleanish.default(false),

  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: booleanish.default(false),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().optional().default('CloudPulse Alerts <alerts@example.com>'),
  ALERT_EMAIL_ENABLED: booleanish.default(true),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export interface MonitorConfig {
  enabled: boolean;
  tickMs: number;
  concurrency: number;
  allowedIntervals: number[];
  checkRetentionDays: number;
  allowPrivateTargets: boolean;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  alertsEnabled: boolean;
}

function buildEnv() {
  loadDotenvFiles();

  const parsed = RawEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const raw = parsed.data;
  const isTest = raw.NODE_ENV === 'test';
  const isProduction = raw.NODE_ENV === 'production';

  // Secrets and database configuration must be supplied explicitly outside tests.
  if (!isTest) {
    if (!process.env.MONGODB_URI) {
      throw new Error('Invalid environment configuration: MONGODB_URI is required');
    }
    if (!process.env.JWT_ACCESS_SECRET || !process.env.JWT_REFRESH_SECRET) {
      throw new Error(
        'Invalid environment configuration: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET are required',
      );
    }
    if (raw.JWT_ACCESS_SECRET === raw.JWT_REFRESH_SECRET) {
      throw new Error('Invalid environment configuration: JWT secrets must be different');
    }
  }

  const allowedIntervals = raw.MONITOR_ALLOWED_INTERVALS.map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 1)
    .sort((a, b) => a - b);
  if (allowedIntervals.length === 0) {
    throw new Error('Invalid environment configuration: MONITOR_ALLOWED_INTERVALS is empty');
  }

  return Object.freeze({
    nodeEnv: raw.NODE_ENV,
    isProduction,
    isTest,
    isDevelopment: raw.NODE_ENV === 'development',
    port: raw.PORT,
    clientOrigins: raw.CLIENT_ORIGIN,
    mongodbUri: raw.MONGODB_URI,
    jwtAccessSecret: raw.JWT_ACCESS_SECRET,
    jwtRefreshSecret: raw.JWT_REFRESH_SECRET,
    accessTokenTtlSeconds: raw.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: raw.REFRESH_TOKEN_TTL_DAYS,
    cookieDomain: raw.COOKIE_DOMAIN || undefined,
    cookieSecure: raw.COOKIE_SECURE || isProduction,
    trustProxyHops: raw.TRUST_PROXY_HOPS ?? (isProduction ? 1 : 0),
    authRateLimitMax: raw.AUTH_RATE_LIMIT_MAX,
    apiRateLimitMax: raw.API_RATE_LIMIT_MAX,
    rateLimitEnabled: raw.RATE_LIMIT_ENABLED,
    monitor: Object.freeze<MonitorConfig>({
      enabled: raw.MONITOR_ENABLED,
      tickMs: raw.MONITOR_TICK_MS,
      concurrency: raw.MONITOR_CONCURRENCY,
      allowedIntervals,
      checkRetentionDays: raw.CHECK_RETENTION_DAYS,
      allowPrivateTargets: raw.MONITOR_ALLOW_PRIVATE_TARGETS,
    }),
    smtp: Object.freeze<SmtpConfig>({
      host: raw.SMTP_HOST,
      port: raw.SMTP_PORT,
      secure: raw.SMTP_SECURE,
      user: raw.SMTP_USER,
      pass: raw.SMTP_PASS,
      from: raw.SMTP_FROM,
      alertsEnabled: raw.ALERT_EMAIL_ENABLED,
    }),
    logLevel: raw.LOG_LEVEL,
  });
}

export type AppEnv = ReturnType<typeof buildEnv>;

export const env: AppEnv = buildEnv();
