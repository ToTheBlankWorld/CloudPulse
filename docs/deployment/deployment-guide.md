# CloudPulse — Deployment Guide (Vercel-only)

> **Honest status (updated after Stage 15, 2026-12-19):** With explicit user approval, the Vercel project `cloudpulse` (team `blankusers-projects`, GitHub `ToTheBlankWorld/CloudPulse`, root `./`, framework `vite`, Node 22.x) was created/linked in Stage 14C and **Production was configured and live-verified in Stage 14D; email-OTP registration was released and live-verified in Stage 15**. Preview and Production each have 30 project environment variables (4 sensitive each: `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AGENTMAIL_API_KEY`; 0 `VITE_*` entries). Database isolation is enforced: local `.env` uses `cloudpulse`, Preview uses `cloudpulse_preview`, and Production uses the dedicated `cloudpulse_production` database with fresh Production-only JWT secrets. Latest Production deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` (commit `a3fb83e`, READY, created 2026-12-19T06:31:00Z) is served at `https://cloudpulse-faem6bagp-blankusers-projects.vercel.app` with aliases `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app`; the prior Stage 14D deployment was `dpl_AGFG3gbpkzc6R4YCqphtH7Jtowqu` (commit `1030424`). Deployment Protection remains enabled (`ssoProtection.deploymentType = "all_except_custom_domains"`, project `protectionBypass` count 0), and the Production alias was verified directly without a bypass. Stage 14D live Production verification passed **103/103 API checks** and **34/34 browser checks** after fixes `c038fad` (mobile overflow + logout refetch burst) and `1030424` (abort in-flight requests before sign-out). A real Production `cloudpulse-monitor` schedule dispatch was observed in Vercel function logs (scheduled 04:00 UTC window executed 04:11 UTC, 29 services claimed/completed, 0 failed); actual `cloudpulse-alert-outbox` scheduled dispatch has not yet been observed. In Stage 15 the Production `AGENTMAIL_API_KEY` was refreshed via stdin (stored sensitive, never printed) and `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` confirmed; live checks verified health `200`/database connected, `POST /api/v1/auth/register` returning `202` with no auth cookies, the OTP verification screen rendering with zero page errors, and the OTP email arriving in the AgentMail inbox (`"Your CloudPulse verification code"`, `2026-12-19T06:33:29.159Z`). Account creation on Production was not completed to avoid leaving a test user; the pending signup expires automatically via its 10-minute TTL. The Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains at commit `4670d12` (`dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG`) with its earlier 20/22 DB-independent checks; DB-backed Preview verification was not separately re-run after Atlas connectivity recovered. Automatic Git deployments remain disabled (`vercel.json` `git.deploymentEnabled: false`). Production currently contains test users/services/checks/incidents/alerts created during verification (cleanup pending).
>
> Stage 14A local production-like validation (isolated Atlas database `cloudpulse_local_test`, genuine AgentMail sends verified through the official API) passed earlier and is preserved in [`docs/testing/local-production-validation.md`](../testing/local-production-validation.md). The obsolete Render Blueprint (`render.yaml`) and client-level Vercel rewrite placeholder (`client/vercel.json`) were removed in Stage 14B; this guide is Vercel-only.

## 1. Architecture

```text
Browser (https://<project>.vercel.app)
   │  same-origin requests; cookies are set on the Vercel host
   ├── /, /assets/*, /services, /incidents … ──────► Vercel static CDN (client/dist SPA,
   │                                                   SPA fallback rewrite for non-/api paths)
   └── /api/* ─────────────────────────────────────► rewrite to /api/index?__path=$1
                                                        │
                                                        ▼
                                      api/index.mjs — Vercel Function (Express 5 app)
                                      maxDuration 30 s · no in-process timers · cached Mongo connection
                                                        │  │
                                                        │  └──► MongoDB Atlas (Preview: cloudpulse_preview; Production target: cloudpulse)
                                                        │       users, services, checkresults, incidents,
                                                        │       alerts, schedulerun ledger
                                                        │
   private schedule/v1beta functions (no public URL, no CRON_SECRET):
     api/monitor.mjs        every */15 UTC + 15 min jitter · maxDuration 300 s
       └── bounded monitoring tick: atomic service leases, expiry recovery, budget deferral
           └── SSRF-safe checker ──► HTTP/HTTPS targets
     api/alert-outbox.mjs   every */30 UTC + 15 min jitter · maxDuration 300 s
       └── bounded outbox drain: atomic lockId leases, stale-sender fencing, deterministic
           Idempotency-Key ──► AgentMail API (https://api.agentmail.to/v0)
```

Why same-origin on Vercel:

- **Cookies stay first-party.** `cp_access`/`cp_refresh` are `HttpOnly` with `SameSite=Lax`/`Strict`. Through the same-origin `/api/*` rewrite the browser only ever talks to the Vercel origin, so the API sets host-only cookies there. No `COOKIE_DOMAIN`, no `SameSite=None` third-party cookie problems.
- **CORS / CSRF still apply.** Browsers send `Origin: https://<project>.vercel.app` on same-origin non-GET requests, so that exact origin must be listed in `CLIENT_ORIGIN` (used by both the CORS allowlist and the CSRF `Origin` check).
- **No shared cron secret exists.** The scheduled functions declare `experimentalTriggers: [{ "type": "schedule/v1beta" }]` and target the `schedule/v1beta` trigger. They are private to Vercel Schedules (only the scheduler can invoke them), so there is no public cron endpoint and no `CRON_SECRET`. `@vercel/schedules`' `handleSchedule` validates the CloudEvent request and returns `400` for non-schedule dispatches, `200` when the callback completes.
- **No permanent Express process.** The API function never starts timers. `api/index.mjs` builds the same Express app once per warm instance with a database-connect middleware; the cached connection promise is reused across warm invocations and resets on failure. Non-health routes return `503 DATABASE_UNAVAILABLE` when the database cannot connect; health stays honest (`503` / `degraded`).
- **Rewrite paths are restored explicitly.** `vercel.json` rewrites `/api/(.*)` to `/api/index?__path=$1`; `restoreRewrittenApiUrl` restores the original `/api/...` path and strips `__path` before Express sees the request, preserves the query string, and re-encodes segments so encoded slashes/dot-segments cannot escape `/api`.
- **Local development is unchanged.** `npm run dev` / `npm run start` still use the local in-process scheduler and outbox worker in `server.ts` (and the local 30 s outbox sweeper/startup resume). The Vercel API function does not start them.

### Scheduled functions, cadence and plan limits

Schedules are declared statically in [`vercel.json`](../../vercel.json):

| Schedule | Target function | Cron (UTC) | Jitter | maxDuration | Effective cadence on Hobby |
| --- | --- | --- | --- | --- | --- |
| `cloudpulse-monitor` | `api/monitor.mjs` | `*/15 * * * *` | 15 min | 300 s | Best-effort monitoring roughly every **15–30 minutes** |
| `cloudpulse-alert-outbox` | `api/alert-outbox.mjs` | `*/30 * * * *` | 15 min | 300 s | Outbox drain every 30–45 minutes → **up to ~45 minutes delivery delay** |

Vercel **Schedules** is in beta and uses the `schedule/v1beta` trigger (the successor to legacy Cron Jobs). Facts verified against the current official Vercel docs and `@vercel/schedules@0.1.0` before implementation:

- **Schedules must be enabled for the team** before a deployment containing `schedules` or a `schedule/v1beta` trigger can succeed.
- **Hobby limits:** minimum schedule interval **15 minutes**, jitter **always 15 minutes** (1–15 min supported in config, but Hobby adds 15 min of jitter), up to **100 schedules**, and **5,000 runs per billing period**. When the limit is exceeded, scheduled/manual runs are blocked until the next billing period.
- **Default run budget is close to the Hobby cap:** 96 monitor runs/day + 48 outbox runs/day = 144/day, i.e. roughly **4,320 runs per 30-day period / 4,464 per 31-day period** before any extra/duplicate dispatches. Leave headroom and watch usage in the Vercel dashboard.
- **Function limits (Hobby):** maximum/default duration **300 s**, 2 GB memory / 1 vCPU. `vercel.json` sets `maxDuration` 30 s for the API function and 300 s for scheduled workers.
- **No function-target retries; duplicate/late firings are possible.** Each scheduled execution is deduplicated by `metadata.executionId` (`ce-id`) in a unique `(schedule, executionId)` ledger with a 7-day TTL; a duplicate returns `200` without re-running work. A failed run is recorded as `failed` with an honest error code. Inside a run, monitoring claims services with atomic leases (`checkLeaseId`/`checkLeaseUntil`), recovers expired leases, fences stale workers, and defers work that cannot finish inside its wall-clock budget or max-service cap. The outbox claims alerts with atomic `lockId`/`lockedUntil` leases, fences stale senders, and sends a deterministic `Idempotency-Key: cloudpulse-alert-<alertId>`; it never marks `accepted` as `delivered`.
- **Honest degradation is surfaced, not hidden.** The API `/api/health` includes `schedules` metadata; `/api/v1/alerts/status` includes `outboxSchedule`; the UI shows hosted-schedule notices; shorter service intervals offered by the UI are **not honored** in the hosted Vercel Hobby deployment.
- **Changing schedule metadata:** if you change the crons/jitter in `vercel.json`, update the matching `MONITOR_SCHEDULE_CRON`, `MONITOR_SCHEDULE_JITTER_MINUTES`, `ALERT_OUTBOX_SCHEDULE_CRON` and `ALERT_OUTBOX_SCHEDULE_JITTER_MINUTES` environment variables so health/status/UI metadata stays truthful. Also update the schedule summaries in `server/src/modules/health/health.routes.ts` if the cadence meaning changes.
- **`MONITOR_ENABLED` controls only the local in-process scheduler.** It does not disable the Vercel scheduled function; to stop hosted monitoring, remove or disable the schedule in `vercel.json` (and redeploy) rather than setting `MONITOR_ENABLED=false`.

## 2. Repository files for deployment

| File | Purpose |
| --- | --- |
| `vercel.json` | Root Vercel config: `git.deploymentEnabled: false` (no automatic Git deployments until release plumbing is approved), `installCommand: "npm ci --include=dev"` (Preview-scoped `NODE_ENV=production` otherwise omits build devDependencies), `buildCommand: "npm run build -w server && npm run build -w client"`, `outputDirectory: "client/dist"`; functions for `api/index.mjs` (maxDuration 30), `api/monitor.mjs` and `api/alert-outbox.mjs` (maxDuration 300, `experimentalTriggers: schedule/v1beta`, `includeFiles` for `server/dist/**` and `server/package.json`); static `schedules` (`cloudpulse-monitor`, `cloudpulse-alert-outbox`); `/api/(.*)` → `/api/index?__path=$1` rewrite; SPA fallback; baseline static response headers |
| `server/src/config/env.ts` | `resolveClientOrigins` keeps `CLIENT_ORIGIN` first and, **only when `VERCEL_ENV=preview`**, also trusts Vercel-provided `VERCEL_URL` / `VERCEL_BRANCH_URL` origins so immutable Preview URLs work without relaxing Production |
| `api/index.mjs` | Vercel Function entry for the Express API; imports compiled `server/dist/serverless/api.js` |
| `api/monitor.mjs` | Private scheduled function; `POST` handler from `createMonitoringScheduleHandler()` |
| `api/alert-outbox.mjs` | Private scheduled function; `POST` handler from `createOutboxScheduleHandler()` |
| `server/src/serverless/api.ts` | `createServerlessApp`, `createServerlessNodeHandler`, `restoreRewrittenApiUrl`, request-scoped cached DB connect middleware |
| `server/src/serverless/schedules.ts` | `runIdempotentSchedule`, `runScheduledMonitoring`, `runScheduledOutbox`, schedule CloudEvent handlers |
| `server/src/serverless/schedule-run.model.ts` | Unique `(schedule, executionId)` ledger with completed/failed status and TTL |
| `server/src/database/connection.ts` | Cached MongoDB connection promise with failure reset and serverless-safe pool/timeouts |
| `scripts/verify-vercel-local.mjs` | Non-linking local compatibility harness (actual `api/*.mjs` entry points + ephemeral MongoDB); also `npm run verify:vercel-local` |
| `.env.example` | Local/Vercel environment template (placeholders only), including schedule/tick/outbox/AgentMail settings |
| `server/tests/integration/serverless.test.ts` | 21 server tests for rewrite/auth/schedules/idempotency/leases/concurrency/outbox |

Removed in Stage 14B: `render.yaml` (Render Blueprint) and `client/vercel.json` (cross-origin rewrite placeholder to the old Render API).

## 3. Prerequisites and the manual project-creation gate

1. GitHub repository `ToTheBlankWorld/CloudPulse` with `main` pushed (HTTPS remote `https://github.com/ToTheBlankWorld/CloudPulse.git`).
2. MongoDB Atlas cluster (`cluster0.gjftomx.mongodb.net`) and database `cloudpulse`.
3. A Vercel account/team (CLI login: `kuro1228` / team `blankusers-projects`, plan **Hobby**). **Schedules enabled for that team** (Schedules beta) before deploying.
4. Optional: AgentMail API key for the existing `cloudpulse@agentmail.to` inbox, supplied **only as a server-side Vercel environment variable** (never committed, passed on CLI arguments, pasted into chat/screenshots, or exposed to the SPA). Without it alerts are recorded as `skipped` and the UI says **Not configured** — nothing is faked.

> **Gate status - Stage 15 (Production configured, released and live-verified with user approval):** the `cloudpulse` project was created under team `blankusers-projects`, linked to GitHub `ToTheBlankWorld/CloudPulse` (production branch `main`), root directory `./`, framework `vite`, Node `22.x`. Preview and Production each have 30 environment variables (4 sensitive each; 0 `VITE_*` keys). Production uses the dedicated `cloudpulse_production` database and fresh Production-only JWT secrets. Deployment Protection remains enabled; do not disable it. DNS/custom-domain changes and project/deployment deletion remain unperformed and require explicit approval. Automatic Git deployments remain disabled unless explicitly requested. Stage 15 (`a3fb83e`) was deployed as `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f`; live verification confirmed health, registration start `202` with no auth cookies, the OTP screen, and AgentMail OTP inbox delivery.

When the project is created/configured in the Vercel dashboard (Add New → Project → import `ToTheBlankWorld/CloudPulse`, branch `main`):

| Project setting | Value |
| --- | --- |
| Root Directory | Repository root (the workspace root containing `vercel.json`, `api/` and both workspaces) |
| Framework Preset | Other / leave auto-detected defaults; root `vercel.json` defines `installCommand`, `buildCommand` and `outputDirectory` |
| Install Command | `npm ci --include=dev` (from `vercel.json`; dev dependencies are required for the build even when Preview sets `NODE_ENV=production`) |
| Build Command | `npm run build -w server && npm run build -w client` (from `vercel.json`) |
| Output Directory | `client/dist` (from `vercel.json`) |
| Node.js version | ≥ 22 (matches `engines`; current project default can stay on the latest 22.x) |
| Environment Variables | Server-side only; see Step 2 below. No `VITE_*` secrets; `VITE_API_BASE_URL` can stay unset/relative `/api/v1` |
| Schedules | Enable Schedules for the team before the first deployment containing `schedule/v1beta` triggers |

## 4. Step 1 — Prepare Atlas

1. Use a **dedicated database user** for production with the `readWrite` role on the required database only (not an atlasAdmin user). URL-encode special characters in the password when building the connection string. **Current state:** the Atlas user still has `atlasAdmin`; creating a least-privilege user with `readWrite` on the required databases only remains a recommended cleanup.
2. Network access:
   - Best: restrict Atlas access to fixed egress IPs or PrivateLink. **Vercel Hobby does not provide fixed egress IPs**; fixed-address allowlisting requires a plan/feature that provides static egress (not Hobby). The existing development cluster allows `0.0.0.0/0` - it works for a demo, but it is **not** the recommended production posture and must be recorded as a residual risk in any hand-off.
   - If you keep an open Atlas access list temporarily, keep the database user least-privilege and consider rotating credentials after testing.
3. Confirm the connection string form:
   `mongodb+srv://<user>:<encoded-password>@cluster0.gjftomx.mongodb.net/<database>?retryWrites=true&w=majority`
   where `<database>` is isolated per environment: local `.env` `cloudpulse`, Preview `cloudpulse_preview`, Production `cloudpulse_production`. Never point one environment at another environment's database.
4. Never run seed scripts against production Atlas (`npm run seed` is for local/demo databases only).

## 5. Step 2 — Environment variables (server-side only, after manual project creation)

Set these in the Vercel project settings (dashboard or the CLI after the user has created/linked the project — never pass secret values on command lines or write them into files in the repository):

| Variable | Required in production | Recommended value | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `production` | Forces `COOKIE_SECURE=true`, hides stack traces, defaults `TRUST_PROXY_HOPS` to `1` |
| `MONGODB_URI` | Yes (secret) | Atlas URI from Step 1 (`/cloudpulse_preview` in Preview, `/cloudpulse_production` in Production) | Cached connection across warm invocations; failure resets the cached promise and returns 503 on non-health routes. Preview must never point at `cloudpulse_production` or local `cloudpulse`; Production must use the dedicated `cloudpulse_production` |
| `JWT_ACCESS_SECRET` | Yes (secret) | Random 48–96 hex chars | Must differ from refresh secret; ≥ 32 chars |
| `JWT_REFRESH_SECRET` | Yes (secret) | Random 48–96 hex chars | Rotating either secret invalidates existing sessions |
| `ACCESS_TOKEN_TTL_SECONDS` | No | `900` | 15-minute access tokens |
| `REFRESH_TOKEN_TTL_DAYS` | No | `7` | 7-day refresh tokens |
| `CLIENT_ORIGIN` | Yes | `https://cloudpulse-gilt.vercel.app,https://cloudpulse-blankusers-projects.vercel.app` in Production | Exact production origin allowlist (comma-separated, no trailing slash); Preview uses `https://cloudpulse-preview-blankusers-projects.vercel.app`. Only when `VERCEL_ENV=preview`, Vercel-provided `VERCEL_URL` / `VERCEL_BRANCH_URL` origins are also trusted |
| `COOKIE_SECURE` | No | `true` | Also forced in production; leave `COOKIE_DOMAIN` unset for host-only cookies |
| `COOKIE_DOMAIN` | No | *(unset)* | Do not set a parent domain for `*.vercel.app`; host-only cookies on the same origin |
| `TRUST_PROXY_HOPS` | No | `1` (or unset in production) | Single Vercel function proxy hop; see [Proxy hops](#7-proxy-hops-and-trust-proxy) |
| `RATE_LIMIT_ENABLED` | No | `true` | Keep enabled in production |
| `AUTH_RATE_LIMIT_MAX` | No | `30` | Per 15 min on `/auth/register`, `/auth/register/verify` and `/auth/login` per IP |
| `API_RATE_LIMIT_MAX` | No | `600` | Per 15 min on `/api/v1` per IP |
| `MONITOR_ALLOW_PRIVATE_TARGETS` | Yes | `false` | **Never set `true` in production** — disabling the SSRF private-IP policy is test-only |
| `MONITOR_CONCURRENCY` | No | `5` | Max concurrent probes inside a monitoring tick |
| `MONITOR_TICK_BUDGET_MS` | No | `240000` | Wall-clock budget for one monitoring tick (≤ function maxDuration 300 s) |
| `MONITOR_LEASE_MS` | No | `120000` | Service lease length; expired leases are reclaimed by a later tick |
| `MONITOR_MAX_SERVICES_PER_TICK` | No | `50` | Hard cap on services claimed per tick; excess is left for the next tick |
| `MONITOR_SCHEDULE_CRON` | No | `*/15 * * * *` | Metadata only — must match `vercel.json` when changed |
| `MONITOR_SCHEDULE_JITTER_MINUTES` | No | `15` | Metadata only — must match `vercel.json` |
| `MONITOR_ALLOWED_INTERVALS` | No | `30,60,300,900,1800,3600` | Allowed service intervals; hosted Hobby schedules cannot honor intervals shorter than ~15–30 min |
| `CHECK_RETENTION_DAYS` | No | `30` | TTL index on raw check results |
| `ALERT_OUTBOX_CONCURRENCY` | No | `3` | Concurrent outbox deliveries per tick |
| `ALERT_OUTBOX_MAX_ALERTS_PER_TICK` | No | `10` | Max alerts leased per tick |
| `ALERT_OUTBOX_TICK_BUDGET_MS` | No | `240000` | Wall-clock budget for one outbox tick |
| `ALERT_OUTBOX_SCHEDULE_CRON` | No | `*/30 * * * *` | Metadata only — must match `vercel.json` when changed; surfaced by `/api/v1/alerts/status` and UI |
| `ALERT_OUTBOX_SCHEDULE_JITTER_MINUTES` | No | `15` | Metadata only — must match `vercel.json` |
| `AGENTMAIL_API_KEY` | Optional (secret) | Real key for `cloudpulse@agentmail.to` | **Server-side only.** Sent only in `Authorization: Bearer …` to `https://api.agentmail.to/v0`. Never expose via `VITE_*` or logs. Leave blank for honest `skipped` alerts; account signup OTP email requires it (with `AGENTMAIL_INBOX_ID`) and returns `503 EMAIL_UNAVAILABLE` when absent |
| `AGENTMAIL_INBOX_ID` | No | `cloudpulse@agentmail.to` | Sending inbox for alert and transactional signup-verification email |
| `ALERT_EMAIL_ENABLED` | No | `true` | Master kill switch for incident/test alert email only; signup verification email is transactional and still requires the AgentMail credentials when this is `false` |
| `LOG_LEVEL` | No | `info` | Pino JSON logs; secrets, cookies and tokens are redacted |
| `VITE_API_BASE_URL` | No | `/api/v1` (or unset) | Build-time SPA API base; keep relative so cookies stay first-party on the Vercel origin. **Never put secrets in `VITE_*`** |
| `PORT` / `MONITOR_ENABLED` / `MONITOR_TICK_MS` | No | — | Local Node server settings only; Vercel Functions do not use `PORT` or the in-process scheduler |

`COOKIE_DOMAIN` is intentionally **not** set: the SPA and API share the Vercel origin, so cookies must stay host-only there.

## 6. Step 3 — Preview verification, then production (Production requires separate explicit approval)

**Current Stage 15 state (2026-12-19, Production live-verified):** the Production deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` (commit `a3fb83e`, READY) is live at `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app` with 30 Production environment variables and dedicated `cloudpulse_production` database. Live checks confirmed health `200` / database connected, `POST /api/v1/auth/register` returning `202` with no auth cookies, the two-step OTP screen rendering cleanly, and the OTP email arriving in the AgentMail inbox; Production account creation was not completed to avoid leaving a test user. Stage 14D's broader live API checks passed **103/103** and live desktop/tablet/mobile browser checks passed **34/34** against `https://cloudpulse-gilt.vercel.app` directly (no protection bypass) on the prior `1030424` release. Real Production `cloudpulse-monitor` schedule dispatch was observed in function logs; actual `cloudpulse-alert-outbox` scheduled dispatch is not yet observed. Deployment Protection remains enabled (`all_except_custom_domains`, project `protectionBypass` count 0). The Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains at deployment `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) with its earlier 20/22 DB-independent checks; preview has 30 Preview-scoped variables and isolated `cloudpulse_preview`; it predates Stage 15 and was not separately re-verified. Production contains test data created during Stage 14C/14D verification (cleanup pending).

1. Populate the Vercel project's environment variables from Step 2 for the Preview environment (and later, only with approval, Production). Set `CLIENT_ORIGIN` to the exact stable Preview origin while validating a preview (currently `https://cloudpulse-preview-blankusers-projects.vercel.app`); `CLIENT_ORIGIN` is an exact-match allowlist, so an unlisted origin receives `403 ORIGIN_NOT_ALLOWED`. On Vercel Preview only, the server additionally trusts the platform-provided `VERCEL_URL` and `VERCEL_BRANCH_URL` origins (commit `4670d12`) so immutable deployment URLs work; Production and local development stay restricted to explicit `CLIENT_ORIGIN` entries.
2. Ensure **Schedules** is enabled for the team, then deploy a **preview** (not production) and wait for the build (`npm ci --include=dev`, server `tsc`, client Vite build to `client/dist`).
3. Verify the preview:
   - `GET https://<preview-origin>/api/health` returns `200` with `database: "connected"` and `schedules.monitoring` / `schedules.alertOutbox` metadata (`*/15 * * * *` / `*/30 * * * *`, `jitterMinutes: 15`, `mode: "scheduled-tick"`).
   - `POST https://<preview-origin>/api/v1/auth/login` without CSRF returns `403 CSRF_INVALID` (the rewrite + Express middleware chain works).
   - `GET https://<preview-origin>/api/v1/services` without a session returns `401 UNAUTHENTICATED`.
   - `GET https://<preview-origin>/incidents` returns HTTP 200 HTML (SPA fallback, no Vercel 404).
   - Cookie check: `curl -sS -D - -o /dev/null https://<preview-origin>/api/v1/auth/csrf | grep -i set-cookie` shows `cp_csrf=...; Path=/; Secure; SameSite=Lax` (not `HttpOnly`).
   - Verify in Vercel function logs that the API booted without leaking configuration; no secrets in logs.
   - Verify Schedules: private schedule functions have no public URL; check Vercel dashboard function/schedule observability for runs after the first scheduled window, and confirm `schedulerun` ledger rows appear in Atlas without duplicate executions. Do not expect a scheduled run immediately after deploy — with 15–30 min jitter it can take up to ~30 minutes (monitor) / ~45 minutes (outbox).
   - Verify monitoring end-to-end on the preview: register a throwaway account (enter the 6-digit code AgentMail sends to the address to finish creating it), add `https://example.com`, press **Check now** to confirm immediate probing works, then confirm a scheduled tick runs it within the Hobby window and records `trigger: "scheduled"` checks. Shorter intervals (e.g. 30 s/60 s) are visible in the UI but not honored by the hosted schedule.
4. Only after the preview passes and the **user explicitly confirms production deployment**, promote/deploy to production (no `vercel --prod` or production deploy before this confirmation). Note the production URL `https://<project>.vercel.app`, set `CLIENT_ORIGIN` to that exact origin, and redeploy if it changed.
5. Repeat the post-deploy checklist in [Step 5](#9-step-4--agentmail-for-alert-emails) below against the production URL.

Notes:

- **Preview deployments** use different `*.vercel.app` origins. `CLIENT_ORIGIN` is an exact-match allowlist; on Vercel Preview only, `VERCEL_URL` and `VERCEL_BRANCH_URL` origins are also trusted so immutable Preview deployment URLs work. Keep Production restricted to explicit origins and remove temporary preview origins from Production config when done.
- **Deployment protection and bypasses:** Preview is protected by Vercel Deployment Protection (`all_except_custom_domains`). Verification used a temporary automation bypass secret that was revoked after checks; do not disable protection for convenience.
- **SPA routing:** the `/((?!api/).*)` rewrite sends every non-`/api` path to `/index.html`; the in-app router handles authenticated deep links, the 404 view and error boundary.
- **Headers:** `vercel.json` sets `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options` on non-API responses; the API sets its own via Helmet.

## 7. Proxy hops and `trust proxy`

Express uses `trust proxy` to decide which `X-Forwarded-For` entry is the client IP. That IP keys rate limiting and is what `req.ip` reports.

- `TRUST_PROXY_HOPS=1` (default when `NODE_ENV=production` and the variable is unset): correct for Vercel, where the request path is Browser → Vercel edge/function proxy → Express. There is no separate backend host/proxy behind Vercel in the Stage 14B architecture.
- Only raise the hop count if you knowingly put another proxy in front of the Vercel function. Setting it **higher** than the real hop count is unsafe: clients can then spoof `X-Forwarded-For` entries and evade IP-based rate limits.
- To verify after deploying: watch the Vercel function logs and test rate limiting with a temporarily lowered `API_RATE_LIMIT_MAX`: if one browser hitting the limit does not lock out other clients, the client IP is resolved correctly. If all users share one bucket, the hop count is one too low.

## 8. AgentMail for alert emails

1. In the Vercel project (server-side environment variables), set `AGENTMAIL_API_KEY` to the real key for the existing `cloudpulse@agentmail.to` inbox, keep `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` and `ALERT_EMAIL_ENABLED=true`. The key is stored only in Vercel's server-side environment and sent only in the `Authorization: Bearer …` header to `https://api.agentmail.to/v0`. Never commit it, pass it on CLI arguments, paste it into logs/screenshots/docs/chat, or expose it through a `VITE_*` variable. Redeploy after adding it.
2. Sign in to the deployed app → **Alert settings**. The **Email delivery** card should show **AgentMail ready** (`Provider: AgentMail`) and the hosted outbox schedule notice. The card states that provider acceptance is not confirmed inbox delivery.
3. Click **Send test email**. The request waits for the provider outcome and returns one of:
   - `Accepted` — AgentMail returned HTTP 200 with a `message_id`; the toast says accepted for delivery and explicitly notes inbox delivery is not yet confirmed. `deliveredAt` stays null.
   - `Failed` — a safe `errorCode`/detail is recorded (invalid recipient, auth/forbidden, inbox missing, send limit, or retries exhausted for timeout/network/5xx/rate limit). Raw provider bodies and credentials are never persisted or returned.
   - `Skipped` — no provider was contacted (for example the API key is missing or alerts are disabled).
4. Verify actual receipt independently: inspect the destination mailbox and/or the AgentMail inbox through the official API (do not delete/archive/reply without authorization). A log row marked `Accepted` is **not** proof of inbox delivery; `Delivered` only appears if provider delivery evidence (`message.delivered` webhook) is ingested, which is not implemented yet.
5. Trigger a real down/recovery by pausing or pointing a service at an unreachable URL to confirm the `Down` and `Recovery` emails, their content (service/incident/status, HTTP status/response time when available, event time, severity, dashboard link), and their dedupe (one down + one recovery per incident; manual resolution sends no recovery email). Incident alerts are persisted as `queued` and delivered by the private scheduled outbox function (locally by the background worker) with timeout, 3 attempts max, exponential backoff and a deterministic `Idempotency-Key`, so monitoring never waits on AgentMail. On Vercel Hobby, queued delivery can take up to ~45 minutes because of the 30-minute schedule + 15-minute jitter; this is surfaced honestly in `/api/v1/alerts/status`, `/api/health` and the UI.
6. Without `AGENTMAIL_API_KEY` the same button still works honestly: the row is recorded as `Skipped` with the server's reason (`AGENTMAIL_API_KEY is missing`), and the status card shows **Not configured** / `Provider: none`.
7. **Account signup OTP email** uses the same AgentMail credentials/inbox through a separate transactional sender. It does not depend on `ALERT_EMAIL_ENABLED`, never writes to the alert delivery log, and is required for `POST /api/v1/auth/register` (returns `503 EMAIL_UNAVAILABLE` when AgentMail is not configured, or `503 EMAIL_DELIVERY_FAILED` if AgentMail does not accept the message). Without the key, local development can use `npm run seed` to create the demo account directly. Automated tests and the isolated E2E stack replace only the OTP sender with an in-memory capture sink; there is no production bypass.
8. Current confirmation note: Stage 14A verified genuine AgentMail sends and inbox content through the official API against the isolated `cloudpulse_local_test` database. In Stage 14D Production-scoped `AGENTMAIL_API_KEY`, `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` and `ALERT_EMAIL_ENABLED=true` were configured in Vercel; a live test email from Production was accepted by AgentMail and independently verified in the inbox through the official API, with the delivery-log row persisted as `accepted` (`deliveredAt` null). Production down/recovery incident alerts were verified as honestly queued/deduped in the live API suite; actual scheduled delivery by `cloudpulse-alert-outbox` on Vercel has not yet been observed. In Stage 15 the Production `AGENTMAIL_API_KEY` was refreshed via stdin and the signup OTP was live-verified end to inbox receipt (`"Your CloudPulse verification code"`, `2026-12-19T06:33:29.159Z`); Production account creation was intentionally not completed to avoid a test user.

## 9. Step 5 — Post-deploy verification checklist

Run these against the real deployed origin (replace `<project>`):

```bash
# 1. Health through the same-origin API function (expect 200 + schedule metadata)
curl -sS https://<project>.vercel.app/api/health

# 2. CSRF is enforced through the rewrite (expect 403 CSRF_INVALID)
curl -sS -X POST https://<project>.vercel.app/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"nobody@example.com","password":"wrong-password-1"}'

# 3. Protected route without a session (expect 401 UNAUTHENTICATED)
curl -sS https://<project>.vercel.app/api/v1/services

# 4. Deep link serves the SPA (expect HTTP 200 and HTML)
curl -sSI https://<project>.vercel.app/incidents

# 5. Cookies are HttpOnly + Secure + SameSite through the same-origin API
curl -sS -D - -o /dev/null https://<project>.vercel.app/api/v1/auth/csrf | grep -i set-cookie
#    expect: cp_csrf=...; Path=/; Secure; SameSite=Lax

# 6. Schedule metadata is present
curl -sS https://<project>.vercel.app/api/health | grep -o '"schedules":.*'
```

Manual browser / operations pass:

- [ ] Register a new account on the Vercel URL; land on the empty Overview. Confirm hosted schedule notices are shown where relevant.
- [ ] Add a service (for example `https://example.com`); press **Check now** to see an immediate result, then confirm a scheduled check (`trigger: "scheduled"`) appears within the Hobby ~15–30 minute window. Status becomes **Operational** and History shows the check rows.
- [ ] Pause / resume, edit and delete a service; delete removes its checks, incidents and alert records.
- [ ] Add a service pointing at an unreachable public host (for example `https://nonexistent.invalid`); a `Down` check opens an incident; Incidents → Acknowledge → Resolve works; recovery auto-resolves.
- [ ] Analytics shows real numbers for the 24h / 7d / 30d ranges (not placeholders).
- [ ] Reload the page: the session persists (cookie refresh). Sign out: redirected to `/login`; visiting `/services` redirects to `/login`; signing in returns to `/services`.
- [ ] Alert settings shows the real AgentMail status and outbox schedule metadata; **Send test email** records the real outcome (`Accepted` is not inbox delivery); verify actual receipt in the destination mailbox/AgentMail inbox; check an incident email is queued and then delivered by the scheduled outbox function or fails honestly (allow up to ~45 minutes on Hobby).
- [ ] DevTools → Application → Cookies: `cp_access` (HttpOnly, Lax, 15 min), `cp_refresh` (HttpOnly, Strict, `/api/v1/auth`, 7 days), `cp_csrf` (readable, Lax). No tokens are present in `localStorage`/`sessionStorage`.
- [ ] Request a private target (e.g. `http://169.254.169.254/latest/meta-data/`) as a service URL: rejected by the URL policy; a public host that redirects to a private address is blocked at check time (check error type `blocked`, message `Redirect target is not allowed`).
- [ ] Vercel function logs contain JSON Pino lines with `[redacted]` in place of cookies, authorization headers, CSRF tokens and passwords; no secret values or database URI appear in build/runtime logs.
- [ ] Scheduled functions: confirm in Vercel dashboard/observability that `cloudpulse-monitor` and `cloudpulse-alert-outbox` runs occur, that a non-CloudEvent request cannot reach them (no public URL), and that duplicate executions with the same `executionId` do not duplicate checks/sends. Check the `schedulerun` ledger and Atlas collections for expected documents.
- [ ] Billing/limits: confirm the team's Schedules usage stays below the Hobby 5,000 runs/billing period; remember exceeding it blocks scheduled/manual runs until the next period.

## 10. Validation evidence (Stage 15 + Stage 14D + Stage 14C + Stage 14B + Stage 14A)

### Stage 15 Production live verification (2026-12-19, passed)

With explicit user approval, commit `a3fb83e` was deployed as Production deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` (READY, created 2026-12-19T06:31:00Z), served at `https://cloudpulse-faem6bagp-blankusers-projects.vercel.app` with aliases `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app`. Production has 30 variables (4 sensitive, 0 `VITE_*`); `AGENTMAIL_API_KEY` was refreshed via stdin without printing the secret and `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` / `ALERT_EMAIL_ENABLED=true` are set. Deployment Protection remains enabled (`all_except_custom_domains`, project `protectionBypass` count 0), and `vercel.json` retains `git.deploymentEnabled: false`.

| Check | Result |
| --- | --- |
| Stage 15 local suite on `a3fb83e` | ✅ typecheck, lint 0 problems, server 17 files / **224 tests**, client 16 files / **85 tests**, build, E2E 2/2, `verify:vercel-local` **29/29**, screenshots 13 PNGs, `npm audit --omit=dev` 0 vulnerabilities |
| Production health | ✅ `GET /api/health` `200`, `environment: "production"`, `database: "connected"`, schedule metadata present |
| Registration start (live browser) | ✅ `POST /api/v1/auth/register` `202` with `verificationRequired: true`, no `cp_access`/`cp_refresh` cookies; OTP screen, input, verify button, and `Resend code in 60s` rendered; 0 page errors / failed requests |
| AgentMail OTP inbox receipt | ✅ Official API inbox list `200`; `"Your CloudPulse verification code"` from `AgentMail <cloudpulse@agentmail.to>` to `cloudpulse@agentmail.to` at `2026-12-19T06:33:29.159Z` |
| Verify-to-account on Production | ⏭️ Intentionally not completed to avoid leaving a live test user; the pending challenge expires via its 10-minute TTL (`expiresAt` `2026-12-19T06:43:28.540Z`). Covered against isolated stacks by integration tests, E2E, and `verify:vercel-local` |

### Stage 14D automated validation (historical)

Stage 14D fixes were validated on 2026-12-19 (commits `c038fad` and `1030424`) with the full suite after Production deployment work; Stage 14C validation on 2026-12-18 (commit `4670d12`) ran the same suites with 77 client tests:

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 17 files / **215 tests** (includes `serverless.test.ts` 21 tests and `env.test.ts` 3 tests) |
| `npm run test:client` | ✅ 16 files / 80 tests |
| `npm run build` | ✅ server `tsc` + client Vite production build |
| `npm run test:e2e` | ✅ 2/2 Playwright tests (Chromium, isolated stack) |
| `npm run verify:vercel-local` | ✅ **28/28** compatibility checks (adds `installCommand --include=dev` and `git.deploymentEnabled: false` assertions) |
| Production live API (`https://cloudpulse-gilt.vercel.app`) | ✅ **103/103** checks |
| Production live browser (desktop 1366x900, tablet 820x1180, mobile 390x844) | ✅ **34/34** checks |
| `npm audit --omit=dev` | ✅ 0 vulnerabilities |

The compatibility harness (`scripts/verify-vercel-local.mjs`) simulates the `vercel.json` `/api/*` rewrite, sets all runtime env explicitly in a temp directory (never reads `.env`), imports the real compiled entry points, and verifies health/schedule metadata, traversal rejection, CORS allow/deny/preflight, CSRF/cookies, nested CRUD/query preservation, invalid CloudEvent `400`/valid `200`, duplicate `executionId` skipped, concurrent monitoring invocations claiming a due service exactly once, outbox queued → honest `skipped`/`deliveredAt: null`, duplicate outbox `executionId` not processing newly queued alerts, rate limiting `429` and the JSON `404` envelope.

### Stage 14C Preview verification history (DB-independent only; superseded by Stage 14D Production verification)

- **Deployed Preview verified (DB-independent, via protection bypass):** 20/22 checks passed. Passing: SPA HTML/assets/CSS served, baseline security headers, no localhost/secret markers in HTML/assets, deep-link and nested-route SPA fallback, `/api/*` rewrite reaches Express, health payload shape/redaction/honest DB state, Helmet headers/no `X-Powered-By`, stable and immutable Preview origins accepted by CORS/CSRF origin checks, disallowed origin rejected `403 ORIGIN_NOT_ALLOWED`, CORS preflight for the Preview origin, unknown nested API route returns JSON 404, nested `/api/v1/services` reaches Express, traversal rejected, malformed JSON `400 MALFORMED_JSON` without stack.
- **Failures (DB-dependent only):** `GET /api/v1/auth/csrf` returned `503` with no cookie and a direct-origin CSRF check returned `503`; `/api/health` returned `503` with `{"status":"degraded","environment":"production","database":"disconnected"}`. These are consequences of the Atlas TLS block, not static/rewrite failures.
- **Preview environment (historical Stage 14C state):** 30 project variables targeted Preview only and Production had 0 project entries at that time; no `VITE_*` keys existed. Preview uses `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=1`, `RATE_LIMIT_ENABLED=true`, `AUTH_RATE_LIMIT_MAX=30`, `API_RATE_LIMIT_MAX=600`, `MONITOR_ALLOW_PRIVATE_TARGETS=false`, `CLIENT_ORIGIN=https://cloudpulse-preview-blankusers-projects.vercel.app`, `MONGODB_URI` path `/cloudpulse_preview` and distinct JWT secrets (values never displayed). Sensitive values are write-only in Vercel; `vercel env pull` returns `[SENSITIVE]` placeholders.
- **Preview Schedules:** CLI inspection (`vercel schedules list --user 5oMHBdMJCmZwpzNMYEn4IXo9 --git-branch stage14c-preview --scope blankusers-projects --json`) shows two static Preview schedules: `cloudpulse-monitor` (`*/15 * * * *`, UTC, jitter 15, target `api/monitor`, id `sch_01MA495HVQE5J4CFDAYD1H35NX`) and `cloudpulse-alert-outbox` (`*/30 * * * *`, UTC, jitter 15, target `api/alert-outbox`, id `sch_01MA495HVRQK5QTPS6YQ848GK1`). Both are `state: inactive` (Preview default). Preview schedule dispatch has not been invoked or evidenced.
- **Atlas TLS blocker (evidence):** shard hosts `ac-vt8xhuf-shard-00-00/01/02.gjftomx.mongodb.net:27017` resolve to `159.41.224.195` / `.179` / `.173`; TCP connects but TLS handshakes fail with `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR` (SSL alert 80) on all three shards from the local host, from the Vercel Preview function, and from independent external probes. A 15-minute background TLS probe (60 attempts, 10:55–11:11 UTC) plus a direct probe at 11:11:36 UTC still failed after the user re-saved Atlas network access and confirmed the hostname matches the Connect dialog, the `0.0.0.0/0` rule is Active in the same project, the cluster is running, and Data Explorer works. Atlas status page was operational. The agent did not modify Atlas network rules, users or data.
- **Not verified because of the block:** `database: "connected"`, CSRF/cookies, auth register/login/refresh/logout, service CRUD/ownership, monitoring/leases/concurrency, incidents/dedupe/recovery, analytics, live SSRF checks, rate-limit `429` on Preview, AgentMail acceptance/inbox/format/idempotency/failure/statuses, Preview schedule dispatch, and desktop/tablet/mobile browser flows/screenshots. Live verification harnesses were prepared outside the repository (not committed).
- **Production bootstrap state (historical, superseded in Stage 14D):** deployment `dpl_7HPAhfNBtYRWmMdKFaBsDmfD8PnP` (`https://cloudpulse-gilt.vercel.app`) was READY but had no project environment variables and its auto-created Production schedules recorded failed invocations. It was replaced by configured Production releases in Stage 14D.
- **Deployment Protection:** `ssoProtection.deploymentType = "all_except_custom_domains"`; an unauthenticated Preview request returned `302` to Vercel SSO after the temporary bypass was revoked (project `protectionBypass` count 0).

### Stage 14D Production live verification (historical, 2026-12-19, passed)

With explicit user approval Production was configured and released. The Stage 14D Production deployment `dpl_AGFG3gbpkzc6R4YCqphtH7Jtowqu` (commit `1030424`, READY, created 2026-12-19T04:04:56Z) was served at `https://cloudpulse-oerx5iahe-blankusers-projects.vercel.app` with aliases `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app`. Prior Production deployments in this stage: `dpl_62HfMtPdj7wHvyhr51hGciGAnBHn` (`c038fad`, mobile overflow + logout refetch burst fix), `dpl_FAwJVRBJBa1K7pzFjxtoji7PoGVQ` (`0af4f3c`). It was superseded by the Stage 15 deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` (`a3fb83e`).

- **Production environment:** 30 project entries target Production (4 sensitive: `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AGENTMAIL_API_KEY`; 0 `VITE_*` entries). `MONGODB_URI` targets the dedicated `cloudpulse_production` database (isolated from local `cloudpulse` and Preview `cloudpulse_preview`); JWT secrets are fresh Production-only values; `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=1`, `RATE_LIMIT_ENABLED=true`, `AUTH_RATE_LIMIT_MAX=30`, `API_RATE_LIMIT_MAX=600`, `MONITOR_ALLOW_PRIVATE_TARGETS=false`, rate/monitoring/outbox limits and schedules set, `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true`, `CLIENT_ORIGIN=https://cloudpulse-gilt.vercel.app,https://cloudpulse-blankusers-projects.vercel.app`. Sensitive values are server-side only and were never printed or committed.
- **Health and protection:** `GET https://cloudpulse-gilt.vercel.app/api/health` returned `200` with `status: "ok"`, `environment: "production"`, `database: "connected"`, and honest Hobby schedule metadata (`*/15 * * * *` monitoring, `*/30 * * * *` outbox, jitter 15). Deployment Protection remains enabled (`all_except_custom_domains`, project `protectionBypass` count 0); the Production alias was verified directly without a bypass. `vercel.json` retains `git.deploymentEnabled: false`.
- **Schedules:** Production static schedules `cloudpulse-monitor` (`*/15 * * * *`, target `api/monitor`) and `cloudpulse-alert-outbox` (`*/30 * * * *`, target `api/alert-outbox`) are active with jitter 15. A real Production `cloudpulse-monitor` dispatch was observed in Vercel function logs: the 04:00 UTC window executed at 04:11 UTC, connecting to MongoDB, claiming/completing 29 services with 0 failed. An actual `cloudpulse-alert-outbox` scheduled dispatch has not yet been observed in logs; its endpoint authorization, idempotency and lease behavior are covered by tests.
- **Production live API suite (103/103 passed, 2026-12-19T04:08:00Z-04:09:48Z):** health/schedule metadata/Helmet/no `X-Powered-By`/no leakage, CSRF bootstrap and cookie attributes (HttpOnly/Secure/SameSite/Path), CORS allow/deny/preflight for Production origins, 401/403/404/400 envelopes without stacks, traversal rejection, registration (with PublicUser redaction), duplicate 409, strict validation, login, access/refresh cookie rotation, refresh replay rejection, logout revocation, password change revocations, profile and alert preferences, 11 SSRF/URL-policy blocks, cross-user ownership isolation, service CRUD/pause/resume, live manual checks, incident open/dedupe/auto-resolve/manual-resolve, analytics exact math and UTC trends, alert honesty (`queued`/dedupe), AgentMail test email accepted and verified in the `cloudpulse@agentmail.to` inbox via the official API with delivery-log row `accepted`, and manual-check rate-limit `429`.
- **Production live browser suite (34/34 passed, 2026-12-19T04:06:59Z-04:07:52Z, desktop 1366x900, tablet 820x1180, mobile 390x844):** signed-out protected-route redirect, registration via UI, authenticated shell landmarks/lang/title/primary nav, keyboard skip link first Tab focus, desktop Overview/Services/History no horizontal overflow, Add service dialog, Check now up/down with incident display, nested service route refresh preserving session/data, incident acknowledgement + badge update, History listing, Analytics computed overview/per-service breakdown, Alert settings AgentMail ready + delivery address + test email accepted + log, User settings profile values/edit persistence, populated Overview, mobile drawer navigation, mobile overflow checks. Zero unexpected console errors, page errors, failed same-origin requests or unexpected 4xx/5xx responses; only whitelisted signed-out boot `/auth/me` and `/auth/refresh` 401s occurred.
- **Bugs fixed during verification:** `c038fad` restored base `grid-cols-1` on responsive grid containers (mobile overflow) and prevented logout refetch bursts; `1030424` added `abortActiveRequests()` in `client/src/services/api.ts` and pre-logout query cancellation + abort in `client/src/features/auth/auth-context.tsx` so in-flight requests do not race token revocation, with regression tests (`api.test.ts`, `auth-context.test.tsx`).
- **Test data note:** Production currently contains test users/services/checks/incidents/alerts created during verification; cleanup is pending. Test alert emails went only to the configured `cloudpulse@agentmail.to` inbox.
- **Preview status after Stage 14D:** the stable Preview alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains on `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) with its earlier 20/22 DB-independent checks. DB-backed Preview verification was not separately re-run after Atlas connectivity recovered because live verification was performed against Production; Preview does not include `c038fad`/`1030424`.
- **Evidence:** live harnesses and JSON evidence/screenshots were kept in the session temp directory outside the repository (`stage14d-live-api-evidence.json`, `stage14d-live-browser-evidence.json`, `stage14d-browser-evidence/`).

Stage 14B validation (historical) was run locally on 2026-12-18 with no Vercel CLI project commands: 212 server tests (16 files), 77 client tests, 2/2 E2E, 26/26 `verify:vercel-local`, `npm audit` 0 vulnerabilities.

**`vercel dev --local` limitation:** running `vercel dev --local` (and local schedule invocation through the CLI) failed on this Windows host with `EPERM` creating a symlink under `C:\Users\Ares\AppData\Local\com.vercel.cli\Cache\builders-vlt\...` (no `SeCreateSymbolicLinkPrivilege`). Local compatibility was exercised through the non-linking harness above and the full test suites; real cloud Preview static/rewrite checks were subsequently verified in Stage 14C.

Stage 14A (historical, still valid evidence for the shared application code and AgentMail integration) passed locally against isolated Atlas database `cloudpulse_local_test`: 27/27 DB/index checks, 100/100 strict API/security checks, 55/56 controlled-target harness (sole failure a transient Atlas connection, corrected by standalone direct-DB verification 11/11), 73/73 browser checks, 16 genuine AgentMail inbox messages verified via the official API, outbox resume `queued → accepted`, failed invalid-key record with no message sent, and `deliveredAt: null` everywhere. Full details in [`docs/testing/local-production-validation.md`](../testing/local-production-validation.md).

**Still not verified on Vercel after Stage 15:** actual scheduled dispatch of `cloudpulse-alert-outbox` in Production function logs, live DB-backed re-verification of the Preview deployment (which still runs `4670d12` and predates Stage 15), completing the OTP verify-to-account step against Production (deliberately skipped to avoid a live test user; covered locally against isolated stacks), provider `message.delivered` webhook evidence (not implemented), non-Chromium browsers, and load/soak behavior at scale. Genuine AgentMail sends and inbox presence were verified locally in Stage 14A, from Production in Stage 14D (test alert), and from Production in Stage 15 (signup OTP) via the official API; `delivered` remains reserved for future provider webhook evidence.

## 11. Rollback and operations

- **Code rollback:** automatic Git deployments are currently disabled (`vercel.json` `git.deploymentEnabled: false`). Revert the offending commit on `main` and push, then deploy explicitly (or re-enable Git deployments only when release plumbing is approved). Vercel also supports instant rollback to a previous deployment in the dashboard. Promoting or rolling back a deployment applies that deployment's schedules.
- **Env change rollback:** update the variable in the Vercel project settings and redeploy (env changes apply to new deployments). Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` immediately invalidates all existing sessions.
- **Database:** Atlas indexes (unique email, unique partial active incident, unique partial alert dedupe key, outbox scan index, `schedulerun` unique `(schedule, executionId)` TTL 7 days, TTL check retention) are created by Mongoose when models connect; verify they exist after the first deploy and before schema-changing releases. Enable Atlas backups or take a manual snapshot before schema-changing releases.
- **Logs:** Vercel captures function runtime logs (Pino JSON). `LOG_LEVEL=info` is a sensible default. Never lower the Pino redaction list.
- **Costs / limits:** Vercel Hobby Schedules: 15-minute minimum, 15-minute jitter always, 100 schedules, 5,000 runs/billing period; default schedules consume roughly 4,320–4,464 runs per 30–31 days, so monitor usage and avoid extra schedules. Function maxDuration is 300 s max/default on Hobby (API function is configured to 30 s). Hobby has bandwidth/function limits and is intended for non-commercial use — check current plan terms before a real launch. Re-check Vercel limits before deploying.
- **Stopping hosted monitoring temporarily:** remove or disable the `cloudpulse-monitor` schedule in `vercel.json`/Vercel and redeploy; `MONITOR_ENABLED=false` only affects the local Node scheduler. Pausing services in the UI also stops them being claimed.

## 12. Known limitations at go-live

| Limitation | Impact / mitigation |
| --- | --- |
| Preview not separately re-verified after Atlas recovered | Production was configured and live-verified in Stage 14D (`103/103` API, `34/34` browser) and updated/live-verified for Stage 15 OTP signup. The Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains on `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) with its earlier 20/22 DB-independent checks; it predates the final client fixes `c038fad`/`1030424` and Stage 15. |
| Vercel Hobby schedule cadence | Monitoring is best-effort ~15–30 minutes (`*/15` + 15 min jitter); outbox delivery can lag ~45 minutes (`*/30` + 15 min jitter). Shorter service intervals are not honored hosted; surfaced in health/status/UI notices. |
| Schedules Beta + Hobby run budget | Schedules must be enabled for the team or deploy fails; function targets are not retried; duplicate/late runs possible (deduped by `executionId`, leases and idempotency keys); exceeding 5,000 runs/billing period blocks runs until next period. Default schedules already use ~4.3–4.5k/month. |
| In-memory rate-limit store | Limits are per function instance/isolate and reset on cold starts/deploys; not shared across concurrent serverless instances. Use an edge/WAF/shared store limiter for stricter global limits. |
| `vercel dev --local` not runnable on this Windows host | CLI cache symlink `EPERM`; actual handlers verified by `verify:vercel-local` + Vitest suites. Hosted static/rewrite/API/browser flows were verified live against Production in Stage 14D. |
| Alert-outbox scheduled dispatch not yet observed in Production logs | Production `cloudpulse-monitor` dispatch was observed (29 services claimed/completed, 0 failed); actual `cloudpulse-alert-outbox` scheduled dispatch has not been observed. Outbox idempotency/lease behavior is covered by integration and compatibility tests. |
| Production test data not yet cleaned up | Verification created test users/services/checks/incidents/alerts in `cloudpulse_production`; cleanup is pending. Test emails were sent only to `cloudpulse@agentmail.to`. |
| `0.0.0.0/0` on the development Atlas cluster | Restrict network access for production; Vercel Hobby has no fixed egress IPs, so fixed allowlisting requires a plan/feature that provides static egress or PrivateLink. |
| No re-authentication for email change | A stolen session can change the account email; see `docs/security/security-review.md` residual risks. |
| No per-account login lockout / CAPTCHA | IP rate limits bound abuse; add account lockout or a CAPTCHA if exposed at scale. |
| DNS-rebinding edge in SSRF checking | Every DNS answer is validated in the custom `lookup` and redirects are re-validated; a residual TOCTOU window on some platforms is documented. Probes never read response bodies and have hard timeouts. |
| Email deliverability | Depends on AgentMail/inbox acceptance and recipient mailbox acceptance. `Accepted` is recorded honestly as provider acceptance only; inbox delivery is not confirmed until provider delivery evidence exists. Failures record a safe `errorCode`/detail. |
| Alert delivery evidence | `delivered` is reserved for a future AgentMail `message.delivered` webhook handler; there is no webhook ingestion yet, so successful sends end as `accepted` with `deliveredAt: null`. Legacy alerts with old `sent` status are not migrated. |
| Load/soak testing | Leases, idempotency and bounded ticks are tested for concurrent/overlapping invocations, but the system has not been load-tested on Vercel at scale. |

## 13. Security go-live checklist

- [ ] Vercel project exists with Preview/Production env configured appropriately and Schedules enabled for the team (`schedule/v1beta` requires it). (Stage 15: 30 Preview + 30 Production vars configured, 0 `VITE_*`; Production schedules active; Stage 15 Production live-verified.)
- [ ] Preview deployment was verified (health + schedule metadata, CSRF/CORS/cookies, SPA deep links, scheduled function observability) **before** any production deployment, with explicit user confirmation for production. (Stage 14D: Production live verification passed 103/103 API and 34/34 browser with explicit approval. Preview DB-backed verification was not separately re-run; the stable Preview remains at `4670d12` and predates Stage 15.)
- [ ] All environment variables are server-side in the Vercel project; **no secrets in `VITE_*`**; `VITE_API_BASE_URL` is relative `/api/v1` or unset.
- [ ] `NODE_ENV=production` (stack traces hidden, secure cookies forced), `MONITOR_ALLOW_PRIVATE_TARGETS=false`, `RATE_LIMIT_ENABLED=true`.
- [ ] `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are distinct, random, ≥ 32 chars.
- [ ] `CLIENT_ORIGIN` lists only real exact frontend origin(s) (no `*`, no `http://localhost` in production); remove temporary preview origins when done.
- [ ] `COOKIE_DOMAIN` unset; `COOKIE_SECURE=true`; `TRUST_PROXY_HOPS=1` (or unset in production; do not set 2).
- [ ] Atlas user is least-privilege and network access is restricted where possible; seed scripts were never run against production Atlas.
- [ ] `AGENTMAIL_API_KEY` exists only in Vercel server-side environment variables (never in Git, committed files, frontend variables, CLI args, logs, screenshots or docs); `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`; `ALERT_EMAIL_ENABLED=true` or intentionally disabled.
- [ ] Scheduled functions are private (`schedule/v1beta` trigger, no public URL, no `CRON_SECRET` needed); non-CloudEvent requests are rejected with `400`; schedule metadata in env matches `vercel.json`.
- [ ] No `.env`, `atlas-credentials.env`, `.vercel`, tokens or credentials are tracked in Git (`git ls-files | grep -i env` shows only `.env.example`).
