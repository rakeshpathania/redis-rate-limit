# redis-rate-limit

Atomic, distributed rate limiting for Node.js on Redis, with ready-made Express middleware and a NestJS module.

![CI](https://github.com/rakeshpathania/redis-rate-limit/actions/workflows/ci.yml/badge.svg)

- **Three algorithms:** token bucket, sliding window and fixed window
- **Atomic:** each check-and-update is one Lua script on the Redis server, so the limit holds across any number of app instances, with no race between reading and writing the count
- **One clock:** scripts use the Redis server's time, so instances with drifting clocks still agree
- **Either client:** works with [ioredis](https://github.com/redis/ioredis) or [node-redis](https://github.com/redis/node-redis), and an in-memory store for tests
- **Costs:** an expensive request can take more than one unit
- **Standard headers:** `RateLimit-*` (IETF draft 6 or 7) and `Retry-After`
- **Fails open** by default when Redis is down, or closed if you prefer
- **Cluster-safe:** every limiter uses a single key per client
- No runtime dependencies

> Status: 0.1.0, not yet published to npm. Install it from GitHub for now (see below).

## Live demo

**Link coming soon.** Once it's deployed, the demo URL opens a page with buttons that fire bursts of requests at the [example API](examples/express-server.js) and show which ones each limiter lets through, with the `RateLimit` and `Retry-After` headers.

It runs on free hosting, so it sleeps when idle and the first request can take up to a minute.

To deploy your own, the repo includes a [Render Blueprint](render.yaml) for a free web service. It expects a Redis instance named `demo-redis` in the same Render workspace (the [event-ingestion-pipeline](https://github.com/rakeshpathania/event-ingestion-pipeline) Blueprint creates one, since a workspace gets one free instance). Any other Redis works too: set `REDIS_URL`. Behind a proxy, set `TRUST_PROXY` to the number of proxy hops so each client is limited on its own address.

## Install

```bash
npm install github:rakeshpathania/redis-rate-limit ioredis   # or: redis
```

The package builds itself on install. Express and NestJS are optional; only install what you use.

## Quick start: Express

```ts
import express from 'express';
import Redis from 'ioredis';
import { rateLimit, TokenBucketLimiter } from '@rakeshpathania/redis-rate-limit';

const redis = new Redis(process.env.REDIS_URL);
const limiter = new TokenBucketLimiter({ store: redis, capacity: 20, refillPerSecond: 5 });

const app = express();
app.set('trust proxy', 1); // behind a load balancer, so req.ip is the client
app.use('/api', rateLimit({ limiter }));
```

Each client (by IP) can burst 20 requests, then 5 a second. Over the limit it gets:

```http
HTTP/1.1 429 Too Many Requests
RateLimit-Policy: 20;w=4
RateLimit-Limit: 20
RateLimit-Remaining: 0
RateLimit-Reset: 4
Retry-After: 1

{"error":"rate_limited","message":"Too many requests","retryAfterSeconds":1}
```

### Middleware options

| Option | Default | |
|---|---|---|
| `limiter` | required | Any limiter from this package |
| `key(req)` | `req.ip` | Who the limit applies to: an API key, user id, `user:${username}` for logins |
| `cost` | `1` | A number, or `(req) => number` |
| `skip(req)` | none | Return `true` to let a request through uncounted |
| `headers` | `'draft-6'` | `'draft-6'` (`RateLimit-Limit/Remaining/Reset`), `'draft-7'` (combined `RateLimit`), or `false` |
| `onStoreError` | `'open'` | `'open'` lets requests through if Redis fails; `'closed'` answers 503 |
| `onError(err, req)` | none | Log store errors |
| `onLimited(req, res, next, result)` | 429 JSON | Replace the limited response |

Handlers can read the result on `req.rateLimit`. For TypeScript, add it to Express's request type once:

```ts
import type { RateLimitResult } from '@rakeshpathania/redis-rate-limit';
declare module 'express-serve-static-core' {
  interface Request { rateLimit?: RateLimitResult }
}
```

## Quick start: NestJS

```ts
import { Module, Controller, Get, Post } from '@nestjs/common';
import Redis from 'ioredis';
import { FixedWindowLimiter, TokenBucketLimiter } from '@rakeshpathania/redis-rate-limit';
import { RateLimit, RateLimitModule, SkipRateLimit } from '@rakeshpathania/redis-rate-limit/nestjs';

const redis = new Redis(process.env.REDIS_URL);

@Module({
  imports: [
    RateLimitModule.forRoot({
      limiter: new TokenBucketLimiter({ store: redis, capacity: 100, refillPerSecond: 10 }),
      global: true, // every route; leave out to opt in per route
    }),
  ],
})
export class AppModule {}

const loginLimiter = new FixedWindowLimiter({ store: redis, prefix: 'login:', limit: 5, windowMs: 15 * 60_000 });

@Controller()
export class AuthController {
  @Post('login')
  @RateLimit({ limiter: loginLimiter, key: (ctx) => `user:${ctx.switchToHttp().getRequest().body.username}` })
  login() {}

  @Get('reports/export')
  @RateLimit({ cost: 10 }) // uses the module's limiter, but costs 10 units
  export() {}

  @Get('health')
  @SkipRateLimit()
  health() {}
}
```

`RateLimitModule.forRootAsync({ imports, inject, useFactory, global })` builds the options from your config. `@RateLimit()` on a handler wins over one on the controller, which wins over the module default. A request is counted once even if the guard is both global and on the route. The guard sets the same headers and works with the Express and Fastify adapters.

## Using a limiter directly

```ts
const result = await limiter.consume('user:42', 3); // take 3 units
// { allowed, limit, remaining, resetMs, retryAfterMs }

await limiter.reset('user:42'); // e.g. after a successful login
```

Use this for queues, background jobs, outgoing API calls or WebSocket messages.

## Choosing an algorithm

| | Token bucket | Sliding window | Fixed window |
|---|---|---|---|
| Class | `TokenBucketLimiter({ capacity, refillPerSecond })` | `SlidingWindowLimiter({ limit, windowMs })` | `FixedWindowLimiter({ limit, windowMs })` |
| Behaviour | Bursts up to `capacity`, then a steady rate | `limit` per rolling window | `limit` per window that starts at the first request |
| Good for | General API limits | Smooth per-minute or per-hour quotas | Login attempts, simple daily caps |
| Boundary burst | None | Smoothed (approximate) | Up to 2x the limit across a boundary |
| Redis state per key | Hash with 2 fields | Hash with 2 counters | 1 counter |

**Token bucket.** The bucket holds up to `capacity` tokens and refills continuously. A request takes `cost` tokens if it has them. `retryAfterMs` is exactly how long until enough tokens are back.

**Sliding window counter.** Counts for the current and previous fixed windows; the previous count is weighted by how much of it still falls inside the rolling window. This is the approach many large APIs use: memory per key is constant, and the error comes only from assuming requests in the previous window were spread evenly.

**Fixed window.** A counter with an expiry. Denied requests are not counted, so a client that keeps hitting the limit doesn't extend its own block.

In all three, a denied request consumes nothing, and a `cost` above the limit throws a `RangeError` because it could never succeed.

## Stores

```ts
new TokenBucketLimiter({ store: ioredisClient, ... });        // a client is wrapped in a RedisStore
new TokenBucketLimiter({ store: new MemoryStore(), ... });    // tests and single-process apps
```

`RedisStore` calls scripts by SHA and loads them on the first `NOSCRIPT` reply, so it recovers after a Redis restart or `SCRIPT FLUSH`. Every key gets an expiry, so idle clients leave nothing behind.

`MemoryStore` takes an optional clock function, which makes time-based tests deterministic:

```ts
let now = 0;
const limiter = new FixedWindowLimiter({ store: new MemoryStore(() => now), limit: 2, windowMs: 1000 });
```

Give limiters that share a Redis different `prefix` values (default `rl:`). Keys look like `rl:token-bucket:<your key>`.

## Development

```bash
npm install
npm test                           # unit tests, no Redis needed
docker compose up -d redis
npm run test:integration           # against Redis, with both ioredis and node-redis
docker compose up --build          # Redis plus the example API in examples/ on port 3000
```

The integration tests send 50 concurrent requests at a limit of 10 for each algorithm and client, and check that exactly 10 get through. CI runs typecheck, unit and integration tests on Node 20 and 22 with a Redis service, builds the package, checks its contents with `npm pack --dry-run`, and builds the example image.

## License

MIT
