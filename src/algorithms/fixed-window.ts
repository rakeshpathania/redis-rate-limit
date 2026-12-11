import { defineAlgorithm } from './algorithm';

/**
 * Fixed window: a counter that expires `windowMs` after the first request in the window.
 * The cheapest option, but a client can send up to twice the limit across a window boundary.
 * Denied requests are not counted, so a client hammering the limit doesn't extend its block.
 */
const lua = `
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then ttl = window end
if current + cost > limit then
  return {0, math.max(limit - current, 0), ttl, ttl}
end
current = redis.call('INCRBY', KEYS[1], cost)
if redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], window)
end
return {1, limit - current, ttl, 0}
`;

export interface FixedWindowState {
  count: number;
  expiresAt: number;
}

export const fixedWindowAlgorithm = defineAlgorithm<FixedWindowState>('fixed-window', lua, (state, now, [limit, windowMs], cost) => {
  const live = state && state.expiresAt > now ? state : undefined;
  const count = live?.count ?? 0;
  const expiresAt = live?.expiresAt ?? now + windowMs;
  const ttl = expiresAt - now;
  if (count + cost > limit) {
    return {
      state: { count, expiresAt },
      ttlMs: ttl,
      outcome: { allowed: false, remaining: Math.max(limit - count, 0), resetMs: ttl, retryAfterMs: ttl },
    };
  }
  return {
    state: { count: count + cost, expiresAt },
    ttlMs: ttl,
    outcome: { allowed: true, remaining: limit - count - cost, resetMs: ttl, retryAfterMs: 0 },
  };
});
