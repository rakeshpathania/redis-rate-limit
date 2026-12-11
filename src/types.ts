/** The outcome of one call to {@link Limiter.consume}. All times are in milliseconds. */
export interface RateLimitResult {
  /** Whether the request fits within the limit. A denied request consumes nothing. */
  allowed: boolean;
  /** The policy's quota: requests per window, or the bucket capacity. */
  limit: number;
  /** Units left right now, after this request if it was allowed. */
  remaining: number;
  /** Time until the full quota is available again. */
  resetMs: number;
  /** For a denied request, the earliest time a retry with the same cost can succeed; 0 when allowed. */
  retryAfterMs: number;
}

export interface Limiter {
  /** Short name used in key prefixes and the RateLimit-Policy header, e.g. "token-bucket". */
  readonly algorithm: string;
  /** Quota advertised in headers. */
  readonly limit: number;
  /** Window advertised in headers, in seconds. */
  readonly windowSeconds: number;
  /** Atomically checks the limit for `key` and, if allowed, takes `cost` units (default 1). */
  consume(key: string, cost?: number): Promise<RateLimitResult>;
  /** Forgets all state for `key`, e.g. after a successful login. */
  reset(key: string): Promise<void>;
}
