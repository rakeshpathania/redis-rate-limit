// The page served at GET / by express-server.js: buttons that fire requests at the
// example API from the browser and show which ones the limiters let through.
module.exports = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>redis-rate-limit · live demo</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1f24; --muted:#59636e; --bg:#fff; --code:#f4f6f8; --line:#d8dee4; --accent:#0969da; --ok:#1a7f37; --no:#cf222e; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#9198a1; --bg:#0d1117; --code:#161b22; --line:#30363d; --accent:#4493f8; --ok:#3fb950; --no:#f85149; } }
  body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif; }
  main { max-width:820px; margin:0 auto; padding:40px 20px 64px; }
  h1 { margin:0 0 6px; font-size:28px; } h2 { font-size:18px; margin:28px 0 8px; }
  .muted { color:var(--muted); } a { color:var(--accent); }
  pre { background:var(--code); border:1px solid var(--line); border-radius:8px; padding:12px 14px; overflow-x:auto; font-size:13.5px; }
  .note { border-left:3px solid var(--accent); padding:6px 12px; margin:18px 0; color:var(--muted); }
  button { font:inherit; cursor:pointer; margin:4px 6px 4px 0; }
  .out { font-family:ui-monospace,monospace; font-size:13.5px; min-height:1.5em; word-break:break-all; }
  .ok { color:var(--ok); } .no { color:var(--no); font-weight:600; }
</style></head>
<body><main>
<h1>redis-rate-limit</h1>
<p class="muted">Rate limiting for Node.js APIs, backed by Redis. Each check is one atomic Lua script on the Redis server, so the limit holds across any number of app instances. Token bucket, sliding window and fixed window, with Express middleware and a NestJS module.</p>
<p><a href="https://github.com/rakeshpathania/redis-rate-limit">Source code on GitHub</a> · <a href="/health">Health check</a></p>
<p class="note">This is a free demo deployment. It sleeps when nobody is using it, so the first request can take up to a minute. Limits are per visitor IP address.</p>

<h2>Token bucket: bursts of 20, then 5 per second</h2>
<p>Fire 30 requests at once at <code>GET /api/items</code>. About 20 get <span class="ok">200</span>, the rest get <span class="no">429</span> with Retry-After. Wait a few seconds and the bucket refills.</p>
<button data-run="burst">Send 30 requests</button>
<div class="out" id="burst"></div>

<h2>Sliding window with a cost: 30 units per rolling minute, a search costs 5</h2>
<p>Each <code>GET /api/search</code> uses 5 units, so the 7th search inside a minute is refused.</p>
<button data-run="search">Search 8 times</button>
<div class="out" id="search"></div>

<h2>Fixed window per username: 5 login attempts per 15 minutes</h2>
<p>Wrong passwords get <span class="no">401</span> until the 6th try, which gets <span class="no">429</span> even with the right password. A successful login clears the counter. The demo password is <code>demo-password</code>.</p>
<button data-run="login">Try 6 wrong passwords</button>
<button data-run="loginOk">Log in correctly</button>
<div class="out" id="login"></div>

<h2>From the command line</h2>
<pre><code>for i in $(seq 1 30); do curl -s -o /dev/null -w '%{http_code} ' BASE/api/items; done
curl -si BASE/api/items | grep -i ratelimit</code></pre>

<script>
(function () {
  document.querySelectorAll('pre code').forEach(function (c) { c.textContent = c.textContent.replace(/BASE/g, location.origin); });
  var user = 'visitor-' + Math.random().toString(36).slice(2, 8);
  function show(id, results) {
    var el = document.getElementById(id); el.textContent = '';
    results.forEach(function (r) {
      var s = document.createElement('span'); s.className = r.status === 200 ? 'ok' : 'no'; s.textContent = r.status + ' '; s.title = r.note || ''; el.appendChild(s);
    });
    var ok = results.filter(function (r) { return r.status === 200; }).length;
    var last = results[results.length - 1];
    var p = document.createElement('div'); p.className = 'muted';
    p.textContent = ok + ' of ' + results.length + ' allowed' + (last && last.retry ? ' · Retry-After ' + last.retry + 's' : '') + (last && last.remaining != null ? ' · remaining ' + last.remaining : '');
    el.appendChild(p);
  }
  async function req(url, opts) {
    try {
      var r = await fetch(url, opts);
      return { status: r.status, retry: r.headers.get('retry-after'), remaining: r.headers.get('ratelimit-remaining') };
    } catch (e) { return { status: 'ERR', note: String(e) }; }
  }
  function login(password) {
    return req('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: password }) });
  }
  var runs = {
    burst: async function () { var all = []; for (var i = 0; i < 30; i++) all.push(req('/api/items')); show('burst', await Promise.all(all)); },
    search: async function () { var out = []; for (var i = 0; i < 8; i++) out.push(await req('/api/search?q=demo')); show('search', out); },
    login: async function () { var out = []; for (var i = 0; i < 6; i++) out.push(await login('wrong-password')); show('login', out); },
    loginOk: async function () { show('login', [await login('demo-password')]); }
  };
  document.querySelectorAll('button[data-run]').forEach(function (b) {
    b.onclick = async function () { b.disabled = true; try { await runs[b.dataset.run](); } finally { b.disabled = false; } };
  });
})();
</script>
</main></body></html>`;
