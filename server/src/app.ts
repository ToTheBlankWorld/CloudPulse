import express, { type Express } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { AppError, errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { csrfProtection, ensureCsrfCookie } from './middleware/csrf.js';
import { apiRateLimiter } from './middleware/rateLimit.js';
import { healthRouter } from './modules/health/health.routes.js';
import { apiV1Router } from './routes/index.js';

export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  // Trust the first proxy hop in production so rate limiting and secure cookies
  // work correctly behind Render/Vercel-style reverse proxies.
  app.set('trust proxy', env.isProduction ? 1 : false);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        // Non-browser clients (curl, health probes) send no Origin header.
        if (!origin || env.clientOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(403, 'Request origin is not allowed', 'ORIGIN_NOT_ALLOWED'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  if (!env.isTest) {
    app.use(
      pinoHttp({
        logger,
        autoLogging: {
          ignore: (req) => req.url === '/api/health' || req.url === '/api/v1/health',
        },
        customLogLevel: (_req, res, error) => {
          if (error || res.statusCode >= 500) return 'error';
          if (res.statusCode >= 400) return 'warn';
          return 'info';
        },
      }),
    );
  }

  // Public health endpoints (outside versioned API surface for probes).
  app.use('/api', healthRouter);

  // Versioned API: rate limit -> CSRF bootstrap cookie -> CSRF validation -> routes.
  app.use('/api/v1', ensureCsrfCookie, apiRateLimiter, csrfProtection, apiV1Router);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
