import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, message: string, code = 'APP_ERROR', details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ErrorBody = {
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} was not found`,
    },
  };
  res.status(404).json(body);
};

interface MongoLikeError {
  code?: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
  name?: string;
  errors?: Record<string, { message?: string; path?: string }>;
  /** body-parser / http-errors style fields. */
  type?: string;
  status?: number;
  statusCode?: number;
}

function isZodError(error: unknown): error is ZodError {
  return error instanceof ZodError;
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  let statusCode = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'An unexpected error occurred';
  let details: unknown;

  if (error instanceof AppError) {
    statusCode = error.statusCode;
    code = error.code;
    message = error.message;
    details = error.details;
  } else if (isZodError(error)) {
    statusCode = 422;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
    details = error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
  } else if (error instanceof mongoose.Error.CastError) {
    statusCode = 400;
    code = 'INVALID_IDENTIFIER';
    message = `Invalid value for "${error.path}"`;
  } else if (error instanceof mongoose.Error.ValidationError) {
    statusCode = 422;
    code = 'VALIDATION_ERROR';
    message = 'Data validation failed';
    details = Object.values(error.errors).map((item) => ({
      path: item.path,
      message: item.message,
    }));
  } else if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    statusCode = 400;
    code = 'MALFORMED_JSON';
    message = 'Request body contains invalid JSON';
  } else {
    const mongoError = error as MongoLikeError;
    if (mongoError?.type === 'entity.too.large' || mongoError?.status === 413) {
      statusCode = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'Request body is too large';
    } else if (
      mongoError?.type === 'charset.unsupported' ||
      mongoError?.type === 'encoding.unsupported'
    ) {
      statusCode = 415;
      code = 'UNSUPPORTED_MEDIA_TYPE';
      message = 'Request body encoding is not supported';
    } else if (mongoError?.code === 11000) {
      statusCode = 409;
      code = 'CONFLICT';
      message = 'A record with the same unique value already exists';
    }
  }

  const logPayload = {
    err: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error,
    statusCode,
    method: req.method,
    url: req.originalUrl,
  };
  if (statusCode >= 500) {
    logger.error(logPayload, 'Unhandled request error');
  } else {
    logger.warn({ ...logPayload, code }, 'Request failed');
  }

  const body: ErrorBody = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  if (!env.isProduction && statusCode >= 500 && error instanceof Error) {
    // Never expose stack traces in production responses.
    body.error.details = { hint: error.message };
  }
  res.status(statusCode).json(body);
};
