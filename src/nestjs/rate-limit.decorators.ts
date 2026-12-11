import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { RATE_LIMIT_METADATA, RateLimitRouteOptions, SKIP_RATE_LIMIT_METADATA } from './rate-limit.options';
import { RateLimitGuard } from './rate-limit.guard';

/**
 * Rate-limits a handler or every handler in a controller. With no arguments it uses the
 * module's limiter; pass a limiter, key or cost to override them for this route.
 */
export const RateLimit = (options: RateLimitRouteOptions = {}) =>
  applyDecorators(SetMetadata(RATE_LIMIT_METADATA, options), UseGuards(RateLimitGuard));

/** Exempts a handler or controller from a global or controller-level limit. */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT_METADATA, true);
