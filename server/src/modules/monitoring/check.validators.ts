import { z } from 'zod';
import { CHECK_STATUSES } from './checker.js';

const objectIdString = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, 'Invalid service id');

export const listChecksQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(CHECK_STATUSES).optional(),
  serviceId: objectIdString.optional(),
  range: z.enum(['24h', '7d', '30d']).optional(),
});

export type ListChecksQuery = z.infer<typeof listChecksQuerySchema>;
