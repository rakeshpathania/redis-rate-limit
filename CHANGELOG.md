# Changelog

## 0.1.0 (unreleased)

- Token bucket, sliding window and fixed window limiters, each one atomic Lua script on Redis.
- Works with ioredis and node-redis clients, and an in-memory store for tests and single-process apps.
- Express / Connect middleware with draft-6 or draft-7 RateLimit headers, Retry-After, custom keys, costs and skips, and fail-open or fail-closed behaviour when Redis is unavailable.
- NestJS module, guard and `@RateLimit()` / `@SkipRateLimit()` decorators.
