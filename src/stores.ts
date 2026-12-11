import type { Algorithm, StepOutcome } from './algorithms/algorithm';
import { Clock, systemClock } from './clock';

/** Where limiter state lives. Each call runs one algorithm step atomically. */
export interface Store {
  run(algorithm: Algorithm<any>, key: string, params: number[], cost: number): Promise<StepOutcome>;
  delete(key: string): Promise<void>;
}

/** The subset of an ioredis client this package uses (ioredis v5+, including Cluster). */
export interface IoredisLike {
  evalsha(sha1: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
}

/** The subset of a node-redis client this package uses (redis v4+, including cluster). */
export interface NodeRedisLike {
  evalSha(sha1: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del(keys: string | string[]): Promise<number>;
}

export type RedisClient = IoredisLike | NodeRedisLike;

const isNodeRedis = (c: RedisClient): c is NodeRedisLike => typeof (c as NodeRedisLike).evalSha === 'function';
const isNoScript = (err: unknown) => err instanceof Error && /NOSCRIPT/i.test(err.message);

function toOutcome(reply: unknown): StepOutcome {
  if (!Array.isArray(reply) || reply.length !== 4) throw new Error(`unexpected reply from rate limit script: ${JSON.stringify(reply)}`);
  const [allowed, remaining, resetMs, retryAfterMs] = reply.map(Number);
  return { allowed: allowed === 1, remaining, resetMs, retryAfterMs };
}

/**
 * Runs the algorithms as Lua scripts, so each check-and-update is a single atomic step on
 * the Redis server, safe across any number of app instances. Scripts are called by SHA and
 * loaded on the first NOSCRIPT reply (after a restart or SCRIPT FLUSH).
 */
export class RedisStore implements Store {
  constructor(private readonly client: RedisClient) {
    if (!client || (typeof (client as IoredisLike).evalsha !== 'function' && !isNodeRedis(client))) {
      throw new TypeError('RedisStore needs an ioredis or node-redis client');
    }
  }

  async run(algorithm: Algorithm<any>, key: string, params: number[], cost: number): Promise<StepOutcome> {
    const args = [...params, cost].map(String);
    const c = this.client;
    if (isNodeRedis(c)) {
      const options = { keys: [key], arguments: args };
      try {
        return toOutcome(await c.evalSha(algorithm.sha1, options));
      } catch (err) {
        if (!isNoScript(err)) throw err;
        return toOutcome(await c.eval(algorithm.lua, options));
      }
    }
    try {
      return toOutcome(await c.evalsha(algorithm.sha1, 1, key, ...args));
    } catch (err) {
      if (!isNoScript(err)) throw err;
      return toOutcome(await c.eval(algorithm.lua, 1, key, ...args));
    }
  }

  async delete(key: string): Promise<void> {
    const c = this.client;
    if (isNodeRedis(c)) await c.del(key);
    else await c.del(key);
  }
}

interface Entry {
  state: unknown;
  expiresAt: number;
}

/**
 * Keeps state in this process. Use it in tests, or for a single-instance app; it is not
 * shared between processes. Expired keys are dropped lazily and swept every 1,000 calls.
 */
export class MemoryStore implements Store {
  private readonly entries = new Map<string, Entry>();
  private calls = 0;

  constructor(private readonly clock: Clock = systemClock) {}

  async run(algorithm: Algorithm<any>, key: string, params: number[], cost: number): Promise<StepOutcome> {
    const now = this.clock();
    if (++this.calls % 1000 === 0) this.sweep(now);
    const entry = this.entries.get(key);
    const live = entry && entry.expiresAt > now ? entry.state : undefined;
    const step = algorithm.memory(live, now, params, cost);
    this.entries.set(key, { state: step.state, expiresAt: now + step.ttlMs });
    return step.outcome;
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  /** Number of keys currently held, including expired ones not yet swept. */
  get size(): number {
    return this.entries.size;
  }

  sweep(now = this.clock()): void {
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(key);
  }
}
