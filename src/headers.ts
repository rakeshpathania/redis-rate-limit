import type { Limiter, RateLimitResult } from './types';

/**
 * - "draft-6": RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset (seconds), widely understood.
 * - "draft-7": a combined RateLimit header plus RateLimit-Policy, from the IETF httpapi draft.
 * - false: no RateLimit headers (Retry-After is still sent with a 429).
 */
export type HeaderStyle = 'draft-6' | 'draft-7' | false;

export function rateLimitHeaders(limiter: Limiter, result: RateLimitResult, style: HeaderStyle): Record<string, string> {
  const headers: Record<string, string> = {};
  const reset = Math.ceil(result.resetMs / 1000);
  if (style === 'draft-6') {
    headers['RateLimit-Policy'] = `${limiter.limit};w=${limiter.windowSeconds}`;
    headers['RateLimit-Limit'] = String(result.limit);
    headers['RateLimit-Remaining'] = String(result.remaining);
    headers['RateLimit-Reset'] = String(reset);
  } else if (style === 'draft-7') {
    headers['RateLimit-Policy'] = `${limiter.limit};w=${limiter.windowSeconds}`;
    headers['RateLimit'] = `limit=${result.limit}, remaining=${result.remaining}, reset=${reset}`;
  }
  if (!result.allowed) headers['Retry-After'] = String(Math.max(1, Math.ceil(result.retryAfterMs / 1000)));
  return headers;
}
