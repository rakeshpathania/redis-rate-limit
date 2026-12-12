// A small Express API showing the three limiters. Run `npm run build` first, then
// `REDIS_URL=redis://localhost:6379 node examples/express-server.js`, or `docker compose up`.
const express = require('express');
const Redis = require('ioredis');
const { rateLimit, TokenBucketLimiter, SlidingWindowLimiter, FixedWindowLimiter } = require('..');

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');

// Every client: bursts of 20, then 5 requests a second.
const api = new TokenBucketLimiter({ store: redis, prefix: 'demo:api:', capacity: 20, refillPerSecond: 5 });
// Searches cost more: 30 units per rolling minute, a search takes 5.
const search = new SlidingWindowLimiter({ store: redis, prefix: 'demo:search:', limit: 30, windowMs: 60_000 });
// Login attempts per username: 5 per 15 minutes.
const login = new FixedWindowLimiter({ store: redis, prefix: 'demo:login:', limit: 5, windowMs: 15 * 60_000 });

// How many proxies sit in front of the app, so req.ip is the client: a number of hops,
// or "true" to take the left-most X-Forwarded-For address (fine for a demo, but a client
// can spoof that header, so count the hops in production).
const trustProxy = process.env.TRUST_PROXY ?? '1';
const app = express();
app.set('trust proxy', trustProxy === 'true' ? true : trustProxy === 'false' ? false : Number(trustProxy));
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// A page with buttons that exercise the limiters from the browser.
const demoPage = require('./demo-page');
app.get('/', (_req, res) => res.type('html').send(demoPage));

app.use('/api', rateLimit({ limiter: api, onError: (err) => console.error('rate limiter error:', err.message) }));

app.get('/api/items', (req, res) => res.json({ items: [1, 2, 3], rateLimit: req.rateLimit }));

app.get('/api/search', rateLimit({ limiter: search, cost: 5 }), (req, res) =>
  res.json({ query: req.query.q ?? '', results: [] }),
);

app.post(
  '/api/login',
  rateLimit({ limiter: login, key: (req) => `user:${String(req.body?.username ?? '').toLowerCase()}`, headers: 'draft-7' }),
  async (req, res) => {
    const ok = req.body?.password === 'demo-password'; // demo only
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });
    await login.reset(`user:${String(req.body.username).toLowerCase()}`); // a successful login clears the counter
    res.json({ ok: true });
  },
);

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => console.log(`example API on :${port}`));
process.on('SIGTERM', () => server.close(() => redis.quit().then(() => process.exit(0))));
