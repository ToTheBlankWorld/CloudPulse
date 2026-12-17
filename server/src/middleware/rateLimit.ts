import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';

interface LimiterOptions {
  windowMs: number;
  limit: number;
  message?: string;
}

/**
 * Builds a JSON-returning rate limiter. Exported separately so it can be unit tested
 * without toggling process-wide configuration.
 */
export function createRateLimiter(options: LimiterOptions, enabled = env.rateLimitEnabled): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => !enabled,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: options.message ?? 'Too many requests. Please try again later.',
        },
      });
    },
  });
}

const FIFTEEN_MINUTES = 15 * 60 * 1000;

export const apiRateLimiter = createRateLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: env.apiRateLimitMax,
  message: 'Too many requests. Please slow down and try again shortly.',
});

export const authRateLimiter = createRateLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: env.authRateLimitMax,
  message: 'Too many authentication attempts. Please try again in a few minutes.',
});

// Manual probes hit third-party targets, so keep them deliberately modest per IP.
export const manualCheckRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 20,
  message: 'Too many manual checks. Please wait a moment before checking again.',
});

// Test emails leave the building through the configured SMTP provider; keep them bounded.
export const alertTestRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: 'Too many test alerts requested. Please wait a few minutes before trying again.',
});
