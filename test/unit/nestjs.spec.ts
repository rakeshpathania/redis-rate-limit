import { Controller, ExecutionContext, Get, INestApplication, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FixedWindowLimiter, MemoryStore } from '../../src';
import { RateLimit, RateLimitGuard, RateLimitModule, SkipRateLimit } from '../../src/nestjs';

const store = new MemoryStore();
const strict = new FixedWindowLimiter({ store, limit: 1, windowMs: 60_000, prefix: 'strict:' });
const byUser = (ctx: ExecutionContext) => String(ctx.switchToHttp().getRequest().headers['x-user'] ?? 'anon');

@Controller()
class DemoController {
  @Get('open')
  open() {
    return { ok: true };
  }

  @Get('health')
  @SkipRateLimit()
  health() {
    return { ok: true };
  }

  @Get('login')
  @RateLimit({ limiter: strict, key: byUser })
  login() {
    return { ok: true };
  }

  @Get('export')
  @RateLimit({ cost: 2 })
  export() {
    return { ok: true };
  }
}

@Controller('scoped')
@UseGuards(RateLimitGuard)
class ScopedController {
  @Get()
  get() {
    return { ok: true };
  }
}

async function build(global: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      RateLimitModule.forRoot({
        limiter: new FixedWindowLimiter({ store: new MemoryStore(), limit: 3, windowMs: 60_000 }),
        global,
      }),
    ],
    controllers: [DemoController, ScopedController],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  return app;
}

describe('NestJS integration', () => {
  let app: INestApplication;
  afterEach(async () => app?.close());

  it('limits every route when global, and sets headers', async () => {
    app = await build(true);
    const server = app.getHttpServer();
    const first = await request(server).get('/open').expect(200);
    expect(first.headers['ratelimit-remaining']).toBe('2');
    await request(server).get('/open').expect(200);
    await request(server).get('/open').expect(200);
    const limited = await request(server).get('/open').expect(429);
    expect(limited.body.error).toBe('rate_limited');
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('skips routes marked @SkipRateLimit', async () => {
    app = await build(true);
    for (let i = 0; i < 5; i++) await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('uses a route limiter and key from @RateLimit, counted once even with the global guard', async () => {
    app = await build(true);
    const server = app.getHttpServer();
    await request(server).get('/login').set('x-user', 'ana').expect(200);
    await request(server).get('/login').set('x-user', 'ana').expect(429);
    await request(server).get('/login').set('x-user', 'ben').expect(200);
  });

  it('charges a route cost against the module limiter', async () => {
    app = await build(false);
    const server = app.getHttpServer();
    const res = await request(server).get('/export').expect(200);
    expect(res.headers['ratelimit-remaining']).toBe('1');
    await request(server).get('/export').expect(429);
  });

  it('leaves unmarked routes alone when not global, and applies @UseGuards(RateLimitGuard)', async () => {
    app = await build(false);
    const server = app.getHttpServer();
    for (let i = 0; i < 5; i++) await request(server).get('/open').expect(200);
    for (let i = 0; i < 3; i++) await request(server).get('/scoped').expect(200);
    await request(server).get('/scoped').expect(429);
  });

  it('builds from an async factory', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RateLimitModule.forRootAsync({
          global: true,
          useFactory: async () => ({ limiter: new FixedWindowLimiter({ store: new MemoryStore(), limit: 1, windowMs: 1000 }) }),
        }),
      ],
      controllers: [DemoController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    await request(app.getHttpServer()).get('/open').expect(200);
    await request(app.getHttpServer()).get('/open').expect(429);
  });
});
