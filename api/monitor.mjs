import { createMonitoringScheduleHandler } from '../server/dist/serverless/schedules.js';

/**
 * Private scheduled function (schedule/v1beta trigger only, no public URL).
 * Runs one bounded monitoring tick from the Vercel schedule.
 */
export const POST = createMonitoringScheduleHandler();
