import { FixedWindowLimiter, MemoryStore, rateLimitHeaders } from '../../src';

describe('rateLimitHeaders', () => {
  const limiter = new FixedWindowLimiter({ store: new MemoryStore(), limit: 100, windowMs: 60_000 });

  it('rounds times up to whole seconds and adds Retry-After only when denied', () => {
    expect(rateLimitHeaders(limiter, { allowed: true, limit: 100, remaining: 40, resetMs: 1500, retryAfterMs: 0 }, 'draft-6')).toEqual({
      'RateLimit-Policy': '100;w=60',
      'RateLimit-Limit': '100',
      'RateLimit-Remaining': '40',
      'RateLimit-Reset': '2',
    });
    const denied = rateLimitHeaders(limiter, { allowed: false, limit: 100, remaining: 0, resetMs: 30_000, retryAfterMs: 200 }, false);
    expect(denied).toEqual({ 'Retry-After': '1' });
  });
});
