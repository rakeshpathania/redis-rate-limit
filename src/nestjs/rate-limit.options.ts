import type { ExecutionContext } from '@nestjs/common';
import type { HeaderStyle } from '../headers';
import type { Limiter } from '../types';

type MaybePromise<T> = T | Promise<T>;

export const RATE_LIMIT_OPTIONS = Symbol('RATE_LIMIT_OPTIONS');
export const RATE_LIMIT_METADATA = 'redis-rate-limit:route';
export const SKIP_RATE_LIMIT_METADATA = 'redis-rate-limit:skip';

export interface RateLimitModuleOptions {
  /** Limiter used for every route that doesn't name its own. */
  limiter: Limiter;
  /** Default: the client IP. */
  key?: (context: ExecutionContext) => MaybePromise<string>;
  /** Default "draft-6". */
  headers?: HeaderStyle;
  /** "open" (default) lets requests through when the store fails; "closed" answers 503. */
  onStoreError?: 'open' | 'closed';
  onError?: (err: unknown, context: ExecutionContext) => void;
  /**
   * Apply the guard to every route (registers it as an APP_GUARD). Default false: add
   * @UseGuards(RateLimitGuard) where you want it, or use @RateLimit() on handlers.
   */
  global?: boolean;
}

/** Per-route or per-controller overrides, set with @RateLimit(). */
export interface RateLimitRouteOptions {
  limiter?: Limiter;
  key?: (context: ExecutionContext) => MaybePromise<string>;
  cost?: number | ((context: ExecutionContext) => MaybePromise<number>);
}
