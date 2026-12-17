import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { manualCheckRateLimiter } from '../../middleware/rateLimit.js';
import * as serviceController from './service.controller.js';
import * as checkController from '../monitoring/check.controller.js';

export const servicesRouter = Router();

servicesRouter.use(requireAuth);

servicesRouter.route('/').get(serviceController.listServices).post(serviceController.createService);

servicesRouter
  .route('/:id')
  .get(serviceController.getService)
  .patch(serviceController.updateService)
  .delete(serviceController.deleteService);

// Monitoring actions and history for a single service.
servicesRouter.post('/:id/check', manualCheckRateLimiter, checkController.runManualCheck);
servicesRouter.get('/:id/checks', checkController.listServiceChecks);
