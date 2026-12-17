import { z } from 'zod';
import { ANALYTICS_RANGES } from '../../utils/timeWindow.js';

const objectIdString = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, 'Invalid service id');

export const analyticsQuerySchema = z.object({
  range: z.enum(ANALYTICS_RANGES).default('24h'),
  serviceId: objectIdString.optional(),
});

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
