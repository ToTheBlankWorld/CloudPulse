import http from 'node:http';
import type { AddressInfo } from 'node:net';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkUrl, type CheckOptions } from '../../src/modules/monitoring/checker.js';

let server: http.Server;
let baseUrl: string;
let serverPort: number;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    switch (req.url) {
      case '/ok':
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        break;
      case '/redirect':
        res.writeHead(302, { Location: '/ok' });
        res.end();
        break;
      case '/slow':
        setTimeout(() => {
          res.writeHead(200);
          res.end('slow');
        }, 260);
        break;
      case '/very-slow':
        setTimeout(() => {
          res.writeHead(200);
          res.end('very slow');
        }, 600);
        break;
      case '/error':
        res.writeHead(503, 'Service Unavailable');
        res.end('down');
        break;
      default:
        res.writeHead(404);
        res.end('missing');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverPort = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${serverPort}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  nock.cleanAll();
});

const localOptions: CheckOptions = {
  timeoutMs: 3000,
  slowThresholdMs: 2000,
  allowPrivateTargets: true,
};

describe('checkUrl against a real local HTTP server', () => {
  it('marks a 200 response as up with status code and response time', async () => {
    const outcome = await checkUrl(`${baseUrl}/ok`, localOptions);
    expect(outcome).toMatchObject({
      status: 'up',
      statusCode: 200,
      error: null,
      errorType: null,
      redirectsFollowed: 0,
      finalUrl: `${baseUrl}/ok`,
    });
    expect(outcome.responseTimeMs).toBeGreaterThanOrEqual(0);
    expect(outcome.responseTimeMs).toBeLessThan(2000);
  });

  it('follows a relative redirect and reports the final status', async () => {
    const outcome = await checkUrl(`${baseUrl}/redirect`, localOptions);
    expect(outcome).toMatchObject({
      status: 'up',
      statusCode: 200,
      redirectsFollowed: 1,
      finalUrl: `${baseUrl}/ok`,
    });
  });

  it('marks reachable responses slower than the slow threshold as degraded', async () => {
    const outcome = await checkUrl(`${baseUrl}/slow`, {
      ...localOptions,
      slowThresholdMs: 80,
    });
    expect(outcome.status).toBe('degraded');
    expect(outcome.statusCode).toBe(200);
    expect(outcome.responseTimeMs).toBeGreaterThanOrEqual(200);
    expect(outcome.error).toBeNull();
  });

  it('marks 5xx responses as down with an HTTP status error', async () => {
    const outcome = await checkUrl(`${baseUrl}/error`, localOptions);
    expect(outcome).toMatchObject({
      status: 'down',
      statusCode: 503,
      error: 'HTTP 503 Service Unavailable',
      errorType: 'http_status',
    });
  });

  it('marks other non-success statuses (404) as down', async () => {
    const outcome = await checkUrl(`${baseUrl}/missing`, localOptions);
    expect(outcome).toMatchObject({
      status: 'down',
      statusCode: 404,
      error: 'HTTP 404 Not Found',
      errorType: 'http_status',
    });
  });

  it('aborts requests that exceed the timeout budget', async () => {
    const started = Date.now();
    const outcome = await checkUrl(`${baseUrl}/very-slow`, {
      ...localOptions,
      timeoutMs: 120,
    });
    const elapsed = Date.now() - started;
    expect(outcome.status).toBe('down');
    expect(outcome.statusCode).toBeNull();
    expect(outcome.errorType).toBe('timeout');
    expect(outcome.error).toBe('Request timed out after 120 ms');
    expect(elapsed).toBeLessThan(550);
  });

  it('reports connection refused as a connection failure', async () => {
    // Bind a port, then close it so connections to it are refused.
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const outcome = await checkUrl(`http://127.0.0.1:${closedPort}/`, {
      ...localOptions,
      timeoutMs: 4000,
    });
    expect(outcome.status).toBe('down');
    expect(outcome.errorType).toBe('connection');
    expect(outcome.error).toBe('Connection refused by the target');
  });

  it('blocks loopback targets unless private targets are explicitly allowed', async () => {
    const blocked = await checkUrl(`${baseUrl}/ok`, {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
    });
    expect(blocked.status).toBe('down');
    expect(blocked.statusCode).toBeNull();
    expect(blocked.errorType).toBe('blocked');
    expect(blocked.error).toMatch(/private, loopback or reserved/i);
  });
});

describe('checkUrl SSRF validation on redirects and DNS answers', () => {
  it('blocks redirects to cloud metadata addresses', async () => {
    nock('http://public.example.test')
      .get('/start')
      .reply(302, '', { Location: 'http://169.254.169.254/latest/meta-data/' });

    const outcome = await checkUrl('http://public.example.test/start', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      allowPrivateTargets: false,
    });
    expect(outcome).toMatchObject({
      status: 'down',
      statusCode: 302,
      errorType: 'blocked',
      error: 'Redirect target is not allowed',
      redirectsFollowed: 0,
    });
  });

  it('blocks redirects to localhost hostnames', async () => {
    nock('http://public.example.test')
      .get('/start')
      .reply(302, '', { Location: 'http://localhost:5000/admin' });

    const outcome = await checkUrl('http://public.example.test/start', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
    });
    expect(outcome.errorType).toBe('blocked');
    expect(outcome.error).toBe('Redirect target is not allowed');
  });

  it('follows up to three public redirects', async () => {
    nock('http://public.example.test')
      .get('/r1')
      .reply(302, '', { Location: '/r2' })
      .get('/r2')
      .reply(301, '', { Location: 'http://public.example.test/r3' })
      .get('/r3')
      .reply(307, '', { Location: 'https://other.example.test/final' });

    // Intercept the HTTPS hop as well.
    nock('https://other.example.test').get('/final').reply(200);

    const outcome = await checkUrl('http://public.example.test/r1', {
      timeoutMs: 3000,
      slowThresholdMs: 2000,
    });
    expect(outcome.status).toBe('up');
    expect(outcome.statusCode).toBe(200);
    expect(outcome.redirectsFollowed).toBe(3);
    expect(outcome.finalUrl).toBe('https://other.example.test/final');
  });

  it('fails when more than three redirects are returned', async () => {
    nock('http://public.example.test')
      .get('/r1')
      .reply(302, '', { Location: '/r2' })
      .get('/r2')
      .reply(302, '', { Location: '/r3' })
      .get('/r3')
      .reply(302, '', { Location: '/r4' })
      .get('/r4')
      .reply(302, '', { Location: '/r5' });

    const outcome = await checkUrl('http://public.example.test/r1', {
      timeoutMs: 3000,
      slowThresholdMs: 2000,
    });
    expect(outcome.status).toBe('down');
    expect(outcome.errorType).toBe('redirect');
    expect(outcome.error).toBe('Too many redirects (maximum 3)');
    expect(outcome.redirectsFollowed).toBe(3);
  });

  it('blocks hostnames that resolve to private addresses at connect time', async () => {
    const outcome = await checkUrl('http://internal.example.test/health', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      resolveHost: async () => [{ address: '10.0.0.5', family: 4 }],
    });
    expect(outcome.status).toBe('down');
    expect(outcome.errorType).toBe('blocked');
    expect(outcome.error).toBe(
      'The target hostname resolves to a private, loopback or reserved network address',
    );
    expect(outcome.statusCode).toBeNull();
  });

  it('blocks hostnames when ANY resolved address is private', async () => {
    const outcome = await checkUrl('http://mixed.example.test/health', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      resolveHost: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    });
    expect(outcome.errorType).toBe('blocked');
  });

  it('blocks IPv6 unique-local resolutions', async () => {
    const outcome = await checkUrl('http://v6.example.test/health', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      resolveHost: async () => [{ address: 'fd00::1', family: 6 }],
    });
    expect(outcome.errorType).toBe('blocked');
  });

  it('maps DNS resolution failures to a dns error', async () => {
    const outcome = await checkUrl('http://missing.example.test/health', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      resolveHost: async () => {
        const error = new Error('getaddrinfo ENOTFOUND') as NodeJS.ErrnoException;
        error.code = 'ENOTFOUND';
        throw error;
      },
    });
    expect(outcome.status).toBe('down');
    expect(outcome.errorType).toBe('dns');
    expect(outcome.error).toBe('Could not resolve the hostname');
  });

  it('completes a check when the hostname resolves to a public address', async () => {
    nock('http://public.example.test').get('/health').reply(204);
    const outcome = await checkUrl('http://public.example.test/health', {
      timeoutMs: 2000,
      slowThresholdMs: 2000,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(outcome.status).toBe('up');
    expect(outcome.statusCode).toBe(204);
  });

  it('returns invalid_url for malformed URLs without throwing', async () => {
    const outcome = await checkUrl('not a url', { timeoutMs: 1000, slowThresholdMs: 1000 });
    expect(outcome.status).toBe('down');
    expect(outcome.errorType).toBe('invalid_url');
  });
});
