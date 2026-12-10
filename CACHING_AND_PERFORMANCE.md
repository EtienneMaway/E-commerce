# Caching & Performance — Current State and Improvements

Assessed 2026-07-17 against the live VPS (`www.kmb-talk.com`, `api.kmb-talk.com`).

## TL;DR

Caching is **partly** working. The client-side layers are in good shape; the
server is leaving the single biggest win on the table: **nginx compresses your
HTML but not your JavaScript, CSS, or API JSON.** That's a one-file fix worth
roughly a 60–75% cut in bytes over the wire for the heaviest assets.

| Layer | State | Verdict |
|---|---|---|
| React Query (client data cache) | `staleTime` set per page | ✅ Working well |
| Next.js static assets (`/_next/static`) | `max-age=31536000, immutable` | ✅ Perfect |
| Next.js HTML | gzipped, `ETag` | ✅ Working |
| **nginx gzip for JS / CSS** | **only `text/html` compressed** | ❌ **Biggest gap** |
| **API JSON compression** | none | ❌ Gap |
| API HTTP caching (`Cache-Control`/`ETag`) | none | ⚠️ Optional |
| Server-side data cache (Redis etc.) | none | ⚠️ Not needed yet |

---

## What's already working — leave it alone

**React Query is configured sensibly.** Global default is `staleTime: 30s`
(`apps/dashboard/app/providers.tsx`), with per-query overrides that match how
fast each thing changes — 15s for salary, 60s for sales history, 5min for
expenses and withdrawals. This means navigating back to a page you saw seconds
ago serves from memory with zero network calls. This is the cache that matters
most for perceived speed, and it's done right.

**Next.js static assets are cached immutably.** Measured live:

```
/_next/static/chunks/*.js
  Cache-Control: public, max-age=31536000, immutable
```

A returning visitor re-downloads none of the JS bundle — the browser won't even
ask. Next.js fingerprints these filenames, so a new deploy gets new names and
the cache never goes stale. Nothing to do here.

**HTML is gzipped.** Confirmed: `www.kmb-talk.com/login` returns
`Content-Encoding: gzip`.

---

## Gap #1 — nginx only compresses HTML (fix this first)

The single highest-value change. Ubuntu's default `nginx.conf` has:

```nginx
gzip on;
# gzip_types text/plain text/css application/json application/javascript ...
```

`gzip on` with the `gzip_types` line **commented out** means nginx compresses
only its default type, `text/html`. Everything else ships uncompressed:

- Your JavaScript bundle (the largest thing a first-time visitor downloads)
- CSS
- **Every API JSON response** proxied through nginx

Measured live — a JS asset requested *with* `Accept-Encoding: gzip, br`:

```
HTTP/1.1 200 OK
Content-Length: 1347        <-- no Content-Encoding header = sent raw
```

JavaScript and JSON are highly compressible; gzip typically shrinks them 65–75%.
On mobile connections in DRC that is the difference between a snappy first load
and a multi-second wait.

### Fix

Create a drop-in config (kept separate from the vendor `nginx.conf` so package
upgrades don't clobber it):

```bash
sudo tee /etc/nginx/conf.d/gzip.conf > /dev/null <<'EOF'
gzip on;
gzip_vary on;
gzip_proxied any;
gzip_comp_level 5;
gzip_min_length 256;
gzip_types
    text/plain
    text/css
    application/json
    application/javascript
    application/x-javascript
    text/javascript
    application/xml
    application/rss+xml
    image/svg+xml
    application/wasm;
EOF
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Notes on the choices:
- `gzip_comp_level 5` — level 9 costs noticeably more CPU for ~2% smaller output.
  5 is the sweet spot everyone lands on.
- `gzip_min_length 256` — below ~256 bytes the gzip header overhead can make a
  file *larger*, and it's not worth the CPU. That's why the 1347-byte asset
  above is a marginal case; the big bundles are where this pays off.
- `gzip_vary on` — tells caches the response varies by `Accept-Encoding`, so a
  gzipped copy is never served to a client that can't read it.
- `gzip_proxied any` — **required here**, because your JS and JSON arrive at
  nginx via `proxy_pass` from Next.js/Nest. Without it nginx skips compression
  on proxied responses.

### Verify

```bash
curl -sI -H "Accept-Encoding: gzip" https://www.kmb-talk.com/_next/static/chunks/<some>.js | grep -i content-encoding
curl -sI -H "Accept-Encoding: gzip" https://api.kmb-talk.com/api/dashboard | grep -i content-encoding
```

Both should now report `content-encoding: gzip`.

---

## Gap #2 — API responses aren't compressed at the source

Related but distinct. Once nginx gzip is on (Gap #1), your API JSON gets
compressed on the way out — so **for the web dashboard, Gap #1 already covers
this.** The reason to also compress inside NestJS:

- The **mobile app** talks to the API too. Verify whether its requests pass
  through nginx (they do, if it uses `https://api.kmb-talk.com`) — if so, nginx
  gzip covers it and you can skip this. If any client ever hits the Node port
  directly, only in-app compression helps.
- Defense in depth / portability if you ever move the API off this nginx.

If you want it, add the `compression` middleware:

```bash
cd /var/www/ecommerce/apps/api && pnpm add compression && pnpm add -D @types/compression
```

In `apps/api/src/main.ts`, after `NestFactory.create`:

```ts
import compression from 'compression';
// ...
app.use(compression());
```

Rebuild and restart (`pnpm build:api && pm2 restart kmb-api`).

**Recommendation:** do Gap #1 first, confirm API JSON is gzipped through nginx,
and only add this if the mobile app bypasses nginx. For most setups nginx alone
is enough and this is redundant CPU work done twice.

---

## Gap #3 — No HTTP caching on API responses (optional)

Every API call currently recomputes and re-sends in full, even when nothing
changed. React Query already prevents most *repeat* calls client-side, so the
benefit here is smaller than it looks — but two endpoints are good candidates
because they're read often and change rarely:

- `GET /api/currency/rate`
- `GET /api/pricing`

Two independent options:

**A. Short `Cache-Control` on genuinely static-ish reads.** A 30–60s
`Cache-Control: private, max-age=60` lets the browser itself short-circuit
repeat requests. Use `private` (not `public`) — these are per-user authenticated
responses and must never land in a shared proxy cache.

**B. `ETag` + `304 Not Modified`.** NestJS/Express can emit ETags; a client
resend with `If-None-Match` gets an empty `304` when unchanged. Saves bandwidth,
not server work (the handler still runs). Lower priority.

Skip this entirely until you have real users and a measured slow endpoint. It
adds correctness surface (stale-data bugs) for a modest gain.

---

## Explicitly NOT needed yet — a server-side data cache (Redis)

For a single-node app at your scale, adding Redis/in-memory caching of DB query
results would be premature. PostgreSQL on the same box, over localhost, answers
these queries in single-digit milliseconds. Reach for this only when:

- A specific endpoint is measurably slow under real load, **and**
- It's a read that's expensive to compute and tolerant of being seconds stale
  (e.g. the dashboard aggregates in `dashboard.service`).

When that day comes, NestJS's `CacheModule` with a Redis store is the path. Note
one correctness trap for *this* codebase: cached financial aggregates must be
invalidated the moment a sale/expense/withdrawal is written, or the numbers lie.
Given the money-precision rules this app lives by, that invalidation logic is
where the risk is — another reason to defer it until there's a proven need.

---

## Also worth doing (cheap, adjacent to caching)

**HTTP/2** — check whether certbot enabled it:

```bash
grep -r "http2" /etc/nginx/sites-available/kmb
```

If absent, add `http2 on;` to the `server` blocks that `listen 443 ssl;`
(nginx ≥ 1.25.1 syntax; yours is 1.24, which uses `listen 443 ssl http2;`).
HTTP/2 multiplexes many asset requests over one connection — a real first-load
win for a JS-heavy dashboard. Test with `sudo nginx -t` before reloading.

**Static asset `client_max_body_size`** is already set to 10M on the API block —
fine, leave it.

---

## Priority order

1. **nginx gzip drop-in** (Gap #1) — 5 minutes, biggest single win, zero risk.
2. **Confirm HTTP/2 is on** — 2 minutes.
3. Add API `compression` middleware **only if** the mobile app bypasses nginx.
4. Everything else (API `Cache-Control`, Redis) — defer until a real bottleneck
   is measured. Don't add cache-invalidation complexity to money math on spec.

The theme: your caching problem isn't "add more caching." It's one uncompressed-
asset config line. Fix that, confirm HTTP/2, and stop — the rest is speculative
until you have users and numbers.
