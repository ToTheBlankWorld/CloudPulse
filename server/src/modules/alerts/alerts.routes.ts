import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { alertTestRateLimiter } from '../../middleware/rateLimit.js';
import * as alertsController from './alerts.controller.js';

export const alertsRouter = Router();

alertsRouter.use(requireAuth);
alertsRouter.get('/', alertsController.listAlerts);
alertsRouter.get('/status', alertsController.getDeliveryStatus);
alertsRouter.post('/test', alertTestRateLimiter, alertsController.sendTestAlert);
