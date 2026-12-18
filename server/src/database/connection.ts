import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

mongoose.set('strictQuery', true);

export type DatabaseState = 'disconnected' | 'connected' | 'connecting' | 'disconnecting';

const STATE_NAMES: Record<number, DatabaseState> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

/**
 * Cached connection attempt shared by concurrent callers and warm serverless invocations.
 * Cleared on failure or when the connection is closed so a later invocation can reconnect.
 */
let connectPromise: Promise<mongoose.Connection> | null = null;

export function getDatabaseState(): DatabaseState {
  return STATE_NAMES[mongoose.connection.readyState] ?? 'disconnected';
}

/**
 * Connects Mongoose to MongoDB. Safe to call concurrently and once per serverless invocation:
 * warm invocations reuse the existing connection and concurrent cold-start callers share one
 * connection attempt. A failed attempt resets the cache so the next call retries cleanly.
 */
export async function connectDatabase(uri: string = env.mongodbUri): Promise<mongoose.Connection> {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  if (connectPromise) return connectPromise;

  const pending = mongoose
    .connect(uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      maxPoolSize: 10,
      minPoolSize: 0,
    })
    .then(() => {
      logger.info({ database: mongoose.connection.name }, 'MongoDB connected');
      return mongoose.connection;
    })
    .catch((error: unknown) => {
      logger.error(
        { err: error instanceof Error ? error.message : 'unknown' },
        'MongoDB connection failed',
      );
      throw error;
    })
    .finally(() => {
      if (connectPromise === pending) connectPromise = null;
    });

  connectPromise = pending;
  return pending;
}

export async function disconnectDatabase(): Promise<void> {
  connectPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected');
  }
}
