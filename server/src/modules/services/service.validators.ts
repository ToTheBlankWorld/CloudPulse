import { z } from 'zod';
import { env } from '../../config/env.js';
import { SERVICE_STATUSES } from './service.model.js';
import { TargetValidationError, validateTargetUrlSync } from '../monitoring/ssrf.js';

export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 30000;
export const MIN_SLOW_THRESHOLD_MS = 200;
export const MAX_SLOW_THRESHOLD_MS = 30000;

export function isValidInterval(intervalSec: number): boolean {
  return env.monitor.allowedIntervals.includes(intervalSec);
}

export const serviceUrlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .max(2048, 'URL must be at most 2048 characters')
  .superRefine((value, ctx) => {
    try {
      validateTargetUrlSync(value);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message: error instanceof TargetValidationError ? error.message : 'Enter a valid URL',
      });
    }
  });

export const intervalSchema = z
  .number({ error: 'Check interval must be a number' })
  .int('Check interval must be a whole number of seconds')
  .refine(isValidInterval, {
    message: `Check interval must be one of: ${env.monitor.allowedIntervals.join(', ')} seconds`,
  });

export const timeoutSchema = z
  .number({ error: 'Timeout must be a number' })
  .int('Timeout must be a whole number of milliseconds')
  .min(MIN_TIMEOUT_MS, `Timeout must be at least ${MIN_TIMEOUT_MS} ms`)
  .max(MAX_TIMEOUT_MS, `Timeout must be at most ${MAX_TIMEOUT_MS} ms`);

export const slowThresholdSchema = z
  .number({ error: 'Slow threshold must be a number' })
  .int('Slow threshold must be a whole number of milliseconds')
  .min(MIN_SLOW_THRESHOLD_MS, `Slow threshold must be at least ${MIN_SLOW_THRESHOLD_MS} ms`)
  .max(MAX_SLOW_THRESHOLD_MS, `Slow threshold must be at most ${MAX_SLOW_THRESHOLD_MS} ms`);

export const serviceNameSchema = z
  .string()
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(80, 'Name must be at most 80 characters');

export const createServiceSchema = z
  .object({
    name: serviceNameSchema,
    url: serviceUrlSchema,
    intervalSec: intervalSchema.default(60),
    timeoutMs: timeoutSchema.default(10000),
    slowThresholdMs: slowThresholdSchema.default(2000),
    monitoringEnabled: z.boolean().default(true),
  })
  .strict();

export const updateServiceSchema = z
  .object({
    name: serviceNameSchema.optional(),
    url: serviceUrlSchema.optional(),
    intervalSec: intervalSchema.optional(),
    timeoutMs: timeoutSchema.optional(),
    slowThresholdMs: slowThresholdSchema.optional(),
    monitoringEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const listServicesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(SERVICE_STATUSES).optional(),
  enabled: z.enum(['true', 'false']).optional(),
  sort: z.enum(['createdAt', 'name', 'status', 'lastCheckAt', 'url']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ListServicesQuery = z.infer<typeof listServicesQuerySchema>;
