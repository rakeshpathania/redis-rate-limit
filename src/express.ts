import { HeaderStyle, rateLimitHeaders } from './headers';
import type { Limiter, RateLimitResult } from './types';

type MaybePromise<T> = T | Promise<T>;

/** The parts of an Express (or Connect-style) request this middleware reads. */
export interface RequestLike {
  ip?: string;
  socket?: { remoteAddress?: string };
  /** Set by the middleware so handlers can read the result. */
  rateLimit?: RateLimitResult;
}

/** The parts of an Express response this middleware writes. */
export interface ResponseLike {
  setHeader(name: string, value: string): unknown;
  status(code: number): { json(body: unknown): unknown };
}

export type NextLike = (err?: unknown) => void;

export interface RateLimitMiddlewareOptions<Req extends RequestLike = RequestLike, Res extends ResponseLike = ResponseLike> {
  limiter: Limiter;
  /**
   * Who the limit applies to. Default: the client IP (`req.ip`). Behind a proxy or load
   * balancer, set Express's `trust proxy` so req.ip is the client and not the proxy.
   */
  key?: (req: Req) => MaybePromise<string>;
  /** Units this request takes. Default 1. */
  cost?: number | ((req: Req) => MaybePromise<number>);
  /** Return true to let a request through without counting it (health checks, allow-listed clients). */
  skip?: (req: Req) => MaybePromise<boolean>;
  /** Default "draft-6". */
  headers?: HeaderStyle;
  /**
   * What to do when the store fails (for example Redis is down). "open" (default) lets the
   * request through so an outage of the limiter doesn't take the API down with it; "closed"
   * answers 503.
   */
  onStoreError?: 'open' | 'closed';
  /** Called with store errors, for logging. */
  onError?: (err: unknown, req: Req) => void;
  /** Replace the default 429 response. Headers are already set when it runs. */
  onLimited?: (req: Req, res: Res, next: NextLike, result: RateLimitResult) => void;
}

/** Express / Connect middleware. Works with any framework that passes (req, res, next). */
export function rateLimit<Req extends RequestLike = RequestLike, Res extends ResponseLike = ResponseLike>(
  options: RateLimitMiddlewareOptions<Req, Res>,
): (req: Req, res: Res, next: NextLike) => Promise<void> {
  const { limiter } = options;
  const style = options.headers ?? 'draft-6';
  const keyOf = options.key ?? ((req: Req) => req.ip ?? req.socket?.remoteAddress ?? 'unknown');

  return async (req, res, next) => {
    let result: RateLimitResult;
    try {
      if (options.skip && (await options.skip(req))) return next();
      const cost = typeof options.cost === 'function' ? await options.cost(req) : (options.cost ?? 1);
      result = await limiter.consume(await keyOf(req), cost);
    } catch (err) {
      if (err instanceof RangeError || err instanceof TypeError) return next(err); // a bug in the options, not an outage
      options.onError?.(err, req);
      if (options.onStoreError === 'closed') {
        res.status(503).json({ error: 'rate_limiter_unavailable', message: 'Rate limiter unavailable, try again shortly' });
        return;
      }
      return next();
    }

    req.rateLimit = result;
    for (const [name, value] of Object.entries(rateLimitHeaders(limiter, result, style))) res.setHeader(name, value);
    if (result.allowed) return next();
    if (options.onLimited) return options.onLimited(req, res, next, result);
    res.status(429).json({
      error: 'rate_limited',
      message: 'Too many requests',
      retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)),
    });
  };
}
