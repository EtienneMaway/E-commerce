# Deployment Guide

Three things to deploy, in this order:

1. **API** → Railway (NestJS + PostgreSQL)
2. **Dashboard** → Vercel (Next.js)
3. **Android APK** → EAS Build (Expo)

---

## Prerequisites

| Tool / Account | Where |
|---|---|
| Railway account | https://railway.app |
| Vercel account | https://vercel.com |
| Expo account | https://expo.dev |
| EAS CLI (local) | `npm install -g eas-cli` |

---

## Phase 1 — Deploy API to Railway

1. Go to **railway.app** → **New Project** → **Deploy from GitHub** → select `EtienneMaway/E-commerce`
2. In the service settings:
   - **Root directory**: *(leave blank — monorepo root)*
   - **Build command**: `pnpm install && pnpm build:api`
   - **Start command**: `node apps/api/dist/main.js`
3. Click **Add Plugin → PostgreSQL** — Railway will auto-inject `DATABASE_URL`
4. Add these **environment variables** in Railway:

   | Key | Value |
   |-----|-------|
   | `JWT_SECRET` | run `openssl rand -hex 32` in your terminal to generate |
   | `JWT_EXPIRES_IN` | `30d` |
   | `NODE_ENV` | `development` *(allows TypeORM to auto-create tables on first boot)* |
   | `PORT` | `3000` |

5. Deploy → copy the public URL (e.g. `https://e-commerce-api-xyz.up.railway.app`)

**Verify:** open `https://<RAILWAY_URL>/api/docs` — Swagger UI should load.

---

## Phase 2 — Deploy Dashboard to Vercel

1. Go to **vercel.com** → **New Project** → Import `EtienneMaway/E-commerce`
2. Configure the project:
   - **Framework Preset**: Next.js
   - **Root directory**: `apps/dashboard`
   - **Install command**: `cd ../.. && pnpm install --frozen-lockfile`
   - **Build command**: `pnpm build`
   - **Output directory**: `.next`
3. Add this **environment variable**:

   | Key | Value |
   |-----|-------|
   | `NEXT_PUBLIC_API_URL` | `https://<RAILWAY_URL>/api` |

4. Deploy → copy the Vercel URL (e.g. `https://e-commerce-abc.vercel.app`)

**Verify:** open the Vercel URL — login page should load.

---

## Phase 3 — Wire CORS (API ↔ Dashboard)

Back in **Railway**, add one more env var and redeploy:

| Key | Value |
|-----|-------|
| `DASHBOARD_URL` | `https://<VERCEL_URL>` |

> This allows the dashboard origin to call the API without CORS errors.
> A code change (already prepared) reads this env var in `apps/api/src/main.ts`.

---

## Phase 4 — Build Android APK via EAS

Run these commands **from your local machine**:

```bash
# 1. Install EAS CLI (skip if already installed)
npm install -g eas-cli

# 2. Log in to your Expo account
eas login

# 3. Move into the mobile app directory
cd apps/mobile

# 4. Link to your Expo project (adds projectId to app.json automatically)
eas init
```

Then open `apps/mobile/eas.json` — it will be created for you by the code changes.
**Replace `<RAILWAY_URL>`** with your actual Railway URL in that file.

```bash
# 5. Start the cloud build (~10–15 min)
eas build --platform android --profile preview --non-interactive
```

6. A download link will print in the terminal when done (also visible at expo.dev → Builds)
7. On your Android phone: **enable "Install from unknown sources"** → open the `.apk` → install

**Verify:** app launches → log in → data loads from the live Railway API.

---

## Code Changes Claude Will Make

Before you run any of the above, Claude needs to make 2 code changes:

| File | Change |
|------|--------|
| `apps/api/src/main.ts` | Read `DASHBOARD_URL` env var and add it to allowed CORS origins |
| `apps/mobile/eas.json` | Create this file with the Android APK build config |

The `apps/mobile/app.json` will be updated automatically by `eas init` (Step 4 above).

---

## Releasing multi-shop (branches)

A one-way schema change (`MULTI_SHOP_PLAN.md`). **No account and no business
row is deleted** — every user gets a default business and "Main Shop", every
existing row is assigned to them, and figures are unchanged (rehearsed: see
below). Order matters:

0. **Run the read-only preflight against production**:
   `psql "$DATABASE_URL" -f apps/api/scripts/multishop-preflight.sql`.
   Every count in section 1 must be 0 — those are the conditions under which a
   migration refuses to run rather than guess. Save section 2's output.
1. **Back up the production database first.** Migration 034 drops `owner_id`
   from twelve tables (the values are also copied into `owner_id_archive`);
   `down()` is a development-only escape hatch and cannot restore branch
   attribution.
2. **Run migrations 032 → 036 before the new API serves traffic**
   (`pnpm build` then `pnpm migration:run` inside `apps/api`). The new code
   requires the NOT NULL `org_id`/`shop_id` columns; the old code breaks against
   the new schema — so deploy API and migrations together, in one window.
3. Deploy the API, then the dashboard.
4. **Mobile needs no forced update.** An old install sends no `X-Shop-Id` and
   lands on the business's default branch, and old offline queue rows replay
   there too. Ship the new build normally, then bump
   `MOBILE_ANDROID_LATEST_VERSION` / `MOBILE_ANDROID_LATEST_BUILD` so the update
   banner offers it. Leave the `MIN_*` values alone.
5. Smoke test after deploy: sign in as an existing merchant (everything looks
   unchanged, one branch, no switcher) and `GET /api/sync/signal` answers 200.
   Re-run section 2 of the preflight's inventory queries that still apply (row
   counts, total quantity, outstanding balances) and compare with the saved
   output — they must match.

**Rehearsed 2026-09-14.** A fresh database was migrated to 031 with the
pre-branch code and filled through the *old* API with real trading:
- stock bought and received on supplier credit, direct sales, a rejected sale;
- a supplier payment, and a consignment to another merchant who paid back;
- an expense, a withdrawal, and an external contact;
- a full employee with salary;
- a created mini with one settled and one open cycle, and an existing account
  hired as a mini with a handover pending.

Migrating 032–036 with the new code left every table's row count and the total
stock identical, and every figure each of the six people sees (stock, sales,
cash, suppliers, debtors, handovers, mini balances, payroll) byte-identical
through the new API. Both minis' stock, sales and debts landed in the employer's
business, and 036 re-ran cleanly.

---

## Deployment Order Summary

```
1. Make code changes (Claude)
2. Push to GitHub
3. Deploy API → Railway            → get RAILWAY_URL
4. Deploy Dashboard → Vercel       → get VERCEL_URL  (set NEXT_PUBLIC_API_URL=RAILWAY_URL)
5. Add DASHBOARD_URL to Railway    → redeploy API
6. Fill RAILWAY_URL in eas.json    → eas build → download APK
```
