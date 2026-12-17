import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { usersRouter } from '../modules/users/users.routes.js';
import { servicesRouter } from '../modules/services/service.routes.js';
import { monitoringRouter } from '../modules/monitoring/monitoring.routes.js';

/**
 * Central API v1 router. Feature module routers are mounted here so the
 * application entrypoint stays free of feature-specific wiring.
 */
export const apiV1Router = Router();

apiV1Router.use(healthRouter);
apiV1Router.use('/auth', authRouter);
apiV1Router.use('/users', usersRouter);
apiV1Router.use('/services', servicesRouter);
apiV1Router.use('/monitoring', monitoringRouter);
