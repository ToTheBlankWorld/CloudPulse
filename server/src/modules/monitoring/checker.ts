import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import { env } from '../../config/env.js';
import { TargetValidationError, isBlockedIp, validateTargetUrlSync } from './ssrf.js';

export const CHECK_STATUSES = ['up', 'degraded', 'down'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const CHECK_ERROR_TYPES = [
  'http_status',
  'timeout',
  'dns',
  'connection',
  'tls',
  'blocked',
  'redirect',
  'invalid_url',
  'network',
] as const;
export type CheckErrorType = (typeof CHECK_ERROR_TYPES)[number];

export const CHECK_TRIGGERS = ['scheduled', 'manual'] as const;
export type CheckTrigger = (typeof CHECK_TRIGGERS)[number];

export interface CheckOutcome {
  status: CheckStatus;
  statusCode: number | null;
  responseTimeMs: number;
  error: string | null;
  errorType: CheckErrorType | null;
  redirectsFollowed: number;
  finalUrl: string | null;
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface CheckOptions {
  /** Hard budget for the entire check (DNS + connect + headers + all redirects). */
  timeoutMs: number;
  /** Reachable responses slower than this are marked `degraded`. */
  slowThresholdMs: number;
  /** Overrides MONITOR_ALLOW_PRIVATE_TARGETS when provided. */
  allowPrivateTargets?: boolean;
  maxRedirects?: number;
  /** Injectable resolver used by tests to simulate DNS answers. */
  resolveHost?: (hostname: string) => Promise<ResolvedAddress[]>;
}

const DEFAULT_MAX_REDIRECTS = 3;
const USER_AGENT = 'CloudPulse-Monitor/1.0 (+https://github.com/ToTheBlankWorld/CloudPulse)';

/** Internal failure carrying a safe, user-facing message and a stable error type. */
class RequestFailure extends Error {
  readonly errorType: CheckErrorType;

  constructor(errorType: CheckErrorType, message: string) {
    super(message);
    this.name = 'RequestFailure';
    this.errorType = errorType;
  }
}

async function defaultResolveHost(hostname: string): Promise<ResolvedAddress[]> {
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  return addresses.map((entry) => ({ address: entry.address, family: entry.family }));
}

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '');
}

function isTlsErrorCode(code: string | undefined): boolean {
  if (!code) return false;
  return (
    code.startsWith('ERR_TLS') ||
    code.startsWith('ERR_SSL') ||
    code.includes('CERT') ||
    code.startsWith('UNABLE_TO_') ||
    code.startsWith('DEPTH_ZERO') ||
    code.startsWith('SELF_SIGNED') ||
    code.startsWith('HOSTNAME_MISMATCH')
  );
}

/** Translates low-level socket/DNS/TLS errors into safe, stable check failures. */
function toRequestFailure(error: unknown, timeoutMs: number): RequestFailure {
  if (error instanceof RequestFailure) return error;
  if (error instanceof TargetValidationError) {
    return new RequestFailure('blocked', error.message);
  }

  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME' || code === 'EAI_FAIL') {
    return new RequestFailure('dns', 'Could not resolve the hostname');
  }
  if (code === 'ECONNREFUSED') {
    return new RequestFailure('connection', 'Connection refused by the target');
  }
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return new RequestFailure('connection', 'The connection was reset by the target');
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EADDRNOTAVAIL') {
    return new RequestFailure('connection', 'The target host is unreachable');
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') {
    return new RequestFailure('timeout', `Request timed out after ${timeoutMs} ms`);
  }
  if (isTlsErrorCode(code)) {
    return new RequestFailure('tls', 'TLS handshake or certificate verification failed');
  }
  return new RequestFailure(
    'network',
    code ? `Network error while contacting the target (${code})` : 'Network error while contacting the target',
  );
}

interface SingleResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | ResolvedAddress[],
  family?: number,
) => void;

/**
 * Performs one HTTP(S) GET without following redirects.
 * - DNS answers are validated at connect time so hostnames resolving to loopback/private/reserved
 *   addresses can never be dialed (every resolved address is checked, not just the first).
 * - Only status line and headers are read; the connection is destroyed immediately afterwards.
 */
function requestOnce(
  url: URL,
  timeoutMs: number,
  remainingMs: number,
  allowPrivateTargets: boolean,
  resolveHost: (hostname: string) => Promise<ResolvedAddress[]>,
): Promise<SingleResponse> {
  return new Promise<SingleResponse>((resolve, reject) => {
    const hostname = stripBrackets(url.hostname);

    const lookup = ((
      lookupHostname: string,
      lookupOptions: unknown,
      maybeCallback?: LookupCallback,
    ): void => {
      const options =
        typeof lookupOptions === 'object' && lookupOptions !== null
          ? (lookupOptions as { all?: boolean })
          : {};
      const callback = (typeof lookupOptions === 'function' ? lookupOptions : maybeCallback) as
        | LookupCallback
        | undefined;
      if (!callback) return;

      const load: Promise<ResolvedAddress[]> =
        net.isIP(stripBrackets(lookupHostname)) !== 0
          ? Promise.resolve([
              {
                address: stripBrackets(lookupHostname),
                family: net.isIP(stripBrackets(lookupHostname)),
              },
            ])
          : resolveHost(stripBrackets(lookupHostname));

      load
        .then((addresses) => {
          if (addresses.length === 0) {
            const error = new Error('No addresses found') as NodeJS.ErrnoException;
            error.code = 'ENOTFOUND';
            callback(error, '');
            return;
          }
          // Reject the connection if ANY resolved address falls outside public unicast space.
          const blocked = addresses.some((entry) =>
            isBlockedIp(entry.address, { allowPrivateTargets }),
          );
          if (blocked) {
            callback(
              new TargetValidationError(
                'The target hostname resolves to a private, loopback or reserved network address',
                'TARGET_BLOCKED_ADDRESS',
              ) as unknown as NodeJS.ErrnoException,
              '',
            );
            return;
          }
          if (options.all) {
            callback(null, addresses.map((entry) => ({ ...entry })));
          } else {
            const first = addresses[0]!;
            callback(null, first.address, first.family);
          }
        })
        .catch((error: unknown) => {
          callback(error as NodeJS.ErrnoException, '');
        });
    }) as unknown as http.RequestOptions['lookup'];

    const transport = url.protocol === 'https:' ? https : http;
    const requestOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port: url.port ? Number(url.port) : undefined,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        Connection: 'close',
      },
      lookup,
      // A fresh connection per check guarantees the validated lookup is used every time.
      agent: false,
    };

    let settled = false;

    function fail(error: RequestFailure): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      request.destroy();
      reject(error);
    }

    const timeout = setTimeout(() => {
      fail(new RequestFailure('timeout', `Request timed out after ${timeoutMs} ms`));
    }, Math.max(1, remainingMs));

    const request = transport.request(requestOptions, (response) => {
      if (settled) {
        response.destroy();
        return;
      }
      settled = true;
      clearTimeout(timeout);
      const statusCode = response.statusCode ?? 0;
      const headers = response.headers;
      // Body content is irrelevant for availability; release resources right away.
      response.destroy();
      request.destroy();
      resolve({ statusCode, headers });
    });

    request.on('error', (error) => fail(toRequestFailure(error, timeoutMs)));

    request.end();
  });
}

function classifyValidationFailure(error: unknown): { errorType: CheckErrorType; message: string } {
  if (error instanceof TargetValidationError) {
    const invalidUrl = error.code === 'URL_INVALID' || error.code === 'URL_PROTOCOL' || error.code === 'URL_CREDENTIALS';
    return { errorType: invalidUrl ? 'invalid_url' : 'blocked', message: error.message };
  }
  return { errorType: 'invalid_url', message: 'Enter a valid URL' };
}

/**
 * Runs a full SSRF-safe availability probe against an HTTP(S) URL.
 * Never throws for target-side problems: every failure is returned as a `down` outcome
 * with a stable `errorType` and a safe user-facing message.
 */
export async function checkUrl(rawUrl: string, options: CheckOptions): Promise<CheckOutcome> {
  const allowPrivateTargets = options.allowPrivateTargets ?? env.monitor.allowPrivateTargets;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const startedAt = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));
  const deadline = startedAt + options.timeoutMs;

  let redirectsFollowed = 0;
  let currentUrl: URL;
  let currentUrlForReport: string | null = null;

  const failed = (
    errorType: CheckErrorType,
    error: string,
    statusCode: number | null = null,
    finalUrl: string | null = currentUrlForReport,
  ): CheckOutcome => ({
    status: 'down',
    statusCode,
    responseTimeMs: elapsed(),
    error,
    errorType,
    redirectsFollowed,
    finalUrl,
  });

  try {
    currentUrl = validateTargetUrlSync(rawUrl, { allowPrivateTargets });
    currentUrlForReport = currentUrl.toString();
  } catch (error) {
    const classified = classifyValidationFailure(error);
    return failed(classified.errorType, classified.message, null, null);
  }

  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return failed('timeout', `Request timed out after ${options.timeoutMs} ms`);
    }

    let response: SingleResponse;
    try {
      response = await requestOnce(
        currentUrl,
        options.timeoutMs,
        remaining,
        allowPrivateTargets,
        resolveHost,
      );
    } catch (error) {
      const failure =
        error instanceof RequestFailure
          ? error
          : toRequestFailure(error, options.timeoutMs);
      return failed(failure.errorType, failure.message);
    }

    const status = response.statusCode;
    const locationHeader = response.headers.location;
    const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;

    if (status >= 300 && status < 400 && location) {
      if (redirectsFollowed >= maxRedirects) {
        return failed('redirect', `Too many redirects (maximum ${maxRedirects})`, status);
      }
      let nextUrl: URL;
      try {
        // Redirect targets are re-validated with the same URL + address policy as the original.
        nextUrl = validateTargetUrlSync(new URL(location, currentUrl).toString(), {
          allowPrivateTargets,
        });
      } catch (error) {
        const classified = classifyValidationFailure(error);
        const errorType: CheckErrorType =
          classified.errorType === 'invalid_url' ? 'invalid_url' : 'blocked';
        return failed(
          errorType,
          errorType === 'blocked' ? 'Redirect target is not allowed' : 'Redirect target is not a valid URL',
          status,
        );
      }
      redirectsFollowed += 1;
      currentUrl = nextUrl;
      currentUrlForReport = nextUrl.toString();
      continue;
    }

    const responseTimeMs = elapsed();
    if (status >= 200 && status < 400) {
      const degraded = responseTimeMs > options.slowThresholdMs;
      return {
        status: degraded ? 'degraded' : 'up',
        statusCode: status,
        responseTimeMs,
        error: null,
        errorType: null,
        redirectsFollowed,
        finalUrl: currentUrl.toString(),
      };
    }

    const statusText = http.STATUS_CODES[status] ?? '';
    return failed(
      'http_status',
      `HTTP ${status}${statusText ? ` ${statusText}` : ''}`,
      status,
      currentUrl.toString(),
    );
  }
}
