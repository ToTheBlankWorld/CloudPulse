import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError } from './errorHandler.js';
import { CSRF_COOKIE, CSRF_HEADER, generateCsrfToken, setCsrfCookie } from '../modules/auth/auth.tokens.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Ensures every visitor has a CSRF token cookie (double-submit pattern).
 * The cookie is readable by the SPA so it can echo the value in `X-CSRF-Token`.
 */
export const ensureCsrfCookie: RequestHandler = (req, res, next) => {
  const existing = req.cookies?.[CSRF_COOKIE];
  if (typeof existing === 'string' && existing.length >= 32) {
    res.locals.csrfToken = existing;
  } else {
    res.locals.csrfToken = setCsrfCookie(res, generateCsrfToken());
  }
  next();
};

function tokensMatch(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return crypto.timingSafeEqual(bufferA, bufferB);
}

/**
 * Protects all state-changing API requests with:
 *  1. double-submit CSRF token validation (cookie value must equal X-CSRF-Token header)
 *  2. Origin allowlist validation when a browser sends an Origin header.
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const origin = req.get('origin');
  if (origin && !env.clientOrigins.includes(origin)) {
    next(new AppError(403, 'Request origin is not allowed', 'ORIGIN_NOT_ALLOWED'));
    return;
  }

  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.get(CSRF_HEADER);
  if (
    typeof cookieToken !== 'string' ||
    typeof headerToken !== 'string' ||
    cookieToken.length < 32 ||
    !tokensMatch(cookieToken, headerToken)
  ) {
    next(new AppError(403, 'Missing or invalid CSRF token', 'CSRF_INVALID'));
    return;
  }

  next();
};
