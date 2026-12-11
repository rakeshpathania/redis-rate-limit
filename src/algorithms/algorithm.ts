import { createHash } from 'node:crypto';

/** What one atomic step returns, in whole milliseconds and whole units. */
export interface StepOutcome {
  allowed: boolean;
  remaining: number;
  resetMs: number;
  retryAfterMs: number;
}

export interface MemoryStep<S> {
  state: S;
  /** How long the state must be kept; after that it is equivalent to no state. */
  ttlMs: number;
  outcome: StepOutcome;
}

/**
 * An algorithm is written twice: as a Lua script that Redis runs atomically, and as the
 * same logic in TypeScript for the in-memory store. ARGV is always the params followed by
 * the cost; the script returns {allowed (0/1), remaining, resetMs, retryAfterMs}.
 */
export interface Algorithm<S = unknown> {
  readonly name: string;
  readonly lua: string;
  readonly sha1: string;
  memory(state: S | undefined, now: number, params: number[], cost: number): MemoryStep<S>;
}

export function defineAlgorithm<S>(name: string, lua: string, memory: Algorithm<S>['memory']): Algorithm<S> {
  return { name, lua, sha1: createHash('sha1').update(lua).digest('hex'), memory };
}

/** Lua prelude: the Redis server's clock in ms, so every app instance shares one time source. */
export const LUA_NOW = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
`;
