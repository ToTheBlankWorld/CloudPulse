import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import * as checkController from './check.controller.js';

export const monitoringRouter = Router();

monitoringRouter.use(requireAuth);
monitoringRouter.get('/checks', checkController.listAllChecks);
