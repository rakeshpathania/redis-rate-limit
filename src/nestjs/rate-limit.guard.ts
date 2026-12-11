import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { rateLimitHeaders } from '../headers';
import {
  RATE_LIMIT_METADATA,
  RATE_LIMIT_OPTIONS,
  RateLimitModuleOptions,
  RateLimitRouteOptions,
  SKIP_RATE_LIMIT_METADATA,
} from './rate-limit.options';

const CHECKED = Symbol('redis-rate-limit:checked');

interface HttpRequest {
  [CHECKED]?: boolean;
  ip?: string;
  socket?: { remoteAddress?: string };
  rateLimit?: unknown;
}

interface HttpResponse {
  setHeader?(name: string, value: string): unknown; // Express
  header?(name: string, value: string): unknown; // Fastify
}

const defaultKey = (context: ExecutionContext): string => {
  const req = context.switchToHttp().getRequest<HttpRequest>();
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
};

/**
 * Checks the limit for HTTP requests. A @RateLimit() on the handler wins over one on the
 * controller, which wins over the module defaults. Non-HTTP contexts pass through.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_OPTIONS) private readonly options: RateLimitModuleOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    // The guard can be both global and attached by @RateLimit(); count each request once.
    const req = context.switchToHttp().getRequest<HttpRequest>();
    if (req[CHECKED]) return true;
    req[CHECKED] = true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT_METADATA, targets)) return true;

    const route = this.reflector.getAllAndOverride<RateLimitRouteOptions | undefined>(RATE_LIMIT_METADATA, targets) ?? {};
    const limiter = route.limiter ?? this.options.limiter;
    const keyOf = route.key ?? this.options.key ?? defaultKey;

    let result;
    try {
      const cost = typeof route.cost === 'function' ? await route.cost(context) : (route.cost ?? 1);
      result = await limiter.consume(await keyOf(context), cost);
    } catch (err) {
      if (err instanceof RangeError || err instanceof TypeError) throw err;
      this.options.onError?.(err, context);
      if (this.options.onStoreError === 'closed') throw new ServiceUnavailableException('Rate limiter unavailable, try again shortly');
      return true;
    }

    const http = context.switchToHttp();
    req.rateLimit = result;
    const res = http.getResponse<HttpResponse>();
    for (const [name, value] of Object.entries(rateLimitHeaders(limiter, result, this.options.headers ?? 'draft-6'))) {
      if (typeof res.setHeader === 'function') res.setHeader(name, value);
      else res.header?.(name, value);
    }
    if (result.allowed) return true;
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'rate_limited',
        message: 'Too many requests',
        retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
