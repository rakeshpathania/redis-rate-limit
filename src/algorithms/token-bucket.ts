import { defineAlgorithm, LUA_NOW } from './algorithm';

/**
 * Token bucket: holds up to `capacity` tokens, refilled continuously at `rate` tokens per ms.
 * Allows bursts up to the capacity and a steady rate after that. State is two numbers.
 */
const lua = `${LUA_NOW}
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local data = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil or ts == nil then
  tokens = capacity
  ts = now
end
if now > ts then
  tokens = math.min(capacity, tokens + (now - ts) * rate)
  ts = now
end
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) / rate)
end
local reset = math.ceil((capacity - tokens) / rate)
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(ts))
redis.call('PEXPIRE', KEYS[1], math.max(reset, 1))
return {allowed, math.floor(tokens), reset, retry}
`;

export interface TokenBucketState {
  tokens: number;
  ts: number;
}

export const tokenBucketAlgorithm = defineAlgorithm<TokenBucketState>('token-bucket', lua, (state, now, [capacity, rate], cost) => {
  let tokens = state?.tokens ?? capacity;
  let ts = state?.ts ?? now;
  if (now > ts) {
    tokens = Math.min(capacity, tokens + (now - ts) * rate);
    ts = now;
  }
  let allowed = false;
  let retryAfterMs = 0;
  if (tokens >= cost) {
    tokens -= cost;
    allowed = true;
  } else {
    retryAfterMs = Math.ceil((cost - tokens) / rate);
  }
  const resetMs = Math.ceil((capacity - tokens) / rate);
  return {
    state: { tokens, ts },
    ttlMs: Math.max(resetMs, 1),
    outcome: { allowed, remaining: Math.floor(tokens), resetMs, retryAfterMs },
  };
});
