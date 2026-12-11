import type { Algorithm } from './algorithms/algorithm';
import { fixedWindowAlgorithm } from './algorithms/fixed-window';
import { slidingWindowAlgorithm } from './algorithms/sliding-window';
import { tokenBucketAlgorithm } from './algorithms/token-bucket';
import { MemoryStore, RedisClient, RedisStore, Store } from './stores';
import type { Limiter, RateLimitResult } from './types';

interface CommonOptions {
  /** A Store, or an ioredis / node-redis client to wrap in a RedisStore. */
  store: Store | RedisClient;
  /** Prepended to every key. Default "rl:". Use a different prefix per limiter that shares a key space. */
  prefix?: string;
}

export interface WindowOptions extends CommonOptions {
  /** Requests (or cost units) allowed per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface TokenBucketOptions extends CommonOptions {
  /** Bucket size: the largest burst allowed. */
  capacity: number;
  /** Tokens added per second. May be fractional, e.g. 0.5 for one every two seconds. */
  refillPerSecond: number;
}

function positiveInt(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer, got ${value}`);
}

function toStore(store: Store | RedisClient): Store {
  if (store instanceof RedisStore || store instanceof MemoryStore) return store;
  if (typeof (store as Store).run === 'function' && typeof (store as Store).delete === 'function') return store as Store;
  return new RedisStore(store as RedisClient);
}

abstract class BaseLimiter implements Limiter {
  abstract readonly algorithm: string;
  abstract readonly limit: number;
  abstract readonly windowSeconds: number;
  protected abstract readonly impl: Algorithm<any>;
  protected abstract params(): number[];
  private readonly store: Store;
  private readonly prefix: string;

  constructor(options: CommonOptions) {
    this.store = toStore(options.store);
    this.prefix = options.prefix ?? 'rl:';
  }

  async consume(key: string, cost = 1): Promise<RateLimitResult> {
    if (typeof key !== 'string' || key.length === 0) throw new TypeError('rate limit key must be a non-empty string');
    positiveInt('cost', cost);
    if (cost > this.limit) throw new RangeError(`cost ${cost} is larger than the limit ${this.limit} and could never succeed`);
    const outcome = await this.store.run(this.impl, this.fullKey(key), this.params(), cost);
    return { ...outcome, limit: this.limit };
  }

  async reset(key: string): Promise<void> {
    await this.store.delete(this.fullKey(key));
  }

  private fullKey(key: string): string {
    return `${this.prefix}${this.algorithm}:${key}`;
  }
}

/** Bursts up to `capacity`, then a steady `refillPerSecond`. A good default for APIs. */
export class TokenBucketLimiter extends BaseLimiter {
  readonly algorithm = 'token-bucket';
  readonly limit: number;
  readonly windowSeconds: number;
  protected readonly impl = tokenBucketAlgorithm;
  private readonly ratePerMs: number;

  constructor(options: TokenBucketOptions) {
    super(options);
    positiveInt('capacity', options.capacity);
    if (!(options.refillPerSecond > 0) || !Number.isFinite(options.refillPerSecond)) {
      throw new RangeError(`refillPerSecond must be a positive number, got ${options.refillPerSecond}`);
    }
    this.limit = options.capacity;
    this.ratePerMs = options.refillPerSecond / 1000;
    this.windowSeconds = Math.ceil(options.capacity / options.refillPerSecond);
  }

  protected params(): number[] {
    return [this.limit, this.ratePerMs];
  }
}

abstract class WindowLimiter extends BaseLimiter {
  readonly limit: number;
  readonly windowSeconds: number;
  private readonly windowMs: number;

  constructor(options: WindowOptions) {
    super(options);
    positiveInt('limit', options.limit);
    positiveInt('windowMs', options.windowMs);
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.windowSeconds = Math.ceil(options.windowMs / 1000);
  }

  protected params(): number[] {
    return [this.limit, this.windowMs];
  }
}

/** `limit` per rolling `windowMs`, smoothed across window boundaries. */
export class SlidingWindowLimiter extends WindowLimiter {
  readonly algorithm = 'sliding-window';
  protected readonly impl = slidingWindowAlgorithm;
}

/** `limit` per fixed `windowMs`, counted from the first request. Cheapest; allows boundary bursts. */
export class FixedWindowLimiter extends WindowLimiter {
  readonly algorithm = 'fixed-window';
  protected readonly impl = fixedWindowAlgorithm;
}
