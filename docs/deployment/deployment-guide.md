# CloudPulse — Deployment Guide (Vercel-only)

> **Honest status (updated after Stage 14B, 2026-12-18):** Stage 14B has prepared and locally verified a **Vercel-only serverless architecture**. **No Vercel project has been created, named or linked automatically, no production environment variables have been configured in Vercel, and no preview or production deployment has been executed.** The work stops at the mandatory manual project-creation gate: the user must create/name the Vercel project first, and any later linking/deployment requires explicit user confirmation (with a preview verified before production).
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
                                                        │  └──► MongoDB Atlas (cloudpulse)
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
| `vercel.json` | Root Vercel config: `installCommand: "npm ci"`, `buildCommand: "npm run build -w server && npm run build -w client"`, `outputDirectory: "client/dist"`; functions for `api/index.mjs` (maxDuration 30), `api/monitor.mjs` and `api/alert-outbox.mjs` (maxDuration 300, `experimentalTriggers: schedule/v1beta`, `includeFiles` for `server/dist/**` and `server/package.json`); static `schedules` (`cloudpulse-monitor`, `cloudpulse-alert-outbox`); `/api/(.*)` → `/api/index?__path=$1` rewrite; SPA fallback; baseline static response headers |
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
3. A Vercel account/team (current CLI login: `kuro1228` / team `Out-Break`, plan **Hobby**). **Schedules enabled for that team** (Schedules beta) before deploying.
4. Optional: AgentMail API key for the existing `cloudpulse@agentmail.to` inbox, supplied **only as a server-side Vercel environment variable** (never committed, passed on CLI arguments, pasted into chat/screenshots, or exposed to the SPA). Without it alerts are recorded as `skipped` and the UI says **Not configured** — nothing is faked.

> **Hard stop — manual Vercel project creation:** the assistant must **not** run `vercel link`, `vercel project add`, `vercel deploy`, `vercel --prod`, or any project-creation API, and must not create or name a project on the user's behalf. The user manually creates/names the Vercel project first and explicitly confirms before any linking/deployment. After that, deploy a **preview** and verify it before any production deployment with explicit confirmation.

When the user creates the project in the Vercel dashboard (Add New → Project → import `ToTheBlankWorld/CloudPulse`, branch `main`):

| Project setting | Value |
| --- | --- |
| Root Directory | Repository root (the workspace root containing `vercel.json`, `api/` and both workspaces) |
| Framework Preset | Other / leave auto-detected defaults; root `vercel.json` defines `installCommand`, `buildCommand` and `outputDirectory` |
| Install Command | `npm ci` (from `vercel.json`) |
| Build Command | `npm run build -w server && npm run build -w client` (from `vercel.json`) |
| Output Directory | `client/dist` (from `vercel.json`) |
| Node.js version | ≥ 22 (matches `engines`; current project default can stay on the latest 22.x) |
| Environment Variables | Server-side only; see Step 2 below. No `VITE_*` secrets; `VITE_API_BASE_URL` can stay unset/relative `/api/v1` |
| Schedules | Enable Schedules for the team before the first deployment containing `schedule/v1beta` triggers |

## 4. Step 1 — Prepare Atlas

1. Use a **dedicated database user** for production with the `readWrite` role on the `cloudpulse` database only (not an atlasAdmin user). URL-encode special characters in the password when building the connection string.
2. Network access:
   - Best: restrict Atlas access to fixed egress IPs or PrivateLink. **Vercel Hobby does not provide fixed egress IPs**; fixed-address allowlisting requires a plan/feature that provides static egress (not Hobby). The existing development cluster allows `0.0.0.0/0` — it works for a demo, but it is **not** the recommended production posture and must be recorded as a residual risk in any hand-off.
   - If you keep an open Atlas access list temporarily, keep the database user least-privilege and consider rotating credentials after testing.
3. Confirm the connection string form:
   `mongodb+srv://<user>:<encoded-password>@cluster0.gjftomx.mongodb.net/cloudpulse?retryWrites=true&w=majority`
4. Never run seed scripts against production Atlas (`npm run seed` is for local/demo databases only).

## 5. Step 2 — Environment variables (server-side only, after manual project creation)

Set these in the Vercel project settings (dashboard or the CLI after the user has created/linked the project — never pass secret values on command lines or write them into files in the repository):

| Variable | Required in production | Recommended value | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `production` | Forces `COOKIE_SECURE=true`, hides stack traces, defaults `TRUST_PROXY_HOPS` to `1` |
| `MONGODB_URI` | Yes (secret) | Atlas URI from Step 1 | Cached connection across warm invocations; failure resets the cached promise and returns 503 on non-health routes |
| `JWT_ACCESS_SECRET` | Yes (secret) | Random 48–96 hex chars | Must differ from refresh secret; ≥ 32 chars |
| `JWT_REFRESH_SECRET` | Yes (secret) | Random 48–96 hex chars | Rotating either secret invalidates existing sessions |
| `ACCESS_TOKEN_TTL_SECONDS` | No | `900` | 15-minute access tokens |
| `REFRESH_TOKEN_TTL_DAYS` | No | `7` | 7-day refresh tokens |
| `CLIENT_ORIGIN` | Yes | `https://<project>.vercel.app` | Exact production origin, comma-separated allowlist (no trailing slash). Add exact preview origins separately when testing previews |
| `COOKIE_SECURE` | No | `true` | Also forced in production; leave `COOKIE_DOMAIN` unset for host-only cookies |
| `COOKIE_DOMAIN` | No | *(unset)* | Do not set a parent domain for `*.vercel.app`; host-only cookies on the same origin |
| `TRUST_PROXY_HOPS` | No | `1` (or unset in production) | Single Vercel function proxy hop; see [Proxy hops](#7-proxy-hops-and-trust-proxy) |
| `RATE_LIMIT_ENABLED` | No | `true` | Keep enabled in production |
| `AUTH_RATE_LIMIT_MAX` | No | `30` | Per 15 min on `/auth/register` and `/auth/login` per IP |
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
| `AGENTMAIL_API_KEY` | Optional (secret) | Real key for `cloudpulse@agentmail.to` | **Server-side only.** Sent only in `Authorization: Bearer …` to `https://api.agentmail.to/v0`. Never expose via `VITE_*` or logs. Leave blank for honest `skipped` alerts |
| `AGENTMAIL_INBOX_ID` | No | `cloudpulse@agentmail.to` | Sending inbox |
| `ALERT_EMAIL_ENABLED` | No | `true` | Master email kill switch; delivery still requires `AGENTMAIL_API_KEY` and `AGENTMAIL_INBOX_ID` |
| `LOG_LEVEL` | No | `info` | Pino JSON logs; secrets, cookies and tokens are redacted |
| `VITE_API_BASE_URL` | No | `/api/v1` (or unset) | Build-time SPA API base; keep relative so cookies stay first-party on the Vercel origin. **Never put secrets in `VITE_*`** |
| `PORT` / `MONITOR_ENABLED` / `MONITOR_TICK_MS` | No | — | Local Node server settings only; Vercel Functions do not use `PORT` or the in-process scheduler |

`COOKIE_DOMAIN` is intentionally **not** set: the SPA and API share the Vercel origin, so cookies must stay host-only there.

## 6. Step 3 — Preview verification, then production (only after manual project creation and user confirmation)

Do **not** run any of these steps until the user has manually created/named the Vercel project and explicitly confirmed linking/deployment. Use server-side project environment variables for secrets — never CLI arguments.

1. Populate the Vercel project's environment variables from Step 2 for the Preview (and later Production) environments. Set `CLIENT_ORIGIN` to the exact preview origin while validating a preview (Vercel preview URLs are unique per deployment, e.g. `https://<project>-<hash>-<team>.vercel.app`); remember `CLIENT_ORIGIN` is an exact-match allowlist, so an unlisted preview origin receives `403 ORIGIN_NOT_ALLOWED`.
2. Ensure **Schedules** is enabled for the team, then deploy a **preview** (not production) and wait for the build (`npm ci`, server `tsc`, client Vite build to `client/dist`).
3. Verify the preview:
   - `GET https://<preview-origin>/api/health` returns `200` with `database: "connected"` and `schedules.monitoring` / `schedules.alertOutbox` metadata (`*/15 * * * *` / `*/30 * * * *`, `jitterMinutes: 15`, `mode: "scheduled-tick"`).
   - `POST https://<preview-origin>/api/v1/auth/login` without CSRF returns `403 CSRF_INVALID` (the rewrite + Express middleware chain works).
   - `GET https://<preview-origin>/api/v1/services` without a session returns `401 UNAUTHENTICATED`.
   - `GET https://<preview-origin>/incidents` returns HTTP 200 HTML (SPA fallback, no Vercel 404).
   - Cookie check: `curl -sS -D - -o /dev/null https://<preview-origin>/api/v1/auth/csrf | grep -i set-cookie` shows `cp_csrf=...; Path=/; Secure; SameSite=Lax` (not `HttpOnly`).
   - Verify in Vercel function logs that the API booted without leaking configuration; no secrets in logs.
   - Verify Schedules: private schedule functions have no public URL; check Vercel dashboard function/schedule observability for runs after the first scheduled window, and confirm `schedulerun` ledger rows appear in Atlas without duplicate executions. Do not expect a scheduled run immediately after deploy — with 15–30 min jitter it can take up to ~30 minutes (monitor) / ~45 minutes (outbox).
   - Verify monitoring end-to-end on the preview: register a throwaway account, add `https://example.com`, press **Check now** to confirm immediate probing works, then confirm a scheduled tick runs it within the Hobby window and records `trigger: "scheduled"` checks. Shorter intervals (e.g. 30 s/60 s) are visible in the UI but not honored by the hosted schedule.
4. Only after the preview passes and the **user explicitly confirms production deployment**, promote/deploy to production (no `vercel --prod` or production deploy before this confirmation). Note the production URL `https://<project>.vercel.app`, set `CLIENT_ORIGIN` to that exact origin, and redeploy if it changed.
5. Repeat the post-deploy checklist in [Step 5](#9-step-4--agentmail-for-alert-emails) below against the production URL.

Notes:

- **Preview deployments** use different `*.vercel.app` origins. `CLIENT_ORIGIN` is an exact-match allowlist, so add only the specific preview origin(s) you need (or use the preview origin in Preview-scoped env vars), and remove them when done.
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
7. Local confirmation note: Stage 14A verified genuine AgentMail sends and inbox content through the official API against the isolated `cloudpulse_local_test` database; production sends from Vercel have not been exercised because no project/deploy or Vercel env vars exist yet.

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

## 10. Local validation evidence (Stage 14B + Stage 14A)

Stage 14B validation was run locally on 2026-12-18 with no Vercel CLI project commands:

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 16 files / **212 tests** (includes `server/tests/integration/serverless.test.ts`, 21 tests) |
| `npm run test:client` | ✅ 16 files / 77 tests |
| `npm run build` | ✅ server `tsc` + client Vite production build |
| `npm run test:e2e` | ✅ 2/2 Playwright tests (Chromium, isolated stack) |
| `npm run verify:vercel-local` | ✅ **26/26** compatibility checks against actual `api/index.mjs`, `api/monitor.mjs`, `api/alert-outbox.mjs` and ephemeral MongoDB |
| `npm audit` | ✅ 0 vulnerabilities |

The compatibility harness (`scripts/verify-vercel-local.mjs`) simulates the `vercel.json` `/api/*` rewrite, sets all runtime env explicitly in a temp directory (never reads `.env`), imports the real compiled entry points, and verifies health/schedule metadata, traversal rejection, CORS allow/deny/preflight, CSRF/cookies, nested CRUD/query preservation, invalid CloudEvent `400`/valid `200`, duplicate `executionId` skipped, concurrent monitoring invocations claiming a due service exactly once, outbox queued → honest `skipped`/`deliveredAt: null`, duplicate outbox `executionId` not processing newly queued alerts, rate limiting `429` and the JSON `404` envelope.

**`vercel dev --local` limitation:** running `vercel dev --local` (and local schedule invocation through the CLI) failed on this Windows host with `EPERM` creating a symlink under `C:\Users\Ares\AppData\Local\com.vercel.cli\Cache\builders-vlt\...` (no `SeCreateSymbolicLinkPrivilege`). This is an environment limitation, not an application or linking failure; no project was linked and any `.vercel` metadata was removed. Local compatibility was exercised through the non-linking harness above and the full test suites; real Vercel CLI preview/production verification remains pending the user's manual project creation.

Stage 14A (historical, still valid evidence for the shared application code and AgentMail integration) passed locally against isolated Atlas database `cloudpulse_local_test`: 27/27 DB/index checks, 100/100 strict API/security checks, 55/56 controlled-target harness (sole failure a transient Atlas connection, corrected by standalone direct-DB verification 11/11), 73/73 browser checks, 16 genuine AgentMail inbox messages verified via the official API, outbox resume `queued → accepted`, failed invalid-key record with no message sent, and `deliveredAt: null` everywhere. Full details in [`docs/testing/local-production-validation.md`](../testing/local-production-validation.md).

**Not yet verified because no Vercel project/deploy exists:** actual Vercel build/project linking, preview deployment and Vercel `/api/*` rewrite proxy in the cloud, real Vercel Schedules dispatch/CloudEvent delivery and function timeout behavior, Atlas access from Vercel Functions, production `X-Forwarded-For` behavior for `TRUST_PROXY_HOPS=1`, and AgentMail sends from the deployed Vercel origin. Genuine AgentMail sends and inbox presence were verified locally in Stage 14A via the official API; provider `message.delivered` webhook evidence for the `delivered` status is still not implemented or verified.

## 11. Rollback and operations

- **Code rollback:** revert the offending commit on `main` and push; Vercel redeploys the previous commit automatically. Vercel also supports instant rollback to a previous deployment in the dashboard. Promoting or rolling back a deployment applies that deployment's schedules.
- **Env change rollback:** update the variable in the Vercel project settings and redeploy (env changes apply to new deployments). Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` immediately invalidates all existing sessions.
- **Database:** Atlas indexes (unique email, unique partial active incident, unique partial alert dedupe key, outbox scan index, `schedulerun` unique `(schedule, executionId)` TTL 7 days, TTL check retention) are created by Mongoose when models connect; verify they exist after the first deploy and before schema-changing releases. Enable Atlas backups or take a manual snapshot before schema-changing releases.
- **Logs:** Vercel captures function runtime logs (Pino JSON). `LOG_LEVEL=info` is a sensible default. Never lower the Pino redaction list.
- **Costs / limits:** Vercel Hobby Schedules: 15-minute minimum, 15-minute jitter always, 100 schedules, 5,000 runs/billing period; default schedules consume roughly 4,320–4,464 runs per 30–31 days, so monitor usage and avoid extra schedules. Function maxDuration is 300 s max/default on Hobby (API function is configured to 30 s). Hobby has bandwidth/function limits and is intended for non-commercial use — check current plan terms before a real launch. Re-check Vercel limits before deploying.
- **Stopping hosted monitoring temporarily:** remove or disable the `cloudpulse-monitor` schedule in `vercel.json`/Vercel and redeploy; `MONITOR_ENABLED=false` only affects the local Node scheduler. Pausing services in the UI also stops them being claimed.

## 12. Known limitations at go-live

| Limitation | Impact / mitigation |
| --- | --- |
| Manual Vercel project creation pending | No project exists/linked, no env vars set in Vercel, no deploy. User must manually create/name the project first; then link/preview/verify/prod with explicit confirmation. |
| Vercel Hobby schedule cadence | Monitoring is best-effort ~15–30 minutes (`*/15` + 15 min jitter); outbox delivery can lag ~45 minutes (`*/30` + 15 min jitter). Shorter service intervals are not honored hosted; surfaced in health/status/UI notices. |
| Schedules Beta + Hobby run budget | Schedules must be enabled for the team or deploy fails; function targets are not retried; duplicate/late runs possible (deduped by `executionId`, leases and idempotency keys); exceeding 5,000 runs/billing period blocks runs until next period. Default schedules already use ~4.3–4.5k/month. |
| In-memory rate-limit store | Limits are per function instance/isolate and reset on cold starts/deploys; not shared across concurrent serverless instances. Use an edge/WAF/shared store limiter for stricter global limits. |
| `vercel dev --local` not runnable on this Windows host | CLI cache symlink `EPERM`; actual handlers verified by `verify:vercel-local` + Vitest suites. Real preview verification remains required after manual project creation. |
| `0.0.0.0/0` on the development Atlas cluster | Restrict network access for production; Vercel Hobby has no fixed egress IPs, so fixed allowlisting requires a plan/feature that provides static egress or PrivateLink. |
| No re-authentication for email change | A stolen session can change the account email; see `docs/security/security-review.md` residual risks. |
| No per-account login lockout / CAPTCHA | IP rate limits bound abuse; add account lockout or a CAPTCHA if exposed at scale. |
| DNS-rebinding edge in SSRF checking | Every DNS answer is validated in the custom `lookup` and redirects are re-validated; a residual TOCTOU window on some platforms is documented. Probes never read response bodies and have hard timeouts. |
| Email deliverability | Depends on AgentMail/inbox acceptance and recipient mailbox acceptance. `Accepted` is recorded honestly as provider acceptance only; inbox delivery is not confirmed until provider delivery evidence exists. Failures record a safe `errorCode`/detail. |
| Alert delivery evidence | `delivered` is reserved for a future AgentMail `message.delivered` webhook handler; there is no webhook ingestion yet, so successful sends end as `accepted` with `deliveredAt: null`. Legacy alerts with old `sent` status are not migrated. |
| Load/soak testing | Leases, idempotency and bounded ticks are tested for concurrent/overlapping invocations, but the system has not been load-tested on Vercel at scale. |

## 13. Security go-live checklist

- [ ] User manually created/named the Vercel project, explicitly confirmed linking/deployment, and Schedules is enabled for the team (`schedule/v1beta` requires it).
- [ ] A preview deployment was verified (health + schedule metadata, CSRF/CORS/cookies, SPA deep links, scheduled function observability) **before** any production deployment, with explicit user confirmation for production.
- [ ] All environment variables are server-side in the Vercel project; **no secrets in `VITE_*`**; `VITE_API_BASE_URL` is relative `/api/v1` or unset.
- [ ] `NODE_ENV=production` (stack traces hidden, secure cookies forced), `MONITOR_ALLOW_PRIVATE_TARGETS=false`, `RATE_LIMIT_ENABLED=true`.
- [ ] `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are distinct, random, ≥ 32 chars.
- [ ] `CLIENT_ORIGIN` lists only real exact frontend origin(s) (no `*`, no `http://localhost` in production); remove temporary preview origins when done.
- [ ] `COOKIE_DOMAIN` unset; `COOKIE_SECURE=true`; `TRUST_PROXY_HOPS=1` (or unset in production; do not set 2).
- [ ] Atlas user is least-privilege and network access is restricted where possible; seed scripts were never run against production Atlas.
- [ ] `AGENTMAIL_API_KEY` exists only in Vercel server-side environment variables (never in Git, committed files, frontend variables, CLI args, logs, screenshots or docs); `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`; `ALERT_EMAIL_ENABLED=true` or intentionally disabled.
- [ ] Scheduled functions are private (`schedule/v1beta` trigger, no public URL, no `CRON_SECRET` needed); non-CloudEvent requests are rejected with `400`; schedule metadata in env matches `vercel.json`.
- [ ] No `.env`, `atlas-credentials.env`, `.vercel`, tokens or credentials are tracked in Git (`git ls-files | grep -i env` shows only `.env.example`).
