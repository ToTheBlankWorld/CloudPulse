import { z } from 'zod';
import { ALERT_STATUSES, ALERT_TYPES } from './alert.model.js';

const objectIdString = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, 'Invalid service id');

export const listAlertsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(ALERT_STATUSES).optional(),
  type: z.enum(ALERT_TYPES).optional(),
  serviceId: objectIdString.optional(),
});

export type ListAlertsQuery = z.infer<typeof listAlertsQuerySchema>;
