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

export function getDatabaseState(): DatabaseState {
  return STATE_NAMES[mongoose.connection.readyState] ?? 'disconnected';
}

/**
 * Connects Mongoose to MongoDB. Safe to call once per process; repeated calls while
 * connected return the existing connection.
 */
export async function connectDatabase(uri: string = env.mongodbUri): Promise<mongoose.Connection> {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    maxPoolSize: 10,
    minPoolSize: 0,
  });
  logger.info({ database: mongoose.connection.name }, 'MongoDB connected');
  return mongoose.connection;
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected');
  }
}
