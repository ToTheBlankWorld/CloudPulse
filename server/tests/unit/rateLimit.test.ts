import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRateLimiter } from '../../src/middleware/rateLimit.js';

describe('rate limiter factory', () => {
  it('returns 429 JSON after the configured limit is exceeded', async () => {
    const app = express();
    app.use(
      '/limited',
      createRateLimiter({ windowMs: 60_000, limit: 2, message: 'Slow down' }, true),
      (_req, res) => {
        res.json({ ok: true });
      },
    );

    expect((await request(app).get('/limited')).status).toBe(200);
    expect((await request(app).get('/limited')).status).toBe(200);
    const blocked = await request(app).get('/limited');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toEqual({ code: 'RATE_LIMITED', message: 'Slow down' });
  });

  it('can be disabled for isolated tests', async () => {
    const app = express();
    app.use(
      '/unlimited',
      createRateLimiter({ windowMs: 60_000, limit: 1 }, false),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    for (let i = 0; i < 4; i += 1) {
      expect((await request(app).get('/unlimited')).status).toBe(200);
    }
  });
});
