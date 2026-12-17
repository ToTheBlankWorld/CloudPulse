# CloudPulse — Deployment Guide

> **Honest status (Stage 10, 2026-12-18):** deployment configuration and this runbook are complete and validated locally, but **no cloud deployment has been executed** — this environment has no Render or Vercel credentials. The backend was booted in local production mode (`NODE_ENV=production`) against an ephemeral MongoDB and the production-only behaviours were verified (see [Local production-mode verification](#local-production-mode-verification)).

## Topology

```text
Browser (https://<vercel-app>.vercel.app)
   │  same-origin requests; cookies are set on the Vercel host
   ├── /, /assets/*, /services, /incidents … ──────► Vercel static CDN (client/dist SPA, SPA fallback rewrite)
   └── /api/* ─────────────────────────────────────► Vercel rewrite proxy
                                                         │
                                                         ▼
                                    Render web service "cloudpulse-api" (Node 22, Express 5)
                                                         │  ├── background monitor scheduler (in-process)
                                                         │  └── optional SMTP (nodemailer)
                                                         ▼
                                              MongoDB Atlas cluster0 (database `cloudpulse`)
```

Why the Vercel rewrite instead of pointing the SPA directly at Render:

- **Cookies stay first-party.** `cp_access`/`cp_refresh` are `HttpOnly` with `SameSite=Lax`/`Strict`. Called cross-site they would never be sent by browsers; through the rewrite the browser only ever talks to the Vercel origin, so the API sets host-only cookies there. No `COOKIE_DOMAIN`, no `SameSite=None` third-party cookie problems.
- **CORS / CSRF still apply.** Browsers send `Origin: https://<vercel-app>.vercel.app` on same-origin non-GET requests, so that exact origin must be listed in the API's `CLIENT_ORIGIN` (used by both the CORS allowlist and the CSRF `Origin` check).
- **One extra proxy hop.** Requests reach Express through Vercel's rewrite proxy and Render's proxy, which is why `render.yaml` sets `TRUST_PROXY_HOPS=2` so rate limiting keys on the real client IP (see [Proxy hops](#proxy-hops-and-trust-proxy)).

## Files added for deployment

| File | Purpose |
| --- | --- |
| `render.yaml` | Render Blueprint for the API web service: Node 22, build/start commands, `/api/health` check, all non-secret env vars, `generateValue` for the two JWT secrets, `sync: false` prompts for `MONGODB_URI`, `CLIENT_ORIGIN` and `SMTP_*` |
| `client/vercel.json` | Vercel config for the SPA project when Root Directory is `client`: workspace install, Vite build, `/api/*` rewrite to the Render service, SPA fallback, baseline response headers |
| `.env.example` | Local environment template (placeholders only); now documents `TRUST_PROXY_HOPS` |
| `server/src/config/env.ts`, `server/src/app.ts` | `TRUST_PROXY_HOPS` env setting (default `1` in production, `0` elsewhere) replacing the hard-coded production `trust proxy` value |

## Prerequisites

1. GitHub repository `ToTheBlankWorld/CloudPulse` with `main` pushed.
2. MongoDB Atlas cluster (`cluster0.gjftomx.mongodb.net`) and database `cloudpulse`.
3. A Render account connected to GitHub (Blueprint support).
4. A Vercel account connected to GitHub.
5. Optional: SMTP credentials (e.g. a Resend/Brevo/SendGrid/Google Workspace SMTP app password) for real email alerts. Without them alerts are recorded as `skipped` and the UI says **Not configured** — nothing is faked.

## Step 1 — Prepare Atlas

1. Use a **dedicated database user** for production with the `readWrite` role on the `cloudpulse` database only (not an atlasAdmin user). URL-encode special characters in the password when building the connection string.
2. Network access:
   - Best: restrict Atlas access to the backend host's static egress IPs (Render offers static outbound IPs on paid instance types) or PrivateLink.
   - The development cluster currently allows `0.0.0.0/0`. It works for a quick demo, but it is **not** the recommended production posture — note it in any hand-off.
3. Confirm the connection string form:
   `mongodb+srv://<user>:<encoded-password>@cluster0.gjftomx.mongodb.net/cloudpulse?retryWrites=true&w=majority`

## Step 2 — Backend on Render

### Option A — Blueprint (recommended)

1. Render Dashboard → **New → Blueprint** → select the `ToTheBlankWorld/CloudPulse` repository on branch `main`.
2. Render reads `render.yaml` and shows the `cloudpulse-api` web service. Fill the prompted (`sync: false`) values:
   - `MONGODB_URI` — the Atlas connection string from Step 1.
   - `CLIENT_ORIGIN` — the Vercel production URL from Step 3 (you can enter a placeholder such as `https://cloudpulse.vercel.app` now and update it after the Vercel deploy; the API only needs the exact origin once the SPA is live).
   - `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — leave empty if you do not have SMTP yet. With an empty `SMTP_HOST` the alert page honestly reports **Not configured**.
3. Apply the Blueprint. Render generates two distinct base64 256-bit values for `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`.
4. Wait for the first deploy to become live. Note the service URL, expected to be `https://cloudpulse-api.onrender.com`. If Render assigned a different hostname (name collision or suffix), update the destination in `client/vercel.json` before deploying the frontend (Step 3).
5. Verify: `curl -sS https://cloudpulse-api.onrender.com/api/health` should return `{"status":"ok","service":"cloudpulse-api",...,"database":"connected",...}`.

> **Free plan caveat (important for a monitoring product):** Render free web services spin down after inactivity. The scheduler lives in the API process, so **monitoring pauses while the instance sleeps** and no checks run until the next request wakes it. For real monitoring change `plan` from `free` to `0.5c-512mb` (always-on paid instance) in `render.yaml` or the Render Dashboard. Run a **single instance**: the scheduler's atomic claim prevents duplicate checks, but in-flight dedupe is in-process and the rate-limit store is in memory.

### Option B — Manual web service

If you prefer not to use the Blueprint, create **New → Web Service** with:

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Branch | `main` |
| Build command | `npm ci --include=dev && npm run build -w server` |
| Start command | `npm run start -w server` |
| Health check path | `/api/health` |
| Instance count | `1` |

`NODE_ENV=production` makes npm omit devDependencies, but the build needs TypeScript from devDependencies — that is why the build command passes `--include=dev`. `PORT` is injected by Render and read by the app; never hard-code it.

### Environment variables (from `render.yaml`)

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_VERSION` | `22.14.0` | Node ≥ 22 is required by `engines` |
| `NODE_ENV` | `production` | Forces `COOKIE_SECURE=true`, hides stack traces, enables `trust proxy` |
| `MONGODB_URI` | *(secret prompt)* | Atlas URI from Step 1 |
| `JWT_ACCESS_SECRET` | *(generated)* | Base64 256-bit value; must differ from the refresh secret |
| `JWT_REFRESH_SECRET` | *(generated)* | Rotating it invalidates all refresh tokens |
| `ACCESS_TOKEN_TTL_SECONDS` | `900` | 15-minute access tokens |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | 7-day refresh tokens |
| `COOKIE_SECURE` | `true` | Also forced in production |
| `CLIENT_ORIGIN` | *(secret prompt)* | Exact Vercel production origin, e.g. `https://cloudpulse.vercel.app` (comma-separated list for multiple exact origins) |
| `TRUST_PROXY_HOPS` | `2` | Browser → Vercel rewrite → Render proxy; see below |
| `RATE_LIMIT_ENABLED` | `true` | Keep enabled in production |
| `AUTH_RATE_LIMIT_MAX` | `30` | Per 15 min on `/auth/register` and `/auth/login` |
| `API_RATE_LIMIT_MAX` | `600` | Per 15 min on `/api/v1` |
| `MONITOR_ENABLED` | `true` | Background scheduler |
| `MONITOR_TICK_MS` | `5000` | Scheduler scan interval |
| `MONITOR_CONCURRENCY` | `5` | Max concurrent outbound probes per instance |
| `MONITOR_ALLOWED_INTERVALS` | `30,60,300,900,1800,3600` | Intervals offered by the UI |
| `CHECK_RETENTION_DAYS` | `30` | TTL index on raw check results |
| `MONITOR_ALLOW_PRIVATE_TARGETS` | `false` | **Never set `true` in production** — it disables the SSRF private-IP policy |
| `ALERT_EMAIL_ENABLED` | `true` | Master kill switch; delivery still requires `SMTP_HOST` + `SMTP_FROM` |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | *(secret prompts, optional)* | Leave empty to keep alerts honestly `skipped` |
| `SMTP_PORT` / `SMTP_SECURE` | `587` / `false` | Use `465` / `true` for implicit-TLS SMTP |
| `LOG_LEVEL` | `info` | Pino JSON logs; secrets, cookies and tokens are redacted |

`COOKIE_DOMAIN` is intentionally **not** set. Because the SPA and API share the Vercel origin through the rewrite, cookies must stay host-only on that origin. Setting a domain such as `.onrender.com` would break cookie storage.

## Step 3 — Frontend on Vercel

1. Before importing, check the rewrite destination in `client/vercel.json`:
   ```json
   { "source": "/api/:path*", "destination": "https://cloudpulse-api.onrender.com/api/:path*" }
   ```
   Replace the hostname if your Render service URL differs (Step 2A.4), then commit and push.
2. Vercel Dashboard → **Add New → Project** → import `ToTheBlankWorld/CloudPulse`.
3. Configure the project:
   - **Root Directory:** edit and select `client` (this is a monorepo; Vercel uses the root `package-lock.json` through `installCommand: "cd .. && npm ci"` in `client/vercel.json`).
   - **Framework Preset:** Vite (also declared in `client/vercel.json`).
   - **Install Command / Build Command / Output Directory:** leave the dashboard defaults so `client/vercel.json` wins (`cd .. && npm ci`, `npm run build`, `dist`).
   - **Environment Variables:** none required. Do **not** set `VITE_API_BASE_URL` to the Render URL: the client defaults to the relative `/api/v1` and reaches the API through the rewrite. A direct cross-site API URL would break cookie auth (`SameSite=Lax`/`Strict` cookies are not sent cross-site).
4. Deploy. Note the production URL (`https://<project>.vercel.app`).
5. Return to Render and set `CLIENT_ORIGIN` to that exact URL (no trailing slash), then trigger a redeploy so CORS and the CSRF Origin check accept the SPA.
6. Verify through the rewrite: `curl -sS https://<project>.vercel.app/api/health` returns the same `{"status":"ok",...}` payload, and a deep link such as `https://<project>.vercel.app/incidents` serves the SPA (no Vercel 404).

Notes:

- **Preview deployments** use different `*.vercel.app` origins. `CLIENT_ORIGIN` is an exact-match allowlist, so previews calling the production API are rejected with `403 ORIGIN_NOT_ALLOWED` unless their exact origin is added. Either add specific preview origins to the comma-separated list, or use a separate staging Render service for previews.
- **SPA routing:** the second rewrite sends every non-`/api` path to `/index.html`; the in-app router handles authenticated deep links, the 404 view and error boundary.
- **Headers:** `client/vercel.json` adds `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options` for non-API responses; the API sets its own via Helmet.

## Proxy hops and `trust proxy`

Express uses `trust proxy` to decide which `X-Forwarded-For` entry is the client IP. That IP keys rate limiting and is what `req.ip` reports.

- `TRUST_PROXY_HOPS=1` (default when `NODE_ENV=production` and the variable is unset): the API is reached through a single proxy (Render's edge). Correct for direct API access.
- `TRUST_PROXY_HOPS=2` (set in `render.yaml`): the request path is Browser → Vercel rewrite proxy → Render proxy → Express. This tells Express to skip both proxy addresses and read the browser IP.
- If you change the topology (custom domain direct to Render, or no Vercel rewrite), set the hop count to the actual number of proxies in front of Express. Setting it **higher** than the real hop count is unsafe: clients can then spoof `X-Forwarded-For` entries and evade IP-based rate limits.
- To verify after deploying: watch the Render logs while opening the app (`req.ip`/rate-limit keys appear in the 429 responses' behaviour) or temporarily lower `API_RATE_LIMIT_MAX` for a test: if one browser hitting the limit does not lock out other clients, the client IP is being resolved correctly. If all users share one bucket, the hop count is one too low.

## Step 4 — Optional SMTP for alert emails

1. In Render, set `SMTP_HOST`, `SMTP_PORT` (`587` with `SMTP_SECURE=false` or `465` with `SMTP_SECURE=true`), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (a sender address the provider verifies) and keep `ALERT_EMAIL_ENABLED=true`. Redeploy.
2. Sign in to the deployed app → **Alert settings**. The **Email delivery** card should now show **SMTP ready** (`Provider: smtp`).
3. Click **Send test email** and confirm:
   - the delivery log gains a `Test` row with `Sent`;
   - the email arrives at the account address (or the custom alert address saved in preferences).
4. Trigger a real down/recovery by pausing or pointing a service at an unreachable URL to confirm the `Down` and `Recovery` emails and their dedupe (one down + one recovery per incident; manual resolution sends no recovery email).
5. Without SMTP values the same button still works honestly: the row is recorded as `Skipped` with the server's reason (`SMTP is not configured`), and the status card shows **Not configured** / `Provider: none`.

## Step 5 — Post-deploy verification checklist

Run these against your real URLs (replace the hostnames):

```bash
# 1. API health directly (Render)
curl -sS https://cloudpulse-api.onrender.com/api/health

# 2. Same health endpoint through the Vercel rewrite
curl -sS https://<project>.vercel.app/api/health

# 3. CSRF is enforced through the proxy (expect 403 CSRF_INVALID)
curl -sS -X POST https://<project>.vercel.app/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"nobody@example.com","password":"wrong-password-1"}'

# 4. Protected route without a session (expect 401 UNAUTHENTICATED)
curl -sS https://<project>.vercel.app/api/v1/services

# 5. Deep link serves the SPA (expect HTTP 200 and HTML)
curl -sSI https://<project>.vercel.app/incidents

# 6. Cookies are HttpOnly + Secure + SameSite through the proxy
curl -sS -D - -o /dev/null https://<project>.vercel.app/api/v1/auth/csrf | grep -i set-cookie
#    expect: cp_csrf=...; Path=/; Secure; SameSite=Lax
```

Manual browser pass:

- [ ] Register a new account on the Vercel URL; land on the empty Overview.
- [ ] Add a service (for example `https://example.com`); wait for the scheduler (or press **Check now**); status becomes **Operational** and History shows a check row.
- [ ] Pause / resume, edit and delete a service; delete removes its checks, incidents and alert records.
- [ ] Add a service pointing at an unreachable public host (for example `https://nonexistent.invalid`); a `Down` check opens an incident; Incidents → Acknowledge → Resolve works; recovery auto-resolves.
- [ ] Analytics shows real numbers for the 24h / 7d / 30d ranges (not placeholders).
- [ ] Reload the page: the session persists (cookie refresh). Sign out: redirected to `/login`; visiting `/services` redirects to `/login`; signing in returns to `/services`.
- [ ] Alert settings shows the real SMTP status; **Send test email** records the real outcome.
- [ ] DevTools → Application → Cookies: `cp_access` (HttpOnly, Lax, 15 min), `cp_refresh` (HttpOnly, Strict, `/api/v1/auth`, 7 days), `cp_csrf` (readable, Lax). No tokens are present in `localStorage`/`sessionStorage`.
- [ ] Request a private target (e.g. `http://169.254.169.254/latest/meta-data/`) as a service URL: rejected by the URL policy; a public host that redirects to a private address is blocked at check time (check error type `blocked`, message `Redirect target is not allowed`).
- [ ] Render logs contain JSON lines with `[redacted]` in place of cookies, authorization headers, CSRF tokens and passwords.

## Local production-mode verification

Verified in this workspace on 2026-12-18 (no cloud credentials used):

| Check | Result |
| --- | --- |
| `npm run typecheck -w server` and `npm run build -w server` after the `TRUST_PROXY_HOPS` change | ✅ |
| Booted `server/dist/server.js` with `NODE_ENV=production`, `TRUST_PROXY_HOPS=2`, `CLIENT_ORIGIN=https://cloudpulse.vercel.app`, random 96-hex JWT secrets and an ephemeral MongoDB | ✅ API started and `GET /api/health` returned `200` with `environment: "production"`, `database: "connected"` |
| `GET /api/v1/auth/csrf` with the allowed `Origin` | `200`, `Set-Cookie: cp_csrf=…; Max-Age=604800; Path=/; Secure; SameSite=Lax`, `Access-Control-Allow-Origin: https://cloudpulse.vercel.app`, `Access-Control-Allow-Credentials: true`, `x-powered-by` absent, CSP present |
| `POST /api/v1/auth/login` with `Origin: https://evil.example` | `403 {"error":{"code":"ORIGIN_NOT_ALLOWED",...}}` |
| `POST /api/v1/auth/login` with allowed origin but no CSRF token | `403 {"error":{"code":"CSRF_INVALID",...}}` |
| Malformed JSON body in production | `400 {"error":{"code":"MALFORMED_JSON","message":"Request body contains invalid JSON"}}` — no stack trace |
| Protected route without a session | `401 {"error":{"code":"UNAUTHENTICATED",...}}` |
| Unknown route | `404 {"error":{"code":"NOT_FOUND",...}}` |
| `render.yaml` parsed with PyYAML (`web`, `node`, `cloudpulse-api`, 27 env vars) and `client/vercel.json` parsed as JSON (2 rewrites, 1 header rule) | ✅ |

Not verified because credentials/accounts are unavailable: an actual Render Blueprint apply, an actual Vercel deploy, the Vercel rewrite proxy in front of Render (including the real `X-Forwarded-For` chain for `TRUST_PROXY_HOPS`), Atlas access from Render, and outbound SMTP delivery.

## Rollback and operations

- **Code rollback:** revert the offending commit on `main` and push; Render and Vercel redeploy the previous commit automatically. Vercel also supports instant rollback to a previous deployment in the dashboard.
- **Env change rollback:** update the variable in Render and redeploy (env changes need a restart). Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` immediately invalidates all existing sessions.
- **Database:** Atlas indexes (including the unique partial indexes for active incidents and alert dedupe keys, and the TTL index on check results) are created by Mongoose on startup. Enable Atlas backups or take a manual snapshot before schema-changing releases.
- **Logs:** Render captures stdout/stderr Pino JSON; `LOG_LEVEL=info` is a sensible default. Never lower the Pino redaction list.
- **Costs / limits:** Render free instances sleep (see Step 2A); Vercel Hobby has bandwidth/function limits and is intended for non-commercial use — check current plan terms before a real launch.

## Known limitations at go-live

| Limitation | Impact / mitigation |
| --- | --- |
| Single API instance, in-process scheduler | Monitoring stops if the instance is stopped or sleeps; run one always-on instance. Multi-instance scaling would need an external lease/queue. |
| In-memory rate-limit store | Limits reset on deploy/restart and are per instance; acceptable for a single instance, use a shared store for scale. |
| No re-authentication for email change | A stolen session can change the account email; see `docs/security/security-review.md` residual risks. |
| `0.0.0.0/0` on the development Atlas cluster | Restrict network access to the Render egress IPs or PrivateLink for production. |
| No per-account login lockout / CAPTCHA | IP rate limits bound abuse; add account lockout or a CAPTCHA if exposed at scale. |
| DNS-rebinding edge in SSRF checking | Every DNS answer is validated in the custom `lookup` and redirects are re-validated; a residual TOCTOU window on some platforms is documented. Probes never read response bodies and have hard timeouts. |
| Email deliverability | Depends on the SMTP provider's domain verification (SPF/DKIM); failures are recorded honestly as `failed` with a safe detail. |

## Security go-live checklist

- [ ] `NODE_ENV=production` (stack traces hidden, secure cookies forced).
- [ ] `MONITOR_ALLOW_PRIVATE_TARGETS=false`.
- [ ] `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are distinct, random, ≥ 32 chars (Render generates them).
- [ ] `CLIENT_ORIGIN` lists only real frontend origins (no `*`, no `http://localhost` in production).
- [ ] `COOKIE_DOMAIN` unset; `COOKIE_SECURE=true`.
- [ ] Atlas user is least-privilege and network access is restricted where possible.
- [ ] SMTP password is an app-specific credential stored only in Render env vars.
- [ ] `TRUST_PROXY_HOPS` matches the real proxy chain (2 for Vercel → Render).
- [ ] No `.env`, `atlas-credentials.env`, tokens or credentials are tracked in Git (`git ls-files | grep -i env` shows only `.env.example`).
