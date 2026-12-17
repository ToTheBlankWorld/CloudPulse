import { z } from 'zod';
import { ANALYTICS_RANGES } from '../../utils/timeWindow.js';
import { INCIDENT_STATUSES } from './incident.model.js';

const objectIdString = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, 'Invalid service id');

export const listIncidentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(INCIDENT_STATUSES).optional(),
  active: z.enum(['true', 'false']).optional(),
  serviceId: objectIdString.optional(),
  range: z.enum(ANALYTICS_RANGES).optional(),
});

export type ListIncidentsQuery = z.infer<typeof listIncidentsQuerySchema>;
