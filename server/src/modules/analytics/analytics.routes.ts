import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import * as analyticsController from './analytics.controller.js';

export const analyticsRouter = Router();

analyticsRouter.use(requireAuth);
analyticsRouter.get('/overview', analyticsController.getOverview);
analyticsRouter.get('/trends', analyticsController.getTrends);
analyticsRouter.get('/services', analyticsController.getServices);
