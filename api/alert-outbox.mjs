import { createOutboxScheduleHandler } from '../server/dist/serverless/schedules.js';

/**
 * Private scheduled function (schedule/v1beta trigger only, no public URL).
 * Drains the persistent alert outbox with bounded concurrency and lease fencing.
 */
export const POST = createOutboxScheduleHandler();
