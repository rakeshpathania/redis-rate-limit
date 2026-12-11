import Redis from 'ioredis';
import { createClient } from 'redis';
import { FixedWindowLimiter, Limiter, RedisClient, RedisStore, SlidingWindowLimiter, TokenBucketLimiter } from '../../src';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Admin = { flush(): Promise<void>; pttl(key: string): Promise<number>; keys(pattern: string): Promise<string[]> };

const clients: Array<[string, () => Promise<{ client: RedisClient; admin: Admin; close: () => Promise<void> }>]> = [
  [
    'ioredis',
    async () => {
      const client = new Redis(REDIS_URL);
      return {
        client,
        admin: {
          flush: async () => void (await client.script('FLUSH')),
          pttl: (k) => client.pttl(k),
          keys: (p) => client.keys(p),
        },
        close: async () => void (await client.quit()),
      };
    },
  ],
  [
    'node-redis',
    async () => {
      const client = createClient({ url: REDIS_URL });
      await client.connect();
      return {
        client: client as unknown as RedisClient,
        admin: {
          flush: async () => void (await client.scriptFlush()),
          pttl: (k) => client.pTTL(k),
          keys: (p) => client.keys(p),
        },
        close: async () => void (await client.quit()),
      };
    },
  ],
];

describe.each(clients)('with %s', (name, connect) => {
  let conn: Awaited<ReturnType<typeof connect>>;
  let prefix: string;

  beforeAll(async () => {
    conn = await connect();
  });
  afterAll(async () => conn.close());
  beforeEach(() => {
    prefix = `test:${name}:${Date.now()}:${Math.random().toString(36).slice(2)}:`;
  });

  const makers: Array<[string, (p: string) => Limiter]> = [
    ['token bucket', (p) => new TokenBucketLimiter({ store: conn.client, prefix: p, capacity: 10, refillPerSecond: 0.01 })],
    ['sliding window', (p) => new SlidingWindowLimiter({ store: conn.client, prefix: p, limit: 10, windowMs: 60_000 })],
    ['fixed window', (p) => new FixedWindowLimiter({ store: conn.client, prefix: p, limit: 10, windowMs: 60_000 })],
  ];

  describe.each(makers)('%s', (_label, make) => {
    it('allows exactly the limit under 50 concurrent requests', async () => {
      const limiter = make(prefix);
      const results = await Promise.all(Array.from({ length: 50 }, () => limiter.consume('user-1')));
      expect(results.filter((r) => r.allowed)).toHaveLength(10);
      const denied = results.find((r) => !r.allowed)!;
      expect(denied.remaining).toBe(0);
      expect(denied.retryAfterMs).toBeGreaterThan(0);
    });

    it('keeps keys apart and resets one', async () => {
      const limiter = make(prefix);
      await limiter.consume('a', 10);
      expect((await limiter.consume('a')).allowed).toBe(false);
      expect((await limiter.consume('b')).allowed).toBe(true);
      await limiter.reset('a');
      expect((await limiter.consume('a')).allowed).toBe(true);
    });

    it('sets an expiry on every key it writes', async () => {
      const limiter = make(prefix);
      await limiter.consume('ttl-check');
      const keys = await conn.admin.keys(`${prefix}*`);
      expect(keys).toHaveLength(1);
      expect(await conn.admin.pttl(keys[0])).toBeGreaterThan(0);
    });

    it('reloads its script after SCRIPT FLUSH', async () => {
      const limiter = make(prefix);
      await limiter.consume('s');
      await conn.admin.flush();
      expect((await limiter.consume('s')).allowed).toBe(true);
    });
  });

  it('refills a token bucket over time', async () => {
    const limiter = new TokenBucketLimiter({ store: conn.client, prefix, capacity: 2, refillPerSecond: 20 });
    await limiter.consume('r', 2);
    const denied = await limiter.consume('r');
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(50);
    await sleep(120);
    expect((await limiter.consume('r')).allowed).toBe(true);
  });

  it('opens a fixed window again after it expires', async () => {
    const limiter = new FixedWindowLimiter({ store: conn.client, prefix, limit: 1, windowMs: 150 });
    await limiter.consume('w');
    expect((await limiter.consume('w')).allowed).toBe(false);
    await sleep(200);
    expect((await limiter.consume('w')).allowed).toBe(true);
  });

  it('wraps a raw client in a RedisStore', () => {
    expect(new RedisStore(conn.client)).toBeInstanceOf(RedisStore);
    expect(() => new RedisStore({} as RedisClient)).toThrow(TypeError);
  });
});

describe('shared between instances', () => {
  it('enforces one limit across two separate connections', async () => {
    const a = new Redis(REDIS_URL);
    const b = createClient({ url: REDIS_URL });
    await b.connect();
    try {
      const prefix = `test:shared:${Date.now()}:`;
      const one = new SlidingWindowLimiter({ store: a, prefix, limit: 20, windowMs: 60_000 });
      const two = new SlidingWindowLimiter({ store: b as unknown as RedisClient, prefix, limit: 20, windowMs: 60_000 });
      const results = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? one : two).consume('shared')));
      expect(results.filter((r) => r.allowed)).toHaveLength(20);
    } finally {
      await a.quit();
      await b.quit();
    }
  });
});
