import { defineAlgorithm, LUA_NOW } from './algorithm';

/**
 * Sliding window counter: keeps counts for the current and previous fixed windows and
 * weights the previous one by how much of it still overlaps the sliding window. Smooths
 * out the boundary burst of a fixed window while storing only two counters per key
 * (one Redis hash, so it works in Redis Cluster). The count is an approximation that
 * assumes requests in the previous window were evenly spread.
 */
const lua = `${LUA_NOW}
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local idx = math.floor(now / window)
local into = now - idx * window
local left = window - into
local curr = tonumber(redis.call('HGET', KEYS[1], tostring(idx)) or '0')
local prev = tonumber(redis.call('HGET', KEYS[1], tostring(idx - 1)) or '0')
local weighted = prev * (left / window) + curr
local allowed = 0
local retry = 0
if weighted + cost <= limit then
  allowed = 1
  curr = redis.call('HINCRBY', KEYS[1], tostring(idx), cost)
  weighted = weighted + cost
else
  local excess = weighted + cost - limit
  if prev > 0 and excess <= prev * (left / window) then
    retry = math.ceil(excess * window / prev)
  elseif curr + cost <= limit then
    retry = left
  else
    retry = left + math.ceil((curr + cost - limit) * window / curr)
  end
end
for _, field in ipairs(redis.call('HKEYS', KEYS[1])) do
  local n = tonumber(field)
  if n ~= idx and n ~= idx - 1 then redis.call('HDEL', KEYS[1], field) end
end
local reset = 0
if curr > 0 then reset = left + window elseif prev > 0 then reset = left end
redis.call('PEXPIRE', KEYS[1], left + window)
return {allowed, math.max(math.floor(limit - weighted), 0), reset, retry}
`;

export interface SlidingWindowState {
  idx: number;
  curr: number;
  prev: number;
}

export const slidingWindowAlgorithm = defineAlgorithm<SlidingWindowState>(
  'sliding-window',
  lua,
  (state, now, [limit, windowMs], cost) => {
    const idx = Math.floor(now / windowMs);
    const left = windowMs - (now - idx * windowMs);
    let curr = 0;
    let prev = 0;
    if (state?.idx === idx) {
      curr = state.curr;
      prev = state.prev;
    } else if (state?.idx === idx - 1) {
      prev = state.curr;
    }
    let weighted = prev * (left / windowMs) + curr;
    let allowed = false;
    let retryAfterMs = 0;
    if (weighted + cost <= limit) {
      allowed = true;
      curr += cost;
      weighted += cost;
    } else {
      const excess = weighted + cost - limit;
      if (prev > 0 && excess <= prev * (left / windowMs)) retryAfterMs = Math.ceil((excess * windowMs) / prev);
      else if (curr + cost <= limit) retryAfterMs = left;
      else retryAfterMs = left + Math.ceil(((curr + cost - limit) * windowMs) / curr);
    }
    const resetMs = curr > 0 ? left + windowMs : prev > 0 ? left : 0;
    return {
      state: { idx, curr, prev },
      ttlMs: left + windowMs,
      outcome: { allowed, remaining: Math.max(Math.floor(limit - weighted), 0), resetMs, retryAfterMs },
    };
  },
);
