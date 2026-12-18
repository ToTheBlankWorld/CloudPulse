import type { Request, Response } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { getScheduleInfo } from '../health/health.routes.js';
import * as alertsService from './alerts.service.js';
import { listAlertsQuerySchema } from './alert.validators.js';

export async function listAlerts(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = listAlertsQuerySchema.parse(req.query);
  const result = await alertsService.listAlerts(user.id, query);
  res.json(result);
}

export async function getDeliveryStatus(_req: Request, res: Response): Promise<void> {
  res.json({
    delivery: alertsService.getDeliveryStatus(),
    outboxSchedule: getScheduleInfo().alertOutbox,
  });
}

export async function sendTestAlert(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const alert = await alertsService.sendTestAlert(user.id);
  res.status(201).json({ alert });
}
