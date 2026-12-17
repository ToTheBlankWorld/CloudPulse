import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { env } from '../../config/env.js';

export class TargetValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = 'TARGET_NOT_ALLOWED') {
    super(message);
    this.name = 'TargetValidationError';
    this.code = code;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa'];

export interface TargetPolicyOptions {
  /**
   * Test-only escape hatch used by local end-to-end tests with a controlled endpoint.
   * Never set MONITOR_ALLOW_PRIVATE_TARGETS=true in production.
   */
  allowPrivateTargets?: boolean;
}

/**
 * Returns true if an IP address is outside globally routable unicast space:
 * loopback, private RFC1918, link-local (incl. cloud metadata 169.254.169.254),
 * CGNAT, multicast, broadcast, documentation/reserved ranges, IPv6 ULA/link-local,
 * IPv4-mapped addresses of blocked IPv4 ranges, 6to4/Teredo etc.
 */
export function isBlockedIp(address: string, options: TargetPolicyOptions = {}): boolean {
  const allowPrivate = options.allowPrivateTargets ?? env.monitor.allowPrivateTargets;
  const cleaned = address.trim().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!ipaddr.isValid(cleaned)) return true;
  if (allowPrivate) return false;

  let parsed: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(cleaned);
  if (parsed.kind() === 'ipv6') {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      parsed = v6.toIPv4Address();
    }
  }
  // Only globally routable unicast addresses are permitted.
  return parsed.range() !== 'unicast';
}

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * Static (synchronous) URL policy check used at registration/update time.
 * It blocks unsupported protocols, embedded credentials, localhost/metadata hostnames,
 * literal private IPs and obfuscated numeric IPv4 forms (normalised by the WHATWG URL parser).
 * Network-level DNS validation happens again at connect time in the monitoring engine.
 */
export function validateTargetUrlSync(rawUrl: string, options: TargetPolicyOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new TargetValidationError(
      'Enter a valid URL, for example https://status.example.com/health',
      'URL_INVALID',
    );
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TargetValidationError('Only http:// and https:// URLs can be monitored', 'URL_PROTOCOL');
  }

  if (url.username || url.password) {
    throw new TargetValidationError('URLs containing embedded credentials are not allowed', 'URL_CREDENTIALS');
  }

  if (!url.hostname) {
    throw new TargetValidationError('The URL must include a hostname', 'URL_INVALID');
  }

  const hostname = normalizeHostname(url.hostname);
  const ipVersion = net.isIP(hostname);

  if (ipVersion !== 0) {
    if (isBlockedIp(hostname, options)) {
      throw new TargetValidationError(
        'This URL points to a private, loopback or reserved network address and cannot be monitored',
        'TARGET_BLOCKED_ADDRESS',
      );
    }
  } else {
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      throw new TargetValidationError(
        'Localhost and cloud metadata hostnames cannot be monitored',
        'TARGET_BLOCKED_HOSTNAME',
      );
    }
    if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      throw new TargetValidationError(
        'Local and internal hostnames cannot be monitored',
        'TARGET_BLOCKED_HOSTNAME',
      );
    }
  }

  url.hash = '';
  if (!url.pathname) url.pathname = '/';
  return url;
}

/** Normalises a validated URL into its canonical stored form. */
export function normalizeTargetUrl(rawUrl: string): string {
  return validateTargetUrlSync(rawUrl).toString();
}

/** Escapes user-provided text for safe use inside a MongoDB $regex filter. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
