import type { Request, RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { AppError } from './errorHandler.js';

/**
 * Validates and replaces `req.body` with the parsed result. Unknown keys are rejected
 * by strict schemas so unexpected fields can never reach persistence logic.
 */
export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req, _res, next) => {
    req.body = schema.parse(req.body ?? {}) as Request['body'];
    next();
  };
}

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

export function assertObjectId(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !OBJECT_ID_PATTERN.test(value)) {
    throw new AppError(400, `Invalid ${label}`, 'INVALID_IDENTIFIER');
  }
  return value;
}

/** Parses pagination query params into safe bounded values. */
export function parsePagination(
  query: Record<string, unknown>,
  defaults: { page?: number; limit?: number; maxLimit?: number } = {},
): { page: number; limit: number; skip: number } {
  const maxLimit = defaults.maxLimit ?? 100;
  const rawPage = Number(query.page ?? defaults.page ?? 1);
  const rawLimit = Number(query.limit ?? defaults.limit ?? 20);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), maxLimit)
    : (defaults.limit ?? 20);
  return { page, limit, skip: (page - 1) * limit };
}
