import { describe, expect, it } from 'vitest';
import {
  TargetValidationError,
  escapeRegex,
  isBlockedIp,
  validateTargetUrlSync,
} from '../../src/modules/monitoring/ssrf.js';

describe('isBlockedIp', () => {
  const blocked = [
    '127.0.0.1',
    '127.10.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '192.0.2.1',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '2001:db8::1',
    'not-an-ip',
    '',
  ];

  it.each(blocked)('blocks private/reserved address %s', (address) => {
    expect(isBlockedIp(address)).toBe(true);
  });

  const allowed = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'];
  it.each(allowed)('allows globally routable address %s', (address) => {
    expect(isBlockedIp(address)).toBe(false);
  });

  it('can allow private targets only when the explicit test escape hatch is enabled', () => {
    expect(isBlockedIp('127.0.0.1', { allowPrivateTargets: true })).toBe(false);
    expect(isBlockedIp('not-an-ip', { allowPrivateTargets: true })).toBe(true);
  });
});

describe('validateTargetUrlSync', () => {
  it('normalises valid http/https URLs', () => {
    const url = validateTargetUrlSync('HTTPS://Example.COM/health#fragment');
    expect(url.toString()).toBe('https://example.com/health');
    expect(validateTargetUrlSync('https://example.com').toString()).toBe('https://example.com/');
  });

  const blockedUrls = [
    'http://localhost/health',
    'http://LOCALHOST:8080/',
    'http://app.localhost/',
    'http://service.local/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://metadata/',
    'http://127.0.0.1/',
    'http://127.0.0.1:5099/health',
    'http://10.1.2.3/',
    'http://192.168.0.10/',
    'http://172.16.0.4/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://user:pass@example.com/',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'not a url',
    'http://',
    'https://',
  ];

  it.each(blockedUrls)('rejects dangerous or invalid target %s', (raw) => {
    expect(() => validateTargetUrlSync(raw)).toThrow(TargetValidationError);
  });

  it('allows loopback targets only when explicitly enabled for controlled tests', () => {
    expect(validateTargetUrlSync('http://127.0.0.1:5099/health', { allowPrivateTargets: true }).port).toBe(
      '5099',
    );
  });
});

describe('escapeRegex', () => {
  it('neutralises regex metacharacters used in search queries', () => {
    const pattern = new RegExp(escapeRegex('api.(prod)+'), 'i');
    expect(pattern.test('api.(prod)+')).toBe(true);
    expect(pattern.test('apiXprod')).toBe(false);
  });
});
