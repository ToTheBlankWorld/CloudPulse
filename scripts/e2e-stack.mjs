#!/usr/bin/env node
/**
 * Boots the isolated CloudPulse end-to-end stack used by Playwright:
 *
 *   mongodb-memory-server  ->  built API (127.0.0.1:5055)  <-  Vite preview (127.0.0.1:4173)
 *                                        |
 *                         controllable target server (127.0.0.1:5099)
 *
 * Nothing here touches Atlas, real AgentMail delivery or the developer's `.env` secrets:
 * every credential is generated in memory for this process tree only.
 *
 * Prerequisites: `npm run build` (server/dist/server.js and client/dist/index.html).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const serverDir = path.join(rootDir, 'server');
const clientDir = path.join(rootDir, 'client');
const apiEntry = path.join(serverDir, 'dist', 'server.js');
const apiLauncher = path.join(scriptDir, 'e2e-api-entry.mjs');
const clientIndex = path.join(clientDir, 'dist', 'index.html');
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');

const API_PORT = 5055;
const PREVIEW_PORT = 4173;
const TARGET_PORT = 5099;

const API_URL = `http://127.0.0.1:${API_PORT}`;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const TARGET_URL = `http://127.0.0.1:${TARGET_PORT}`;

const otpCaptureDir = mkdtempSync(path.join(os.tmpdir(), 'cloudpulse-e2e-otp-'));
const otpCaptureFile = path.join(otpCaptureDir, 'otp.jsonl');

const verbose = Boolean(process.env.E2E_DEBUG);

if (!existsSync(apiEntry) || !existsSync(clientIndex)) {
  console.error(
    '[e2e-stack] Missing build output. Run "npm run build" before starting the E2E stack.',
  );
  process.exit(1);
}

const log = (message) => console.log(`[e2e-stack] ${message}`);

/** @type {import('node:child_process').ChildProcess[]} */
const children = [];
let mongo;
let targetServer;
let shuttingDown = false;

function trackChild(name, child) {
  children.push(child);
  const ring = [];
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const entry = `[${name}] ${line}`;
      ring.push(entry);
      if (ring.length > 40) ring.shift();
      if (verbose) console.log(entry);
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.error(`[e2e-stack] ${name} exited unexpectedly (code=${code}, signal=${signal})`);
    for (const line of ring) console.error(line);
    void shutdown(1);
  });
  return child;
}

function stopChild(child) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {
    // Process already gone.
  }
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('Shutting down E2E stack…');
  for (const child of children) stopChild(child);
  if (targetServer) {
    targetServer.closeAllConnections?.();
    await new Promise((resolve) => targetServer.close(() => resolve()));
  }
  if (mongo) {
    await mongo.stop().catch(() => undefined);
  }
  rmSync(otpCaptureDir, { recursive: true, force: true });
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGBREAK', () => void shutdown(0));

// --- Controllable monitoring target ------------------------------------------------

const targetState = { mode: 'ok', hits: 0 };

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) throw new Error('Body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

targetServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', TARGET_URL);

  if (url.pathname === '/__control') {
    if (req.method === 'GET') {
      sendJson(res, 200, targetState);
      return;
    }
    if (req.method === 'POST') {
      void (async () => {
        try {
          const body = await readJsonBody(req);
          if (!['ok', 'fail', 'slow'].includes(body?.mode)) {
            sendJson(res, 400, { error: 'mode must be ok, fail or slow' });
            return;
          }
          targetState.mode = body.mode;
          sendJson(res, 200, targetState);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' });
        }
      })();
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  // Local-only OTP capture for the isolated stack (never exposes codes in Production).
  if (url.pathname === '/__otp' && req.method === 'GET') {
    const recipient = (url.searchParams.get('to') ?? '').trim().toLowerCase();
    let otp = null;
    try {
      const lines = readFileSync(otpCaptureFile, 'utf8').split(/\r?\n/).filter(Boolean);
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const message = JSON.parse(lines[index]);
        if (recipient && String(message.to ?? '').toLowerCase() !== recipient) continue;
        const match = /Verification code:\s*(\d{6})/.exec(String(message.text ?? ''));
        if (match) {
          otp = match[1];
          break;
        }
      }
    } catch {
      // No captured messages yet.
    }
    if (!otp) {
      sendJson(res, 404, { error: 'No verification code captured for that recipient' });
      return;
    }
    sendJson(res, 200, { otp });
    return;
  }

  if (url.pathname === '/health' && req.method === 'GET') {
    targetState.hits += 1;
    if (targetState.mode === 'fail') {
      sendJson(res, 503, { status: 'unavailable' });
      return;
    }
    if (targetState.mode === 'slow') {
      setTimeout(() => sendJson(res, 200, { status: 'ok', slow: true }), 1500);
      return;
    }
    sendJson(res, 200, { status: 'ok' });
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

async function listen(server, port, host) {
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

async function waitForHttp(url, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for ${label} at ${url} (${lastError})`);
}

async function main() {
  log('Starting in-memory MongoDB…');
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'cloudpulse_e2e' } });
  const mongoUri = mongo.getUri('cloudpulse_e2e');

  try {
    await listen(targetServer, TARGET_PORT, '127.0.0.1');
  } catch (error) {
    throw new Error(
      `Unable to bind the controllable target on 127.0.0.1:${TARGET_PORT}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  log(`Controllable target ready at ${TARGET_URL}/health`);

  const accessSecret = randomBytes(48).toString('hex');
  const refreshSecret = randomBytes(48).toString('hex');

  const api = trackChild(
    'api',
    spawn(process.execPath, [apiLauncher], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: 'development',
        E2E_OTP_CAPTURE_FILE: otpCaptureFile,
        PORT: String(API_PORT),
        MONGODB_URI: mongoUri,
        JWT_ACCESS_SECRET: accessSecret,
        JWT_REFRESH_SECRET: refreshSecret,
        COOKIE_SECURE: 'false',
        CLIENT_ORIGIN: `${PREVIEW_URL},http://localhost:${PREVIEW_PORT}`,
        RATE_LIMIT_ENABLED: 'true',
        AUTH_RATE_LIMIT_MAX: '1000',
        API_RATE_LIMIT_MAX: '5000',
        MONITOR_ENABLED: 'true',
        MONITOR_TICK_MS: '1000',
        MONITOR_ALLOW_PRIVATE_TARGETS: 'true',
        MONITOR_ALLOWED_INTERVALS: '60,300,900,1800,3600',
        AGENTMAIL_API_KEY: '',
        AGENTMAIL_INBOX_ID: 'cloudpulse@agentmail.to',
        ALERT_EMAIL_ENABLED: 'true',
        LOG_LEVEL: 'warn',
      },
    }),
  );

  await waitForHttp(`${API_URL}/api/health`, 'CloudPulse API', 60_000);
  if (api.exitCode !== null) throw new Error('CloudPulse API exited before becoming ready');
  log(`CloudPulse API ready at ${API_URL}`);

  trackChild(
    'web',
    spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'], {
      cwd: clientDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        API_PROXY_TARGET: API_URL,
      },
    }),
  );

  await waitForHttp(`${PREVIEW_URL}/`, 'CloudPulse web preview', 60_000);
  log(`CloudPulse web preview ready at ${PREVIEW_URL}`);
  log('E2E stack is ready.');
}

main().catch(async (error) => {
  console.error('[e2e-stack] Failed to start:', error instanceof Error ? error.message : error);
  await shutdown(1);
});
