#!/usr/bin/env node
/**
 * Local compatibility harness for the Vercel entry points.
 *
 * This does NOT use the Vercel CLI, does not link or create a Vercel project and does not
 * deploy anything. It imports the built `api/index.mjs`, `api/monitor.mjs` and
 * `api/alert-outbox.mjs` entry points directly, runs them against an ephemeral
 * mongodb-memory-server, simulates the `vercel.json` `/api/*` rewrite, and invokes the
 * schedule handlers with CloudEvent requests.
 *
 * Run `npm run build -w server` first (or `npm run build`):
 *   node scripts/verify-vercel-local.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://cloudpulse-preview.example.test';
const results = [];
let failed = false;

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  if (!ok) failed = true;
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` - ${detail}` : ''}`);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

function scheduleEvent(executionId, name) {
  return new Request(`https://cloudpulse-preview.example.test/api/${name}`, {
    method: 'POST',
    headers: {
      'ce-specversion': '1.0',
      'ce-type': 'com.vercel.schedule.v1beta',
      'ce-source': 'vercel-schedules',
      'ce-id': executionId,
      'ce-vssscheduledat': new Date().toISOString(),
      'ce-vssscheduleid': `sched-${name}`,
      'ce-vssschedulename': name,
      'ce-vssnamespace': 'default',
      'ce-vssschedulesource': 'static',
      'ce-vssexpression': name === 'monitor' ? '*/15 * * * *' : '*/30 * * * *',
    },
  });
}

function parseSetCookies(response) {
  return typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [];
}

function createApiClient(baseUrl, cookies) {
  return async function api(method, originalPath, options = {}) {
    const [pathname, query = ''] = originalPath.split('?');
    const captured = pathname.replace(/^\/api\//, '');
    const rewritten = `/api/index?__path=${encodeURIComponent(captured)}${query ? `&${query}` : ''}`;

    const headers = new Headers(options.headers ?? {});
    if (options.origin !== null) headers.set('Origin', options.origin ?? ORIGIN);
    const cookieHeader = [...cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    if (cookieHeader) headers.set('Cookie', cookieHeader);
    if (method !== 'GET' && method !== 'HEAD' && options.csrf !== false) {
      const token = cookies.get('cp_csrf');
      if (token) headers.set('X-CSRF-Token', token);
    }
    let body;
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(options.body);
    }

    const response = await fetch(`${baseUrl}${rewritten}`, {
      method,
      headers,
      body,
      redirect: 'manual',
    });
    const setCookies = parseSetCookies(response);
    for (const cookie of setCookies) {
      const [pair, ...attributes] = cookie.split(';').map((part) => part.trim());
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const expired = attributes.some(
        (attribute) => attribute.toLowerCase() === 'max-age=0',
      );
      if (expired) cookies.delete(name);
      else cookies.set(name, value);
    }
    const text = await response.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        // Non-JSON responses keep null; callers assert on the raw text/status.
      }
    }
    return { status: response.status, headers: response.headers, json, text, setCookies };
  };
}

async function main() {
  if (!fs.existsSync(path.join(repoRoot, 'server/dist/serverless/api.js'))) {
    throw new Error('server/dist is missing; run `npm run build -w server` first');
  }

  const vercelConfig = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
  check(
    'installCommand includes devDependencies when Preview sets NODE_ENV=production',
    typeof vercelConfig.installCommand === 'string' &&
      /(?:^|\s)--include=dev(?:\s|$)/.test(vercelConfig.installCommand),
    String(vercelConfig.installCommand),
  );
  check(
    'automatic Git deployments stay disabled until explicitly enabled for release',
    vercelConfig.git?.deploymentEnabled === false,
  );

  const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudpulse-vercel-compat-'));
  const mongo = await MongoMemoryServer.create();
  const originalCwd = process.cwd();
  let handlerServer;
  let targetServer;
  let disconnectDatabase;

  try {
    // Never read the developer's `.env`: run in an empty temp directory and set every
    // runtime value explicitly. All values are ephemeral and never printed.
    process.chdir(tempCwd);
    const mongoUri = mongo.getUri('cloudpulse_vercel_compat');
    process.env.NODE_ENV = 'production';
    process.env.MONGODB_URI = mongoUri;
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
    process.env.JWT_REFRESH_SECRET = crypto.randomBytes(48).toString('hex');
    process.env.CLIENT_ORIGIN = ORIGIN;
    process.env.COOKIE_SECURE = 'true';
    process.env.COOKIE_DOMAIN = '';
    process.env.TRUST_PROXY_HOPS = '1';
    process.env.AUTH_RATE_LIMIT_MAX = '3';
    process.env.API_RATE_LIMIT_MAX = '600';
    process.env.RATE_LIMIT_ENABLED = 'true';
    process.env.MONITOR_ENABLED = 'true';
    process.env.MONITOR_ALLOW_PRIVATE_TARGETS = 'true';
    process.env.MONITOR_CONCURRENCY = '3';
    process.env.MONITOR_TICK_BUDGET_MS = '60000';
    process.env.MONITOR_LEASE_MS = '10000';
    process.env.MONITOR_MAX_SERVICES_PER_TICK = '10';
    process.env.ALERT_OUTBOX_CONCURRENCY = '2';
    process.env.ALERT_OUTBOX_MAX_ALERTS_PER_TICK = '10';
    process.env.ALERT_OUTBOX_TICK_BUDGET_MS = '60000';
    process.env.AGENTMAIL_API_KEY = '';
    process.env.AGENTMAIL_INBOX_ID = 'cloudpulse@agentmail.to';
    process.env.ALERT_EMAIL_ENABLED = 'true';
    process.env.LOG_LEVEL = 'silent';

    let targetHits = 0;
    targetServer = http.createServer((_req, res) => {
      targetHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    const targetPort = await listen(targetServer);

    const apiModule = await import(pathToFileURL(path.join(repoRoot, 'api/index.mjs')).href);
    const monitorModule = await import(pathToFileURL(path.join(repoRoot, 'api/monitor.mjs')).href);
    const outboxModule = await import(
      pathToFileURL(path.join(repoRoot, 'api/alert-outbox.mjs')).href
    );
    const connectionModule = await import(
      pathToFileURL(path.join(repoRoot, 'server/dist/database/connection.js')).href
    );
    const emailSenderModule = await import(
      pathToFileURL(path.join(repoRoot, 'server/dist/modules/alerts/email.sender.js')).href
    );
    let capturedSignupOtp = null;
    emailSenderModule.setOtpEmailSender({
      provider: 'agentmail',
      configured: true,
      skipReason: null,
      async send(message) {
        const match = /Verification code:\s*(\d{6})/.exec(message.text ?? '');
        if (match?.[1]) capturedSignupOtp = match[1];
        return {
          status: 'accepted',
          provider: 'agentmail',
          detail: 'Accepted by the local harness OTP sink (not a real email delivery).',
          errorCode: null,
          messageId: 'msg_vercel_harness_otp',
          threadId: null,
          attempts: 1,
        };
      },
    });

    const { AlertModel, PENDING_DELIVERY_DETAIL } = await import(
      pathToFileURL(path.join(repoRoot, 'server/dist/modules/alerts/alert.model.js')).href
    );
    disconnectDatabase = connectionModule.disconnectDatabase;

    const apiHandler = apiModule.default;
    const monitorHandler = monitorModule.POST;
    const outboxHandler = outboxModule.POST;
    check('api entry points export callable handlers', typeof apiHandler === 'function' && typeof monitorHandler === 'function' && typeof outboxHandler === 'function');

    handlerServer = http.createServer((req, res) => apiHandler(req, res));
    const handlerPort = await listen(handlerServer);
    const baseUrl = `http://127.0.0.1:${handlerPort}`;
    const cookies = new Map();
    const api = createApiClient(baseUrl, cookies);

    // Health and rewrite restoration.
    const health = await api('GET', '/api/health');
    check('rewritten /api/health returns 200', health.status === 200, `status ${health.status}`);
    check('health reports connected DB and Hobby schedule metadata', health.json?.database === 'connected' && health.json?.schedules?.monitoring?.cron === '*/15 * * * *' && health.json?.schedules?.monitoring?.jitterMinutes === 15 && health.json?.schedules?.monitoring?.summary?.includes('15–30 minutes'), JSON.stringify(health.json));
    check('health includes outbox schedule metadata', health.json?.schedules?.alertOutbox?.cron === '*/30 * * * *' && health.json?.schedules?.alertOutbox?.jitterMinutes === 15);

    const directTraversal = await fetch(`${baseUrl}/api/index?__path=..%2Fhealth`);
    check('forwarded dot-segments cannot escape /api', directTraversal.status === 404, `status ${directTraversal.status}`);

    // Security headers, CORS, CSRF bootstrap and cookie flags.
    const evilOrigin = await api('GET', '/api/v1/services', { origin: 'https://evil.example' });
    check('disallowed Origin is rejected by CORS', evilOrigin.status === 403 && evilOrigin.json?.error?.code === 'ORIGIN_NOT_ALLOWED', `${evilOrigin.status} ${evilOrigin.text}`);

    const preflight = await api('OPTIONS', '/api/v1/services', {
      origin: ORIGIN,
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-csrf-token',
      },
    });
    check('allowed CORS preflight succeeds with credentials', preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === ORIGIN && preflight.headers.get('access-control-allow-credentials') === 'true', `status ${preflight.status}`);

    const unauth = await api('GET', '/api/v1/services');
    check('protected route without a session returns 401', unauth.status === 401 && unauth.json?.error?.code === 'UNAUTHENTICATED', `${unauth.status} ${unauth.text}`);

    const csrfBootstrap = await api('GET', '/api/v1/auth/csrf');
    const csrfSetCookie =
      [...unauth.setCookies, ...csrfBootstrap.setCookies].find((cookie) =>
        /^cp_csrf=/.test(cookie),
      ) ?? '';
    check('CSRF bootstrap sets cp_csrf and security headers', csrfBootstrap.status === 200 && /SameSite=Lax/i.test(csrfSetCookie) && /Secure/i.test(csrfSetCookie) && /Path=\//.test(csrfSetCookie) && !/HttpOnly/i.test(csrfSetCookie) && csrfBootstrap.headers.get('x-powered-by') === null && csrfBootstrap.headers.get('x-content-type-options') === 'nosniff' && csrfBootstrap.headers.get('access-control-allow-origin') === ORIGIN, `${csrfBootstrap.status} csrfCookie=${Boolean(csrfSetCookie)}`);

    const email = `vercel-harness-${Date.now()}@example.test`;
    const registerStart = await api('POST', '/api/v1/auth/register', {
      body: { name: 'Vercel Harness', email, password: 'CloudPulse123' },
    });
    const otp = capturedSignupOtp;
    check(
      'registration start through nested rewritten route returns 202 without auth cookies',
      registerStart.status === 202 &&
        registerStart.json?.verificationRequired === true &&
        registerStart.json?.email === email &&
        /^\d{6}$/.test(otp ?? '') &&
        !registerStart.setCookies.some((cookie) => /^cp_access=/.test(cookie) || /^cp_refresh=/.test(cookie)),
      `${registerStart.status} otpCaptured=${/^\d{6}$/.test(otp ?? '')}`,
    );
    const register = await api('POST', '/api/v1/auth/register/verify', {
      body: { email, otp },
    });
    check(
      'registration verification through nested rewritten route returns 201',
      register.status === 201 && typeof register.json?.user?.id === 'string',
      `${register.status} ${register.text}`,
    );
    const userId = register.json?.user?.id;
    const allSetCookies = [
      ...unauth.setCookies,
      ...csrfBootstrap.setCookies,
      ...register.setCookies,
    ];
    const accessCookie = allSetCookies.find((cookie) => /^cp_access=/.test(cookie)) ?? '';
    const refreshCookie = allSetCookies.find((cookie) => /^cp_refresh=/.test(cookie)) ?? '';
    const csrfCookie = allSetCookies.find((cookie) => /^cp_csrf=/.test(cookie)) ?? '';
    check('access and refresh cookies are HttpOnly, Secure and correctly scoped', /HttpOnly/i.test(accessCookie) && /Secure/i.test(accessCookie) && /SameSite=Lax/i.test(accessCookie) && /Path=\//.test(accessCookie) && /HttpOnly/i.test(refreshCookie) && /Secure/i.test(refreshCookie) && /SameSite=Strict/i.test(refreshCookie) && /Path=\/api\/v1\/auth/.test(refreshCookie), `access=${Boolean(accessCookie)} refresh=${Boolean(refreshCookie)} csrf=${Boolean(csrfCookie)}`);

    const missingCsrf = await api('POST', '/api/v1/services', {
      csrf: false,
      body: { name: 'Blocked service', url: `http://127.0.0.1:${targetPort}/blocked` },
    });
    check('mutation without CSRF header returns 403 CSRF_INVALID', missingCsrf.status === 403 && missingCsrf.json?.error?.code === 'CSRF_INVALID', `${missingCsrf.status} ${missingCsrf.text}`);

    const serviceInput = (name, suffix) => ({
      name,
      url: `http://127.0.0.1:${targetPort}/${suffix}`,
      intervalSec: 30,
      timeoutMs: 2000,
      slowThresholdMs: 1500,
    });
    const firstService = await api('POST', '/api/v1/services', {
      body: serviceInput('Vercel Harness One', 'health-1'),
    });
    check('service creation works through the serverless Express app', firstService.status === 201 && Boolean(firstService.json?.service?.id), `${firstService.status} ${firstService.text}`);
    const firstId = firstService.json?.service?.id;

    const listed = await api('GET', '/api/v1/services?limit=10');
    check('nested GET /api/v1/services preserves the query string', listed.status === 200 && listed.json?.items?.length === 1, `${listed.status} ${listed.text}`);

    // Scheduled monitoring function: CloudEvent validation, idempotency and atomic concurrency.
    const invalidSchedule = await monitorHandler(
      new Request('https://cloudpulse-preview.example.test/api/monitor', { method: 'POST' }),
    );
    check('monitor schedule rejects non-CloudEvent requests with 400', invalidSchedule.status === 400, `status ${invalidSchedule.status}`);

    const monitorFirst = await monitorHandler(scheduleEvent('exec-monitor-1', 'monitor'));
    check('monitor schedule invocation returns 200', monitorFirst.status === 200, `status ${monitorFirst.status}`);
    const firstChecks = await api('GET', `/api/v1/services/${firstId}/checks`);
    const firstDetail = await api('GET', `/api/v1/services/${firstId}`);
    check('scheduled tick probed the due service through the real API entry', firstChecks.status === 200 && firstChecks.json?.items?.length === 1 && firstDetail.json?.service?.status === 'operational' && targetHits === 1, `checks=${firstChecks.json?.items?.length} status=${firstDetail.json?.service?.status} hits=${targetHits}`);

    const hitsBeforeDuplicate = targetHits;
    const monitorDuplicate = await monitorHandler(scheduleEvent('exec-monitor-1', 'monitor'));
    check('duplicate executionId is acknowledged without running another tick', monitorDuplicate.status === 200 && targetHits === hitsBeforeDuplicate, `status ${monitorDuplicate.status} hits=${targetHits}`);

    const secondService = await api('POST', '/api/v1/services', {
      body: serviceInput('Vercel Harness Two', 'health-2'),
    });
    const secondId = secondService.json?.service?.id;
    check('second service is created due immediately', secondService.status === 201 && Boolean(secondId), `${secondService.status}`);

    const [concurrentA, concurrentB] = await Promise.all([
      monitorHandler(scheduleEvent('exec-monitor-2', 'monitor')),
      monitorHandler(scheduleEvent('exec-monitor-3', 'monitor')),
    ]);
    const secondChecks = await api('GET', `/api/v1/services/${secondId}/checks`);
    check('two concurrent schedule invocations claim the due service exactly once', concurrentA.status === 200 && concurrentB.status === 200 && secondChecks.json?.items?.length === 1 && targetHits === hitsBeforeDuplicate + 1, `statuses=${concurrentA.status}/${concurrentB.status} checks=${secondChecks.json?.items?.length} hits=${targetHits}`);

    // Scheduled outbox function with the honest unconfigured (skipped) AgentMail path.
    const alertStatus = await api('GET', '/api/v1/alerts/status');
    check('alert status reports outbox schedule and unconfigured provider honestly', alertStatus.status === 200 && alertStatus.json?.outboxSchedule?.cron === '*/30 * * * *' && alertStatus.json?.delivery?.provider === 'none' && alertStatus.json?.delivery?.configured === false, `${alertStatus.status} ${alertStatus.text}`);

    const createQueued = (subject) =>
      AlertModel.create({
        owner: new mongoose.Types.ObjectId(userId),
        service: null,
        incident: null,
        type: 'test',
        channel: 'email',
        recipient: 'cloudpulse@agentmail.to',
        subject,
        textBody: 'queued plain body',
        htmlBody: '<p>queued html body</p>',
        status: 'queued',
        provider: 'agentmail',
        detail: PENDING_DELIVERY_DETAIL,
        errorCode: null,
        attemptCount: 0,
        providerMessageId: null,
        providerThreadId: null,
        acceptedAt: null,
        deliveredAt: null,
        lockedUntil: null,
        lockId: null,
        dedupeKey: null,
      });
    await createQueued('[CloudPulse] Harness alert one');
    const outboxFirst = await outboxHandler(scheduleEvent('exec-outbox-1', 'alert-outbox'));
    const alertsAfterFirst = await api('GET', '/api/v1/alerts?limit=10');
    const firstAlert = alertsAfterFirst.json?.items?.find((alert) => alert.subject === '[CloudPulse] Harness alert one');
    check('outbox schedule processes a queued alert into honest skipped state', outboxFirst.status === 200 && firstAlert?.status === 'skipped' && firstAlert?.provider === 'none' && firstAlert?.deliveredAt === null, `status ${outboxFirst.status} alert=${JSON.stringify(firstAlert)}`);

    await createQueued('[CloudPulse] Harness alert two');
    const outboxDuplicate = await outboxHandler(scheduleEvent('exec-outbox-1', 'alert-outbox'));
    const alertsAfterDuplicate = await api('GET', '/api/v1/alerts?limit=10');
    const secondAlertPending = alertsAfterDuplicate.json?.items?.find((alert) => alert.subject === '[CloudPulse] Harness alert two');
    check('duplicate outbox executionId does not process newly queued alerts', outboxDuplicate.status === 200 && secondAlertPending?.status === 'queued', `status ${outboxDuplicate.status} alertStatus=${secondAlertPending?.status}`);

    const outboxSecond = await outboxHandler(scheduleEvent('exec-outbox-2', 'alert-outbox'));
    const alertsAfterSecond = await api('GET', '/api/v1/alerts?limit=10');
    const secondAlert = alertsAfterSecond.json?.items?.find((alert) => alert.subject === '[CloudPulse] Harness alert two');
    check('next outbox executionId drains the new queued alert without claiming delivery', outboxSecond.status === 200 && secondAlert?.status === 'skipped' && secondAlert?.deliveredAt === null && alertsAfterSecond.json?.items?.every((alert) => alert.status !== 'accepted' && alert.status !== 'delivered'), `status ${outboxSecond.status} alert=${JSON.stringify(secondAlert)}`);

    // Auth rate limiter layered in the same Express app (register start + verify consumed 2 of 3).
    const firstLogin = await api('POST', '/api/v1/auth/login', {
      body: { email, password: 'wrong-password-1' },
    });
    const secondLogin = await api('POST', '/api/v1/auth/login', {
      body: { email, password: 'wrong-password-1' },
    });
    check('rate limiter returns 429 through the serverless API entry', firstLogin.status === 401 && secondLogin.status === 429 && secondLogin.json?.error?.code === 'RATE_LIMITED', `${firstLogin.status}/${secondLogin.status} ${secondLogin.text}`);

    const unknown = await api('GET', '/api/v1/does-not-exist');
    check('unknown nested API route returns the JSON 404 envelope', unknown.status === 404 && unknown.json?.error?.code === 'NOT_FOUND', `${unknown.status} ${unknown.text}`);
  } finally {
    try {
      if (disconnectDatabase) await disconnectDatabase();
      else await mongoose.disconnect();
    } catch {
      // Cleanup errors should not hide a failed compatibility check.
    }
    if (handlerServer) await close(handlerServer);
    if (targetServer) await close(targetServer);
    await mongo.stop().catch(() => undefined);
    process.chdir(originalCwd);
    fs.rmSync(tempCwd, { recursive: true, force: true });
  }

  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} local Vercel entry-point compatibility checks passed.`);
  console.log('No Vercel CLI command, project linking, project creation or deployment was used.');
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error('Local Vercel compatibility harness failed:', error);
  process.exitCode = 1;
});
