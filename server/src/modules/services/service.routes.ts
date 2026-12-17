import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import * as serviceController from './service.controller.js';

export const servicesRouter = Router();

servicesRouter.use(requireAuth);

servicesRouter.route('/').get(serviceController.listServices).post(serviceController.createService);

servicesRouter
  .route('/:id')
  .get(serviceController.getService)
  .patch(serviceController.updateService)
  .delete(serviceController.deleteService);
