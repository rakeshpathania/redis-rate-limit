import express from 'express';
import request from 'supertest';
import { FixedWindowLimiter, Limiter, MemoryStore, rateLimit, RequestLike, TokenBucketLimiter } from '../../src';

function app(middleware: express.RequestHandler) {
  const a = express();
  a.get('/health', (_req, res) => res.send('ok'));
  a.use(middleware);
  a.get('/items', (req, res) => res.json({ remaining: (req as RequestLike).rateLimit?.remaining }));
  a.get('/search', (_req, res) => res.json({ ok: true }));
  return a;
}

const failingLimiter: Limiter = {
  algorithm: 'broken',
  limit: 1,
  windowSeconds: 1,
  consume: async () => {
    throw new Error('ECONNREFUSED');
  },
  reset: async () => undefined,
};

describe('rateLimit middleware', () => {
  it('sets draft-6 headers and answers 429 with Retry-After once the limit is used', async () => {
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(), limit: 2, windowMs: 60_000 });
    const a = app(rateLimit({ limiter }));
    const first = await request(a).get('/items').expect(200);
    expect(first.headers['ratelimit-limit']).toBe('2');
    expect(first.headers['ratelimit-remaining']).toBe('1');
    expect(first.headers['ratelimit-policy']).toBe('2;w=60');
    expect(first.body.remaining).toBe(1);
    await request(a).get('/items').expect(200);
    const limited = await request(a).get('/items').expect(429);
    expect(limited.body.error).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(59);
    expect(limited.headers['ratelimit-remaining']).toBe('0');
  });

  it('can send the combined draft-7 header instead', async () => {
    const limiter = new TokenBucketLimiter({ store: new MemoryStore(), capacity: 10, refillPerSecond: 1 });
    const res = await request(app(rateLimit({ limiter, headers: 'draft-7' }))).get('/items');
    expect(res.headers['ratelimit']).toBe('limit=10, remaining=9, reset=1');
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });

  it('uses a custom key, cost and skip', async () => {
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(), limit: 10, windowMs: 60_000 });
    const a = app(
      rateLimit({
        limiter,
        key: (req) => String(req.headers['x-user'] ?? 'anon'),
        cost: (req) => (req.path === '/search' ? 5 : 1),
        skip: (req) => req.headers['x-internal'] === 'yes',
      }),
    );
    await request(a).get('/search').set('x-user', 'u1').expect(200);
    await request(a).get('/search').set('x-user', 'u1').expect(200);
    await request(a).get('/search').set('x-user', 'u1').expect(429);
    await request(a).get('/search').set('x-user', 'u2').expect(200);
    const skipped = await request(a).get('/search').set('x-user', 'u1').set('x-internal', 'yes').expect(200);
    expect(skipped.headers['ratelimit-limit']).toBeUndefined();
  });

  it('lets requests through when the store fails (fail open) and reports the error', async () => {
    const errors: unknown[] = [];
    const a = app(rateLimit({ limiter: failingLimiter, onError: (err) => errors.push(err) }));
    await request(a).get('/items').expect(200);
    expect(errors).toHaveLength(1);
  });

  it('answers 503 when configured to fail closed', async () => {
    const res = await request(app(rateLimit({ limiter: failingLimiter, onStoreError: 'closed' }))).get('/items');
    expect(res.status).toBe(503);
  });

  it('passes option mistakes to the error handler instead of hiding them', async () => {
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(), limit: 2, windowMs: 1000 });
    const a = app(rateLimit({ limiter, cost: 3 }));
    a.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      res.status(500).json({ message: err.message }),
    );
    const res = await request(a).get('/items');
    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/could never succeed/);
  });

  it('lets onLimited replace the response', async () => {
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(), limit: 1, windowMs: 1000 });
    const a = app(rateLimit({ limiter, onLimited: (_req, res) => res.status(429).json({ custom: true }) }));
    await request(a).get('/items');
    expect((await request(a).get('/items')).body).toEqual({ custom: true });
  });
});
