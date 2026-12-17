import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { LOG_REDACT_PATHS, loggerOptions } from '../../src/config/logger.js';

describe('logger redaction contract', () => {
  it('redacts cookies, bearer tokens, CSRF headers and password fields from log output', () => {
    const lines: string[] = [];
    const stream = {
      write(line: string) {
        lines.push(line);
      },
    };
    const testLogger = pino({ ...loggerOptions, level: 'info' }, stream);

    testLogger.info(
      {
        req: {
          method: 'POST',
          headers: {
            cookie: 'cp_access=access-secret; cp_refresh=refresh-secret',
            authorization: 'Bearer bearer-secret',
            'x-csrf-token': 'csrf-secret',
            'user-agent': 'vitest',
          },
        },
        password: 'plain-password',
        nested: {
          newPassword: 'new-secret',
          passwordHash: '$2b$10$hash',
          accessToken: 'nested-access',
          refreshToken: 'nested-refresh',
          safe: 'visible-value',
        },
      },
      'redaction probe',
    );

    expect(lines).toHaveLength(1);
    const output = lines[0] as string;
    for (const secret of [
      'access-secret',
      'refresh-secret',
      'bearer-secret',
      'csrf-secret',
      'plain-password',
      'new-secret',
      '$2b$10$hash',
      'nested-access',
      'nested-refresh',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[redacted]');
    expect(output).toContain('visible-value');
    expect(output).toContain('vitest');

    const parsed = JSON.parse(output) as { req: { headers: Record<string, string> } };
    expect(parsed.req.headers.cookie).toBe('[redacted]');
    expect(parsed.req.headers.authorization).toBe('[redacted]');
    expect(parsed.req.headers['x-csrf-token']).toBe('[redacted]');
  });

  it('covers every sensitive field in the exported redaction list', () => {
    expect(LOG_REDACT_PATHS).toEqual(
      expect.arrayContaining([
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        'password',
        '*.password',
        '*.accessToken',
        '*.refreshToken',
      ]),
    );
  });
});
