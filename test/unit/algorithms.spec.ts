import { FixedWindowLimiter, MemoryStore, SlidingWindowLimiter, TokenBucketLimiter } from '../../src';

function clock(start = 1_700_000_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe('TokenBucketLimiter', () => {
  it('allows a burst up to capacity, then refills at the rate', async () => {
    const c = clock();
    const limiter = new TokenBucketLimiter({ store: new MemoryStore(c.now), capacity: 5, refillPerSecond: 1 });
    for (let i = 4; i >= 0; i--) {
      const r = await limiter.consume('a');
      expect(r).toMatchObject({ allowed: true, remaining: i, limit: 5 });
    }
    const denied = await limiter.consume('a');
    expect(denied).toMatchObject({ allowed: false, remaining: 0, retryAfterMs: 1000, resetMs: 5000 });

    c.advance(999);
    expect((await limiter.consume('a')).allowed).toBe(false);
    c.advance(1);
    expect((await limiter.consume('a')).allowed).toBe(true);
  });

  it('never refills above capacity', async () => {
    const c = clock();
    const limiter = new TokenBucketLimiter({ store: new MemoryStore(c.now), capacity: 3, refillPerSecond: 10 });
    await limiter.consume('a');
    c.advance(60_000);
    expect((await limiter.consume('a')).remaining).toBe(2);
  });

  it('charges a cost and says how long until it fits', async () => {
    const c = clock();
    const limiter = new TokenBucketLimiter({ store: new MemoryStore(c.now), capacity: 10, refillPerSecond: 2 });
    expect((await limiter.consume('a', 8)).remaining).toBe(2);
    const denied = await limiter.consume('a', 5);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(1500); // needs 3 more tokens at 2/s
    expect(denied.remaining).toBe(2); // a denied request takes nothing
  });

  it('supports fractional refill rates', async () => {
    const c = clock();
    const limiter = new TokenBucketLimiter({ store: new MemoryStore(c.now), capacity: 1, refillPerSecond: 0.5 });
    await limiter.consume('a');
    expect((await limiter.consume('a')).retryAfterMs).toBe(2000);
    expect(limiter.windowSeconds).toBe(2);
  });
});

describe('FixedWindowLimiter', () => {
  it('counts per window from the first request and resets after it', async () => {
    const c = clock();
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(c.now), limit: 3, windowMs: 1000 });
    for (let i = 0; i < 3; i++) expect((await limiter.consume('a')).allowed).toBe(true);
    c.advance(400);
    const denied = await limiter.consume('a');
    expect(denied).toMatchObject({ allowed: false, remaining: 0, retryAfterMs: 600, resetMs: 600 });
    c.advance(600);
    expect(await limiter.consume('a')).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('does not count denied requests', async () => {
    const c = clock();
    const limiter = new FixedWindowLimiter({ store: new MemoryStore(c.now), limit: 2, windowMs: 1000 });
    await limiter.consume('a', 2);
    for (let i = 0; i < 5; i++) await limiter.consume('a');
    c.advance(1000);
    expect((await limiter.consume('a', 2)).allowed).toBe(true);
  });
});

describe('SlidingWindowLimiter', () => {
  it('weights the previous window so a boundary burst is blocked', async () => {
    const c = clock(1_700_000_000_000); // a multiple of 1000, so windows start here
    const limiter = new SlidingWindowLimiter({ store: new MemoryStore(c.now), limit: 10, windowMs: 1000 });
    c.advance(900);
    for (let i = 0; i < 10; i++) expect((await limiter.consume('a')).allowed).toBe(true);
    c.advance(200); // 100 ms into the next window: 90% of the previous 10 still counts
    const r = await limiter.consume('a');
    expect(r.allowed).toBe(true); // 9 + 0 + 1 = 10
    expect(r.remaining).toBe(0);
    const denied = await limiter.consume('a');
    expect(denied.allowed).toBe(false);
    // 9 + 1 + 1 = 11: one unit too many; the previous window loses 1 unit every 100 ms
    expect(denied.retryAfterMs).toBe(100);
    c.advance(100);
    expect((await limiter.consume('a')).allowed).toBe(true);
  });

  it('forgets everything after two windows', async () => {
    const c = clock();
    const limiter = new SlidingWindowLimiter({ store: new MemoryStore(c.now), limit: 2, windowMs: 1000 });
    await limiter.consume('a', 2);
    c.advance(2000);
    expect(await limiter.consume('a', 2)).toMatchObject({ allowed: true, remaining: 0 });
  });

  it('waits into the next window when the current one alone is full', async () => {
    const c = clock(1_700_000_000_000);
    const limiter = new SlidingWindowLimiter({ store: new MemoryStore(c.now), limit: 4, windowMs: 1000 });
    c.advance(250);
    await limiter.consume('a', 4);
    const denied = await limiter.consume('a');
    expect(denied.allowed).toBe(false);
    // Next window starts in 750 ms with prev = 4: one unit frees up 250 ms after that.
    expect(denied.retryAfterMs).toBe(1000);
    c.advance(1000);
    expect((await limiter.consume('a')).allowed).toBe(true);
  });
});

describe('common behaviour', () => {
  const store = new MemoryStore();

  it('keeps keys independent and can reset one', async () => {
    const limiter = new FixedWindowLimiter({ store, limit: 1, windowMs: 60_000 });
    expect((await limiter.consume('x')).allowed).toBe(true);
    expect((await limiter.consume('y')).allowed).toBe(true);
    expect((await limiter.consume('x')).allowed).toBe(false);
    await limiter.reset('x');
    expect((await limiter.consume('x')).allowed).toBe(true);
  });

  it('separates limiters with different prefixes on one store', async () => {
    const a = new FixedWindowLimiter({ store, limit: 1, windowMs: 60_000, prefix: 'a:' });
    const b = new FixedWindowLimiter({ store, limit: 1, windowMs: 60_000, prefix: 'b:' });
    await a.consume('k');
    expect((await b.consume('k')).allowed).toBe(true);
  });

  it.each([
    () => new FixedWindowLimiter({ store, limit: 0, windowMs: 1000 }),
    () => new SlidingWindowLimiter({ store, limit: 1.5, windowMs: 1000 }),
    () => new FixedWindowLimiter({ store, limit: 1, windowMs: -1 }),
    () => new TokenBucketLimiter({ store, capacity: 1, refillPerSecond: 0 }),
    () => new TokenBucketLimiter({ store, capacity: 1, refillPerSecond: Infinity }),
  ])('rejects invalid options (%#)', (make) => {
    expect(make).toThrow(RangeError);
  });

  it('rejects a bad key or cost', async () => {
    const limiter = new FixedWindowLimiter({ store, limit: 5, windowMs: 1000 });
    await expect(limiter.consume('')).rejects.toThrow(TypeError);
    await expect(limiter.consume('k', 0)).rejects.toThrow(RangeError);
    await expect(limiter.consume('k', 6)).rejects.toThrow(/could never succeed/);
  });

  it('expires state in the memory store', async () => {
    const c = clock();
    const mem = new MemoryStore(c.now);
    const limiter = new TokenBucketLimiter({ store: mem, capacity: 2, refillPerSecond: 1 });
    await limiter.consume('a');
    expect(mem.size).toBe(1);
    c.advance(5000);
    mem.sweep();
    expect(mem.size).toBe(0);
  });
});
