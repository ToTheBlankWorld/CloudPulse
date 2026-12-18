import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 180000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      RATE_LIMIT_ENABLED: 'false',
      AGENTMAIL_API_KEY: '',
      AGENTMAIL_INBOX_ID: 'cloudpulse@agentmail.to',
      ALERT_EMAIL_ENABLED: 'true',
      JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789abcdef',
      JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef0123456789abcdef',
      CLIENT_ORIGIN: 'http://localhost:5173',
    },
  },
});
