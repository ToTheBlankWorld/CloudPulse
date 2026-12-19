#!/usr/bin/env node
/**
 * Captures the README screenshots from the real, running CloudPulse application.
 *
 * It boots the same isolated stack the Playwright E2E suite uses (`scripts/e2e-stack.mjs`:
 * in-memory MongoDB, built API on 127.0.0.1:5055, Vite preview on 127.0.0.1:4173) plus a
 * small local demo target on 127.0.0.1:5098, registers a throwaway demo account through the
 * UI, creates five services (two real public endpoints and three local demo endpoints that
 * behave as healthy / slow / failing), records real checks and incidents, and screenshots
 * every main page in dark and light themes into `screenshots/`.
 *
 * Nothing here touches Atlas, real AgentMail delivery or the developer's `.env`: the E2E stack generates
 * per-run JWT secrets and points the API at an ephemeral in-memory database.
 *
 * Usage (from the repository root):
 *   npm run screenshots
 * Prerequisites: ports 4173, 5055, 5098 and 5099 free and Playwright Chromium installed.
 * Missing build output is built automatically. Set SCREENSHOTS_DEBUG=1 for child logs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const outDir = path.join(rootDir, 'screenshots');

const apiEntry = path.join(rootDir, 'server', 'dist', 'server.js');
const clientIndex = path.join(rootDir, 'client', 'dist', 'index.html');

const PREVIEW_URL = 'http://127.0.0.1:4173';
const DEMO_TARGET_PORT = 5098;
const DEMO_TARGET_URL = `http://127.0.0.1:${DEMO_TARGET_PORT}`;
const SLOW_DELAY_MS = 420;

const DEMO_EMAIL = 'ava.chen@cloudpulse.dev';
const DEMO_PASSWORD = 'CloudPulse2026';
const DEMO_NAME = 'Ava Chen';

const debug = Boolean(process.env.SCREENSHOTS_DEBUG);
const log = (message) => console.log(`[screenshots] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Local demo target ---------------------------------------------------------------

const DEMO_MODES = new Map([
  ['/api/checkout', 'slow'],
  ['/api/notifications', 'fail'],
  ['/api/reports', 'ok'],
]);

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

const demoTarget = createServer((req, res) => {
  const url = new URL(req.url ?? '/', DEMO_TARGET_URL);

  if (url.pathname === '/__control' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!DEMO_MODES.has(body?.path) || !['ok', 'fail', 'slow'].includes(body?.mode)) {
          sendJson(res, 400, { error: 'Expected { path, mode: ok|fail|slow }' });
          return;
        }
        DEMO_MODES.set(body.path, body.mode);
        sendJson(res, 200, { path: body.path, mode: body.mode });
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
      }
    });
    return;
  }

  const mode = DEMO_MODES.get(url.pathname);
  if (!mode) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  if (mode === 'fail') {
    sendJson(res, 503, { status: 'unavailable', service: url.pathname });
    return;
  }
  if (mode === 'slow') {
    setTimeout(() => sendJson(res, 200, { status: 'ok', slow: true }), SLOW_DELAY_MS);
    return;
  }
  sendJson(res, 200, { status: 'ok' });
});

async function setDemoMode(pathname, mode) {
  const response = await fetch(`${DEMO_TARGET_URL}/__control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: pathname, mode }),
  });
  if (!response.ok) {
    throw new Error(`Unable to switch demo target ${pathname} to ${mode} (HTTP ${response.status})`);
  }
}

// --- Stack lifecycle -----------------------------------------------------------------

let stack = null;
const stackLogs = [];
let browser = null;
let page = null;
const captured = [];

function startStack() {
  stack = spawn(process.execPath, [path.join(scriptDir, 'e2e-stack.mjs')], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, E2E_DEBUG: process.env.SCREENSHOTS_DEBUG ? '1' : '' },
  });
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      stackLogs.push(line);
      if (stackLogs.length > 80) stackLogs.shift();
      if (debug) console.log(line);
    }
  };
  stack.stdout.on('data', record);
  stack.stderr.on('data', record);
}

async function waitForHttp(url, label, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    if (stack && stack.exitCode !== null) {
      throw new Error(`E2E stack exited early (code ${stack.exitCode}):\n${stackLogs.join('\n')}`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label} at ${url} (${lastError})\n${stackLogs.join('\n')}`);
}

function stopStack() {
  if (stack?.pid && stack.exitCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(stack.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      stack.kill('SIGTERM');
    }
  }
}

function ensureBuild() {
  if (existsSync(apiEntry) && existsSync(clientIndex)) return;
  log('Build output missing — running "npm run build"…');
  const result = spawnSync('npm run build', { cwd: rootDir, stdio: 'inherit', shell: true });
  if (result.status !== 0) throw new Error('npm run build failed');
}

// --- Browser helpers -----------------------------------------------------------------

async function launchBrowser() {
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return page;
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}

async function shot(page, name, options = {}) {
  const { settleMs = 450, fullPage = false } = options;
  await settle(page, settleMs);
  await page.screenshot({
    path: path.join(outDir, name),
    fullPage,
    animations: 'disabled',
    caret: 'hide',
  });
  captured.push(name);
  log(`captured ${name}`);
}

async function setStoredTheme(page, theme) {
  await page.evaluate((value) => window.localStorage.setItem('cloudpulse-theme', value), theme);
}

async function api(pathname, { method = 'GET', body } = {}) {
  const result = await page.evaluate(
    async ({ pathname: pathValue, method: methodValue, body: bodyValue }) => {
      const csrf =
        document.cookie
          .split('; ')
          .find((entry) => entry.startsWith('cp_csrf='))
          ?.slice('cp_csrf='.length) ?? '';
      const response = await fetch(`/api/v1${pathValue}`, {
        method: methodValue,
        credentials: 'include',
        headers: {
          ...(bodyValue ? { 'Content-Type': 'application/json' } : {}),
          ...(methodValue !== 'GET' ? { 'x-csrf-token': csrf } : {}),
        },
        body: bodyValue ? JSON.stringify(bodyValue) : undefined,
      });
      const text = await response.text();
      let json;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text };
      }
      return { status: response.status, json };
    },
    { pathname, method, body },
  );
  if (result.status >= 400) {
    throw new Error(`API ${method} ${pathname} → HTTP ${result.status} ${JSON.stringify(result.json)}`);
  }
  return result.json;
}

// --- Main ----------------------------------------------------------------------------

async function main() {
  ensureBuild();
  mkdirSync(outDir, { recursive: true });

  await new Promise((resolve, reject) => {
    demoTarget.once('error', (error) =>
      reject(
        new Error(
          `Unable to bind the demo target on ${DEMO_TARGET_URL}: ${error.message}. Is port ${DEMO_TARGET_PORT} in use?`,
        ),
      ),
    );
    demoTarget.listen(DEMO_TARGET_PORT, '127.0.0.1', resolve);
  });
  log(`Demo target ready at ${DEMO_TARGET_URL}`);

  startStack();
  await waitForHttp(`${PREVIEW_URL}/`, 'CloudPulse web preview');
  await waitForHttp('http://127.0.0.1:5099/__control', 'E2E controllable target');
  log('Isolated stack is ready');

  page = await launchBrowser();

  // 1. Signed-out login page in dark and light themes.
  await page.goto(`${PREVIEW_URL}/login`);
  await page.getByRole('heading', { name: 'Sign in to CloudPulse' }).waitFor();
  await shot(page, '01-login-dark.png');
  await setStoredTheme(page, 'light');
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in to CloudPulse' }).waitFor();
  await shot(page, '02-login-light.png');
  await setStoredTheme(page, 'dark');

  // 2. Register the throwaway demo account through the real UI.
  await page.goto(`${PREVIEW_URL}/register`);
  await page.getByRole('heading', { name: 'Create your CloudPulse account' }).waitFor();
  await page.getByLabel('Full name').fill(DEMO_NAME);
  await page.getByLabel('Email address').fill(DEMO_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByLabel('Confirm password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Verify your email address' }).waitFor();
  await shot(page, '13-register-otp-dark.png');
  const otpResponse = await fetch(
    `http://127.0.0.1:5099/__otp?to=${encodeURIComponent(DEMO_EMAIL)}`,
  );
  if (!otpResponse.ok) {
    throw new Error(`Unable to read the captured demo signup OTP (HTTP ${otpResponse.status})`);
  }
  const { otp } = await otpResponse.json();
  if (!/^\d{6}$/.test(String(otp))) {
    throw new Error('Captured demo signup OTP is malformed');
  }
  await page.getByLabel('Verification code').fill(String(otp));
  await page.getByRole('button', { name: 'Verify and create account' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  log(`Registered demo account ${DEMO_EMAIL}`);

  // 3. Create services: two real public sites plus three local demo endpoints.
  const createService = async (input) =>
    (await api('/services', { method: 'POST', body: input })).service;

  const marketing = await createService({
    name: 'Marketing site',
    url: 'https://example.com',
    intervalSec: 60,
    timeoutMs: 10000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
  });
  const knowledgeBase = await createService({
    name: 'Knowledge base',
    url: 'https://www.wikipedia.org',
    intervalSec: 60,
    timeoutMs: 12000,
    slowThresholdMs: 2000,
    monitoringEnabled: true,
  });
  const checkout = await createService({
    name: 'Checkout API',
    url: `${DEMO_TARGET_URL}/api/checkout`,
    intervalSec: 60,
    timeoutMs: 5000,
    slowThresholdMs: 250,
    monitoringEnabled: true,
  });
  const notifications = await createService({
    name: 'Notifications Worker',
    url: `${DEMO_TARGET_URL}/api/notifications`,
    intervalSec: 60,
    timeoutMs: 5000,
    slowThresholdMs: 1000,
    monitoringEnabled: true,
  });

  // Reports API starts failing (opens an incident), then recovers (auto-resolves it).
  await setDemoMode('/api/reports', 'fail');
  const reports = await createService({
    name: 'Reports API',
    url: `${DEMO_TARGET_URL}/api/reports`,
    intervalSec: 60,
    timeoutMs: 5000,
    slowThresholdMs: 1000,
    monitoringEnabled: true,
  });

  const checkNow = async (service, expected) => {
    const result = await api(`/services/${service.id}/check`, { method: 'POST' });
    if (result.check.status !== expected) {
      throw new Error(
        `Expected ${service.name} check to be "${expected}" but got "${result.check.status}" ` +
          `(status ${result.check.statusCode}, error ${result.check.error ?? 'none'})`,
      );
    }
    return result;
  };

  // The manual-check limiter allows 20 requests per minute per IP; this uses 17.
  const failingReport = await checkNow(reports, 'down');
  await setDemoMode('/api/reports', 'ok');
  const recoveringReport = await checkNow(reports, 'up');
  if (!failingReport.incidentOpened && !failingReport.service.activeIncidentId) {
    log('Note: scheduler opened the Reports API incident before the manual check');
  }
  if (!recoveringReport.incidentResolved) {
    log('Note: scheduler resolved the Reports API incident before the manual check');
  }
  await checkNow(reports, 'up');
  await checkNow(reports, 'up');
  await checkNow(reports, 'up');

  for (let i = 0; i < 3; i += 1) await checkNow(marketing, 'up');
  for (let i = 0; i < 3; i += 1) await checkNow(knowledgeBase, 'up');
  for (let i = 0; i < 4; i += 1) await checkNow(checkout, 'degraded');
  for (let i = 0; i < 3; i += 1) await checkNow(notifications, 'down');

  // 4. Verify the seeded state is what the screenshots are meant to show.
  const services = (await api('/services?limit=100')).items;
  const statusByName = new Map(services.map((service) => [service.name, service.status]));
  const expectedStatuses = {
    'Marketing site': 'operational',
    'Knowledge base': 'operational',
    'Checkout API': 'degraded',
    'Notifications Worker': 'down',
    'Reports API': 'operational',
  };
  for (const [name, expected] of Object.entries(expectedStatuses)) {
    if (statusByName.get(name) !== expected) {
      throw new Error(
        `Service "${name}" is "${statusByName.get(name) ?? 'missing'}" but screenshots expect "${expected}". ` +
          'If a public endpoint (example.com / wikipedia.org) is unreachable from this machine, retry or adjust scripts/capture-screenshots.mjs.',
      );
    }
  }
  const incidents = (await api('/incidents?limit=100')).items;
  const openNotificationIncident = incidents.some(
    (incident) => incident.serviceName === 'Notifications Worker' && incident.active,
  );
  const resolvedReportIncident = incidents.some(
    (incident) => incident.serviceName === 'Reports API' && incident.status === 'resolved',
  );
  if (!openNotificationIncident || !resolvedReportIncident) {
    // Give the scheduler one more tick if it won a race with a manual check.
    await sleep(1500);
    const refreshed = (await api('/incidents?limit=100')).items;
    const openOk = refreshed.some(
      (incident) => incident.serviceName === 'Notifications Worker' && incident.active,
    );
    const resolvedOk = refreshed.some(
      (incident) => incident.serviceName === 'Reports API' && incident.status === 'resolved',
    );
    if (!openOk || !resolvedOk) {
      throw new Error(
        `Unexpected incident state: openNotifications=${openOk}, resolvedReports=${resolvedOk}`,
      );
    }
  }
  const checksTotal = (await api('/monitoring/checks?limit=1')).pagination.total;
  const openCount = incidents.filter((incident) => incident.active).length;
  const resolvedCount = incidents.filter((incident) => incident.status === 'resolved').length;
  log(
    `Seeded 5 services, ${checksTotal} checks, ${incidents.length} incidents (${openCount} active, ${resolvedCount} resolved)`,
  );

  // 5. Capture the authenticated pages.
  await page.goto(`${PREVIEW_URL}/`);
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  await page.getByText('Availability', { exact: true }).first().waitFor();
  await page.getByText('Service health').waitFor();
  await page.getByText('Notifications Worker').first().waitFor();
  await shot(page, '03-overview-dark.png', { settleMs: 1700 });

  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.getByRole('button', { name: 'Switch to dark theme' }).waitFor();
  await shot(page, '04-overview-light.png', { settleMs: 900 });
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await page.getByRole('button', { name: 'Switch to light theme' }).waitFor();

  await page.goto(`${PREVIEW_URL}/services`);
  await page.getByRole('heading', { name: 'Services' }).waitFor();
  await page.getByRole('link', { name: 'Marketing site', exact: true }).waitFor();
  await shot(page, '05-services-dark.png', { settleMs: 700 });

  await page.goto(`${PREVIEW_URL}/services/${checkout.id}`);
  await page.getByRole('heading', { name: 'Checkout API' }).waitFor();
  await page.getByText('Degraded').first().waitFor();
  await shot(page, '06-service-detail-dark.png', { settleMs: 1700 });

  await page.goto(`${PREVIEW_URL}/services/${notifications.id}`);
  await page.getByRole('heading', { name: 'Notifications Worker' }).waitFor();
  await page.getByText('An incident is currently active for this service.').waitFor();
  await shot(page, '07-service-incident-dark.png', { settleMs: 1500 });

  await page.goto(`${PREVIEW_URL}/history`);
  await page.getByRole('heading', { name: 'History' }).waitFor();
  await page.getByText(/Showing \d+/).first().waitFor();
  await shot(page, '08-history-dark.png', { settleMs: 700 });

  await page.goto(`${PREVIEW_URL}/incidents`);
  await page.getByRole('heading', { name: 'Incidents' }).waitFor();
  await page.getByText('Notifications Worker').first().waitFor();
  await shot(page, '09-incidents-dark.png', { settleMs: 700 });

  await page.goto(`${PREVIEW_URL}/analytics`);
  await page.getByRole('heading', { name: 'Analytics' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Marketing site' }).first().waitFor();
  await shot(page, '10-analytics-dark.png', { settleMs: 1800 });

  await page.goto(`${PREVIEW_URL}/settings/alerts`);
  await page.getByRole('heading', { name: 'Alert settings' }).waitFor();
  await page.getByText('Not configured', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Send test email' }).click();
  await page.getByText('Test alert recorded as skipped').first().waitFor();
  const skippedRow = page
    .getByRole('row')
    .filter({ hasText: DEMO_EMAIL })
    .filter({ hasText: 'Skipped' })
    .first();
  await skippedRow.waitFor();
  await skippedRow.evaluate((element) =>
    element.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
  await shot(page, '11-alert-settings-dark.png', { settleMs: 250 });

  await page.goto(`${PREVIEW_URL}/settings`);
  await page.getByRole('heading', { name: 'User settings' }).waitFor();
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.getByRole('button', { name: 'Switch to dark theme' }).waitFor();
  await shot(page, '12-user-settings-light.png', { settleMs: 600 });
}

main()
  .then(() => {
    log(`Done — ${captured.length} screenshots written to screenshots/`);
  })
  .catch((error) => {
    console.error('[screenshots] Failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await browser?.close();
    } catch {
      // Browser already closed.
    }
    stopStack();
    demoTarget.closeAllConnections?.();
    await new Promise((resolve) => demoTarget.close(() => resolve()));
  });
