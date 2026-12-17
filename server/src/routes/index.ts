import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';

/**
 * Central API v1 router. Feature module routers are mounted here so the
 * application entrypoint stays free of feature-specific wiring.
 */
export const apiV1Router = Router();

apiV1Router.use(healthRouter);
