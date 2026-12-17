import type { Request, Response } from 'express';
import { requireUser } from '../../middleware/auth.js';
import * as analyticsService from './analytics.service.js';
import { analyticsQuerySchema } from './analytics.validators.js';

export async function getOverview(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = analyticsQuerySchema.parse(req.query);
  const overview = await analyticsService.getOverview(user.id, query);
  res.json({ overview });
}

export async function getTrends(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = analyticsQuerySchema.parse(req.query);
  const trends = await analyticsService.getTrends(user.id, query);
  res.json({ trends });
}

export async function getServices(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = analyticsQuerySchema.parse(req.query);
  const services = await analyticsService.getServiceBreakdown(user.id, query);
  res.json({ services });
}
