import { createServerlessNodeHandler } from '../server/dist/serverless/api.js';

/**
 * Single Vercel Function serving the Express API for all `/api/*` paths.
 *
 * `vercel.json` rewrites `/api/(.*)` to `/api/index?__path=$1`; the handler restores that path
 * onto `req.url` before the same Express application used by local development and tests sees it.
 * The API imports the compiled server output because the server is authored for NodeNext and the
 * Vercel Node function runtime evaluates entry files without resolving `.js` specifiers back to
 * `.ts`. No permanent Node process or in-process timers run in this function; scheduled monitoring
 * and outbox drains run in separate private schedule-triggered functions.
 */
export default createServerlessNodeHandler();
