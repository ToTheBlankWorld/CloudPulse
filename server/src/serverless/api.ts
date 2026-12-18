import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express, RequestHandler } from 'express';
import { createApp } from '../app.js';
import { logger } from '../config/logger.js';
import { connectDatabase } from '../database/connection.js';
import { AppError } from '../middleware/errorHandler.js';

const API_PATH_PARAM = '__path';

function isHealthRoute(path: string): boolean {
  return path === '/api/health' || path === '/api/v1/health';
}

/**
 * Restores the original request path that `vercel.json` forwards as the `__path` query
 * parameter. The rewrite explicitly carries the captured path so the Express app does not
 * depend on whether the platform preserves `req.url` across a rewrite.
 */
export function restoreRewrittenApiUrl(rawUrl: string): string {
  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex < 0) return rawUrl;

  const rawQuery = rawUrl.slice(queryIndex + 1);
  let forwarded: string | null = null;
  const remaining: string[] = [];
  for (const part of rawQuery.split('&')) {
    if (part === API_PATH_PARAM || part.startsWith(`${API_PATH_PARAM}=`)) {
      if (forwarded === null) {
        const rawValue = part.startsWith(`${API_PATH_PARAM}=`)
          ? part.slice(API_PATH_PARAM.length + 1)
          : '';
        try {
          forwarded = decodeURIComponent(rawValue.replace(/\+/g, ' '));
        } catch {
          forwarded = rawValue;
        }
      }
      continue;
    }
    if (part) remaining.push(part);
  }
  if (forwarded === null) return rawUrl;

  // Encode each segment so an encoded slash or dot-segment in the forwarded value cannot turn
  // into a real path separator or alter which route Express matches.
  const path = forwarded
    .split('/')
    .map((segment) => {
      const encoded = encodeURIComponent(segment);
      return segment === '.' || segment === '..' ? encoded.replace(/\./g, '%2E') : encoded;
    })
    .join('/');
  const query = remaining.join('&');
  return `/api/${path}${query ? `?${query}` : ''}`;
}

export interface ServerlessAppOptions {
  /** Database connector override, used by tests to simulate connection failures. */
  connect?: () => Promise<unknown>;
}

/**
 * Request-scoped connection middleware for the Vercel API function.
 * The cached connection promise is reused across warm invocations and concurrent requests.
 * Health checks still respond with the honest database state; other routes fail with 503.
 */
function createEnsureDatabase(connect: () => Promise<unknown>): RequestHandler {
  return (req, _res, next) => {
    void connect()
      .then(() => next())
      .catch((error: unknown) => {
        logger.error(
          {
            err: error instanceof Error ? error.name : 'unknown',
            method: req.method,
            path: req.path,
          },
          'Database unavailable for serverless request',
        );
        if (isHealthRoute(req.path)) {
          next();
          return;
        }
        next(new AppError(503, 'Database is temporarily unavailable', 'DATABASE_UNAVAILABLE'));
      });
  };
}

/**
 * Builds the Express application used by the single Vercel API function.
 * It preserves the exact same-origin API behaviour as the local server without starting
 * the local scheduler or outbox timers.
 */
export function createServerlessApp(options: ServerlessAppOptions = {}): Express {
  const connect = options.connect ?? (() => connectDatabase());
  return createApp({ preRouteMiddleware: [createEnsureDatabase(connect)] });
}

export type ServerlessNodeHandler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * Node.js request handler used by the Vercel API function entry point. The Express app is built
 * once per warm instance. Boot failures return a generic error instead of crashing the function
 * or leaking configuration details.
 */
export function createServerlessNodeHandler(
  options: ServerlessAppOptions = {},
): ServerlessNodeHandler {
  let app: Express | null = null;
  try {
    app = createServerlessApp(options);
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.name : 'unknown' },
      'Failed to initialize serverless API application',
    );
  }

  return (req, res) => {
    if (!app) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: { code: 'SERVER_MISCONFIGURED', message: 'The API failed to start.' },
        }),
      );
      return;
    }
    req.url = restoreRewrittenApiUrl(req.url ?? '/');
    app(req, res);
  };
}
