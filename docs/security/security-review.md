# CloudPulse — Security Review

> Last updated: 2026-12-19 (email-OTP account registration; earlier updates: Stage 14B serverless preparation, AgentMail integration, Stage 08). This review describes controls that exist in the code in this repository, maps them to tests that exercise them, and states residual risks honestly. It is a self-review, not a third-party penetration test.

## 1. Scope and trust boundaries

```
Browser (React SPA, same-origin https://<project>.vercel.app)
   │  same-origin cookies (cp_access, cp_refresh) + readable cp_csrf
   │  X-CSRF-Token header on mutations; /api/* rewritten to /api/index?__path=…
   ▼
Vercel Function api/index.mjs ──► Express API (Node, no in-process timers)
   │                                  │
   │                                  └──► MongoDB (Atlas in use, in-memory in tests)
   │
   └── Vercel Schedules (private schedule/v1beta functions, CloudEvent validated):
         api/monitor.mjs ──► bounded leased monitoring tick ──► arbitrary user URLs ← untrusted input
         api/alert-outbox.mjs ──► leased outbox drain ──► AgentMail HTTPS API (optional key)
```

Private scheduled functions have no public URL and need no `CRON_SECRET`; a non-CloudEvent dispatch is rejected with `400` by `@vercel/schedules`.

| Asset | Sensitivity | Primary controls |
| --- | --- | --- |
| User accounts and password hashes | High | bcrypt cost 10, `passwordHash` has `select: false`, never serialized |
| Session cookies and JWT secrets | High | HttpOnly cookies, short access TTL, refresh rotation, env-only secrets |
| Monitored services, checks, incidents, alerts | Medium | Every query scoped by `owner`; foreign ids return 404 |
| Outbound monitoring requests | High (SSRF) | URL policy + connect-time DNS validation + redirect re-validation + timeout |
| Alert recipients and delivery log | Medium | Owner-scoped, custom address validated as email, AgentMail errors summarised safely, no raw provider bodies |
| Application logs | Medium | Pino redaction paths for cookies, auth headers, passwords and tokens |

Attacker models considered: unauthenticated internet user, authenticated user probing another user's ids, malicious monitored URL (SSRF / redirect pivot), cross-site request forgery from a hostile page, credential stuffing / brute force, malformed or adversarial JSON payloads, log/error-message leakage.

## 2. Authentication and sessions

| Control | Implementation |
| --- | --- |
| Password storage | bcrypt (`PASSWORD_SALT_ROUNDS = 10`); password length 8–72 (bcrypt input limit) with letter + number requirements; zod strips unknown fields |
| Signup email verification | `POST /auth/register` creates only a TTL-indexed pending challenge with a bcrypt password hash and an HMAC-SHA256 OTP hash (keyed with the server secret, bound to the normalized email); a 6-digit `crypto.randomInt` code is sent through AgentMail. The code expires after 10 minutes, allows 5 wrong guesses, is timing-safe compared, and is consumed atomically. A `User` document and session cookies are created only by `POST /auth/register/verify`. Resends are rate-limited to one per 60 seconds per address. |
| Credential enumeration | Login returns the same `INVALID_CREDENTIALS` message and status for unknown email and wrong password, and runs bcrypt against a cost-matched dummy hash for unknown accounts to reduce timing differences. Registration does return `EMAIL_IN_USE` (409), which is a deliberate UX trade-off. |
| Access token | JWT HS256 (`iss=cloudpulse-api`, `aud=cloudpulse-web`, `type=access`), 15 min default (`ACCESS_TOKEN_TTL_SECONDS` 60–86400), `cp_access` cookie: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production |
| Refresh token | JWT HS256 with `jti`, 7 days default (`REFRESH_TOKEN_TTL_DAYS` 1–90), `cp_refresh` cookie: `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth` |
| Refresh rotation | Each refresh replaces the stored session `jti`; replaying a consumed refresh token fails with `401 REFRESH_INVALID` |
| Session cap | At most 10 active refresh sessions per user (oldest pruned on login), expired sessions pruned on login/refresh |
| Revocation | `requireAuth` checks the token `tv` claim against the user's current `tokenVersion` and loads the user on every request; logout and password change bump `tokenVersion` (signs out all devices). Password change requires the current password and keeps only the new session. |
| Cookies in production | `env.cookieSecure = raw.COOKIE_SECURE \|\| isProduction`, so production always sets `Secure` even if misconfigured |
| Password change | Verifies current password, re-hashes, bumps `tokenVersion`, clears all sessions, issues a fresh pair |
| Profile email change | Allowed on `PATCH /api/v1/users/me` with uniqueness check. **No re-authentication or email verification is required** (documented as a residual limitation). |

Tests: `server/tests/integration/auth.test.ts` (20 — includes signup OTP start/verify, expiry, cooldown, attempt cap, single-use/concurrent consumption and strict validation), `users.test.ts` (5).

## 3. CSRF, CORS, and browser hardening

- **CSRF (double-submit + Origin check):** `/api/v1` runs `ensureCsrfCookie` → rate limit → `csrfProtection`. For `POST/PUT/PATCH/DELETE`, if an `Origin` header is present it must be in `CLIENT_ORIGIN`; the `cp_csrf` cookie (≥32 chars, 256-bit random token generated with `crypto.randomBytes(32)`) must timing-safe equal the `x-csrf-token` header. Missing/short/mismatched tokens return `403 CSRF_INVALID`. Safe methods (`GET/HEAD/OPTIONS`) pass through. Refresh and logout are also CSRF-protected.
- **Cookie scope:** access and refresh cookies are `HttpOnly`; only `cp_csrf` is readable by the SPA, which echoes it in `X-CSRF-Token`. The SPA never stores tokens in `localStorage`/`sessionStorage` (only the theme preference is stored there).
- **CORS:** explicit allowlist from `CLIENT_ORIGIN` with `credentials: true`; any other browser `Origin` is rejected with `403 ORIGIN_NOT_ALLOWED` by both the CORS middleware and the CSRF origin check. Requests without an `Origin` header (curl, health probes) pass CORS but still need auth/CSRF.
- **Headers (Helmet):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-site`, a default-src 'self' CSP, HSTS, and `x-powered-by` disabled.
- **Reverse proxy:** `trust proxy` is configurable via `TRUST_PROXY_HOPS` (0–10; defaults to `1` in production, `0` otherwise). For Vercel the request path is Browser → Vercel edge/function proxy → Express, so one hop is correct; only raise it if knowingly adding another proxy, as over-setting lets clients spoof `X-Forwarded-For` and evade IP limits.

Tests: `server/tests/integration/security.test.ts` (headers, CORS allow/deny/preflight, CSRF block/allow), `auth.test.ts` (CSRF bootstrap, origin rejection).

## 4. Rate limiting and abuse resistance

| Scope | Window | Default limit | Notes |
| --- | --- | --- | --- |
| `/api/v1` (all) | 15 min | 600 per IP (`API_RATE_LIMIT_MAX`) | Standard draft-8 headers, JSON `429 RATE_LIMITED` |
| `/auth/login`, `/auth/register`, `/auth/register/verify` | 15 min | 30 per IP (`AUTH_RATE_LIMIT_MAX`) | Stricter limiter layered on top of the API limiter; registration also enforces a per-email 60 s resend cooldown and 5-attempt OTP cap |
| `POST /services/:id/check` | 1 min | 20 per IP | Manual probes hit third-party targets |
| `POST /alerts/test` | 15 min | 5 per IP | Test emails leave through AgentMail |
| `GET /api/health` | none | public, minimal payload (service/database state + schedule metadata only) | Used by deploy health checks |

Limits are configurable via env; `RATE_LIMIT_ENABLED=false` exists for isolated tests and the limiter is unit tested directly. No CAPTCHA or per-account lockout exists; the public rate limiters and the strong password policy are the brute-force controls.

## 5. Input validation, injection, and error handling

- **Zod validation everywhere:** controllers parse `req.body` / `req.query` with Zod. Body schemas use `.strict()`, so unknown keys (including `__proto__`, `constructor`, `role`, `owner`, `tokenVersion`, ids) are rejected with `422 VALIDATION_ERROR` rather than mass-assigned; `security.test.ts` asserts a prototype-pollution payload does not mutate `Object.prototype`.
- **NoSQL injection:** query filters are built from typed fields (`req.user.id`, validated enums, parsed numbers) and never spread raw user objects into Mongoose filters. Operator payloads such as `{ "$ne": null }` fail validation. User search input is regex-escaped before building the Mongo `$regex` (no ReDoS / wildcard leaks), verified in `services.test.ts` and `security.test.ts`.
- **Identifiers:** invalid ObjectIds map to `400 INVALID_IDENTIFIER`; no CastError stack traces.
- **Body limits:** `express.json({ limit: '100kb' })`; oversized bodies map to `413 PAYLOAD_TOO_LARGE`, unsupported encodings to `415 UNSUPPORTED_MEDIA_TYPE`, malformed JSON to `400 MALFORMED_JSON` — all in the standard `{ error: { code, message, details? } }` envelope.
- **Safe errors:** unexpected errors return `500 INTERNAL_ERROR` with a generic message; stack traces/hints are only attached when `NODE_ENV !== 'production'`. Unique-key races map to `409 CONFLICT`. Mongoose validation maps to `422`.
- **XSS surface:** React escapes all rendered values; the codebase has no `dangerouslySetInnerHTML`, `innerHTML`, or `eval`. The only external link (`ServiceDetailPage` endpoint link) uses `target="_blank"` with `rel="noopener noreferrer"`. URLs are validated to `http`/`https` only, so `javascript:` URLs cannot be stored or rendered as links.

Tests: `security.test.ts` (malformed JSON, 413, NoSQL payloads, unexpected/prototype-pollution fields, regex escaping, safe error envelopes, invalid ids, unknown routes), `services.test.ts`, `users.test.ts`, `auth.test.ts`.

## 6. Authorization and tenant isolation

- Authentication is applied per feature router via `requireAuth`; there is no unauthenticated access to services, checks, incidents, analytics, alerts, or user settings except `GET /api/v1/health`.
- Every query filters by `owner: req.user.id` (or resolves the owned service first). Cross-user and non-existent ids return the same `404` envelope (`SERVICE_NOT_FOUND`, `INCIDENT_NOT_FOUND`) so ids cannot be enumerated or confirmed across accounts. Alerts, checks, incidents, and analytics all follow the same rule.
- Cascades: deleting a service removes its checks, incidents, and alerts so orphaned data cannot be reached later.
- Frontend guards (`RequireAuth`, `GuestOnly`) are UX only; the API enforces authorization independently. Post-login redirects only accept in-app paths (`resolvePostAuthPath` rejects `//host`, `/login`, `/register`), preventing open redirects.

Tests: ownership/isolation assertions across `services`, `monitoring`, `incidents`, `analytics`, `alerts`, and `security.test.ts` ("does not reveal whether another user owns a resource").

## 7. SSRF protection in the monitoring engine

Monitoring is the main "server fetches attacker-influenced URL" surface. `server/src/modules/monitoring/ssrf.ts` and `checker.ts` implement defence in depth:

1. **URL policy at write time and probe time:** only `http:`/`https:`; embedded credentials rejected; `localhost`, `*.local`, `*.internal` and cloud metadata hostnames blocked; literal and obfuscated IPv4 (decimal/octal/hex/short forms) and IPv6 (loopback, private, link-local, unique-local, unspecified, mapped, multicast, documentation/reserved ranges) blocked. URLs are normalised and fragments stripped before storage.
2. **Connect-time DNS validation:** each probe uses a fresh non-pooled connection whose custom `lookup` validates **every** resolved address against the IP policy before connecting, so DNS names resolving to private space are blocked (including mixed public/private answer sets).
3. **Redirects:** handled manually (max 3 hops); every redirect target is re-validated with the same URL + DNS policy before following, blocking redirect pivots to metadata/loopback.
4. **Bounded probe:** hard wall-clock timeout covering DNS, connect, headers and redirects; sockets destroyed on timeout; response bodies are never downloaded; no response headers are returned to users beyond status code and timing.
5. **Test-only escape hatch:** `MONITOR_ALLOW_PRIVATE_TARGETS=true` (default `false`) allows loopback targets for the test suite and E2E stack. It must never be enabled in production (`docs`/.env.example default is `false`).

Tests: `server/tests/unit/ssrf.test.ts` (56), `checker.test.ts` (18).

## 8. Alerts and outbound email

- `POST /alerts/test` has its own rate limiter (5 / 15 min) and requires auth; it always records the real outcome.
- Delivery status is honest: when `ALERT_EMAIL_ENABLED=false`, `AGENTMAIL_API_KEY` is missing/malformed, or `AGENTMAIL_INBOX_ID` is missing, no transport request is made and the alert is recorded as `skipped` with a safe reason.
- AgentMail integration uses the fixed official base `https://api.agentmail.to/v0` (not configurable), sends the API key only in the `Authorization: Bearer` header, uses an 8 s timeout, at most 3 attempts with bounded exponential backoff, and a deterministic `Idempotency-Key` (`cloudpulse-alert-<alertId>`). Network/timeout/5xx/short-429 errors retry; auth/validation/invalid-recipient/conflict/send-limit errors do not.
- Provider responses are classified into safe error codes/details. Raw provider bodies, credentials and `Authorization` values are never persisted, returned or logged; Pino redacts `AGENTMAIL_API_KEY` and API-key/auth fields.
- Alerts are persisted in a MongoDB outbox with atomic `lockId`/`lockedUntil` leases, stale-sender fencing, startup resume and a 30 s sweep in local Node development, and a private scheduled outbox drain on Vercel (`api/alert-outbox.mjs`, every `*/30` UTC + 15 min jitter → up to ~45 min delay on Hobby). Incident delivery runs in the background and never blocks checks. A unique partial index on `dedupeKey` (`<incidentId>:<type>`) plus the deterministic idempotency key prevent duplicate email storms.
- `accepted` records provider acceptance only (`message_id`, `acceptedAt`); `delivered` is reserved for future webhook delivery evidence and is never inferred from the send response.
- Alert failure never breaks checks or incident recording (wrapped, logged, swallowed).
- Genuine AgentMail sends (16 inbox messages including down/recovery/test/outbox-resume) were verified locally in Stage 14A against isolated `cloudpulse_local_test` via the official API; no production Vercel AgentMail configuration or deploy exists yet.

Tests: `unit/emailSender.test.ts`, `integration/alerts.test.ts`, `integration/serverless.test.ts` (outbox leases/idempotency/stale-sender fencing/budget deferral/failed status), `AlertSettingsPage.test.tsx`, E2E unconfigured `skipped` path.

## 8a. Serverless API and scheduled functions (Stage 14B)

- **API function (`api/index.mjs`):** reuses the same Express app and middleware chain (Helmet, CORS, JSON limit, cookies, CSRF, auth, rate limits, Zod, safe errors). No in-process timers start in the serverless API. `/api/*` rewrites are restored to the original path and query before Express; the `__path` parameter is stripped and segments are re-encoded so encoded slashes/dot-segments cannot escape `/api` (covered by `serverless.test.ts` and `verify-vercel-local`).
- **Database connection:** cached single-flight promise reused across warm invocations, reset on failure so the next invocation retries; non-health routes fail closed with `503 DATABASE_UNAVAILABLE` when MongoDB is unavailable and `/api/health` reports the real degraded state. The health payload exposes no connection strings or env values.
- **Private scheduled functions:** declared as `schedule/v1beta` targets in `vercel.json` with no public route and no shared cron secret. `@vercel/schedules` `handleSchedule` validates the CloudEvent; invalid/non-schedule requests return `400`; valid requests return `200` after the callback. Functions are not retried by Vercel for function targets; duplicate/late runs are possible.
- **Execution idempotency:** every `(schedule, executionId)` is recorded in the `schedulerun` collection via a unique index and 7-day TTL ledger (`completed`/`failed`); duplicate or concurrent duplicate dispatches return `200` without re-running work. Failed runs are recorded honestly with an error code.
- **Concurrency safety:** monitoring claims due services with atomic `checkLeaseId`/`checkLeaseUntil` leases, recovers expired leases, fences stale workers before writing results/incidents, caps per-tick services/concurrency and defers work that cannot finish within its wall-clock budget; outbox claims alerts with atomic `lockId`/`lockedUntil` leases, fences stale senders and sends the deterministic `Idempotency-Key`. All are covered by `serverless.test.ts` (21 tests) and `verify:vercel-local` (26/26).
- **Honest cadence:** Vercel Schedules Hobby limits are 15-minute minimum interval, 15-minute jitter always, 100 schedules, 5,000 runs per billing period; deployment fails unless Schedules is enabled for the team. `cloudpulse-monitor` (`*/15`, jitter 15) gives best-effort ~15–30 min monitoring and `cloudpulse-alert-outbox` (`*/30`, jitter 15) can add up to ~45 min delivery delay. Health/alert status metadata and UI notices surface this; shorter configured intervals are not honored hosted.

## 9. Secrets, configuration, and logging

- `.env` and `atlas-credentials.env` are git-ignored and never staged; `.env.example` contains placeholders only. On Vercel all secrets (`MONGODB_URI`, JWT secrets, `AGENTMAIL_API_KEY`) belong in server-side project environment variables only — never `VITE_*` variables, which are embedded in the public SPA bundle.
- Outside tests, `env.ts` refuses to boot without explicit `MONGODB_URI`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET`, requires distinct 32+ char JWT secrets, and forces `COOKIE_SECURE=true` in production. Tests never load `.env` files.
- The E2E stack and `scripts/verify-vercel-local.mjs` generate/set env explicitly in memory/temp cwd and never read `.env`; the harness prints only PASS/FAIL and a summary.
- Pino redacts `authorization`, `cookie`, `x-csrf-token`, `set-cookie`, `password`, `newPassword`, `currentPassword`, `passwordHash`, `accessToken`, `refreshToken`, API keys/`AGENTMAIL_API_KEY` and their one-level nested forms (`LOG_REDACT_PATHS`). Verified against a real Pino instance in `tests/unit/logger.test.ts`.
- Health responses expose only liveness fields (`status`, service/version/environment, `database`, `uptimeSeconds`, `timestamp`) plus `schedules` metadata — no connection strings or env values (asserted in `security.test.ts`/`serverless.test.ts`).
- No secrets are printed by setup scripts or logs; the error handler logs error details server-side only.
- Scheduled functions are private (`schedule/v1beta` triggers) and use no shared cron secret; do not add a public cron endpoint.

## 10. Supply chain

- `npm audit` reports **0 vulnerabilities** after Stage 14B (root `overrides["@vercel/oidc"]="3.5.0"` resolved the advisory introduced by `@vercel/schedules`; lockfile updated). Re-run before deployment.
- npm `allowScripts` is limited to `esbuild` and `mongodb-memory-server` (needed for install/test binaries); other dependency install scripts are blocked by default.
- Dependencies are pinned via the root lockfile; no Render package or service is used.

## 11. Fixes made during Stage 08

| Finding | Fix | Test |
| --- | --- | --- |
| Oversized request bodies and unsupported encodings fell through to a generic `500` | `errorHandler` now maps body-parser `entity.too.large` / 413 → `413 PAYLOAD_TOO_LARGE` and charset/encoding errors → `415 UNSUPPORTED_MEDIA_TYPE` | `security.test.ts` |
| Sensitive request headers and credential fields were not explicitly redacted from logs | Added `LOG_REDACT_PATHS` / `loggerOptions` with censor `[redacted]` and a unit test against a real Pino instance | `unit/logger.test.ts` |
| After sign-out the SPA could keep rendering stale cached data because `queryClient.clear()` detached the live auth observer | `AuthProvider` now prunes non-auth queries and updates the mounted `['auth','me']` query (`applySession`); also clears local session when the logout request fails | `auth-context.test.tsx`, E2E |
| Post-login redirect could bounce to `/` instead of the originally requested protected route | `GuestOnly` and `LoginPage` share `resolvePostAuthPath`, accepting only safe in-app paths | `route-guards.test.tsx`, E2E |
| Services table had no link to service detail | Service name links to `/services/:id` | E2E |

## 12. Residual risks and accepted limitations

- **Signup email verification exists; profile email changes are still unverified and there is no password reset flow:** `POST /auth/register` only starts a pending OTP challenge and the account is created only after `POST /auth/register/verify` succeeds, but an attacker who controls a session could still change the account email via `PATCH /users/me` without re-entering the password or verifying the new address. Recommended next step is step-up auth (or verification email) for email changes.
- **Rate limit store is in-memory:** limits are per API process/function instance and reset on restart or cold start; in serverless they are not shared across concurrent isolates. A production deployment with traffic beyond Hobby scale should use a shared store (e.g. Redis) or an edge/WAF limiter.
- **Public registration + `EMAIL_IN_USE`:** registration reveals whether an email exists. Accepted for assessment usability.
- **Double-submit CSRF** relies on `SameSite` cookies plus Origin validation; it does not use a server-side synchronizer token. Adequate for this cookie model; a same-site subdomain XSS would defeat it.
- **No Vercel project or deployment yet:** Stage 14B prepared and locally verified the architecture but no project was created/named/linked automatically, no production env vars are configured in Vercel, and no preview/production deployment exists. Actual Vercel rewrite proxy, Schedules dispatch, timeout behavior, Atlas connectivity from Vercel, production `X-Forwarded-For` and AgentMail sends from the deployed origin remain unverified until manual project creation and preview testing.
- **Hosted schedule cadence/limits on Vercel Hobby:** Schedules Beta requires enabling for the team; minimum interval 15 min, 15 min jitter always, 100 schedules, 5,000 runs/billing period (over-limit blocks runs until next period). Monitoring is best-effort ~15–30 min and outbox delivery can lag ~45 min; function targets are not retried and duplicate/late runs are deduped by `executionId`, leases and idempotency keys. Default schedules consume roughly 4.3–4.5k runs/30–31 days. Shorter configured service intervals are surfaced honestly as not honored hosted.
- **`vercel dev --local` limitation on this Windows host:** CLI cache symlink creation failed with `EPERM` (no `SYMBOLIC_LINK` privilege); no project was linked and `.vercel` metadata was removed. Handlers were exercised by `verify:vercel-local` and Vitest instead; real preview verification is still required.
- **AgentMail delivery evidence:** genuine sends and inbox content were verified locally in Stage 14A (isolated `cloudpulse_local_test`, official API); production Vercel AgentMail is not yet configured/deployed. `accepted` is provider acceptance only; `delivered` remains reserved for a future `message.delivered` webhook and is never inferred.
- **Atlas network exposure:** the development cluster allows `0.0.0.0/0`; Vercel Hobby has no fixed egress IPs. Restrict network access where possible (static egress/PrivateLink requires a plan/feature that provides it) and use a least-privilege DB user.
- **CSP applies to API JSON responses via Helmet defaults**; the SPA's own static headers are set in `vercel.json` (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`) — see `docs/deployment/deployment-guide.md`.
- **Browsers other than Chromium** were not exercised in E2E; no CSP nonce/tightening has been verified in a real production host yet.

## 13. Production readiness checklist (Vercel; after manual project creation)

- [ ] User manually created/named the Vercel project and explicitly confirmed linking/deployment; Schedules is enabled for the team before the first deploy with `schedule/v1beta` triggers.
- [ ] Preview deployment verified before production (health + `schedules` metadata, CSRF/CORS/cookies, SPA deep links, private scheduled function observability/ledger), with explicit user confirmation for production.
- [ ] Set server-side Vercel env vars: `NODE_ENV=production`, strong unique `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`, `MONGODB_URI`, `CLIENT_ORIGIN=https://<exact-vercel-origin>`; no secrets in `VITE_*`; `VITE_API_BASE_URL` unset/relative `/api/v1`.
- [ ] Keep `COOKIE_SECURE=true` (enforced in production) and serve only over HTTPS; leave `COOKIE_DOMAIN` unset for host-only cookies on the Vercel origin.
- [ ] Keep `MONITOR_ALLOW_PRIVATE_TARGETS=false`; set `RATE_LIMIT_ENABLED=true`; set `TRUST_PROXY_HOPS=1` (or unset in production; never 2 for Vercel-only).
- [ ] Keep schedule metadata env (`MONITOR_SCHEDULE_CRON`, `MONITOR_SCHEDULE_JITTER_MINUTES`, `ALERT_OUTBOX_SCHEDULE_CRON`, `ALERT_OUTBOX_SCHEDULE_JITTER_MINUTES`) consistent with `vercel.json`; monitor Hobby run usage against the 5,000 runs/billing period cap.
- [ ] Configure `AGENTMAIL_API_KEY` only in Vercel server-side environment variables, keep `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` and `ALERT_EMAIL_ENABLED=true`, then run a test alert, confirm the log is `accepted` (not assumed delivered), and verify actual inbox receipt via the mailbox/AgentMail official API.
- [ ] Use a least-privilege Atlas user; restrict Atlas network access where possible; never run seed scripts against production Atlas.
- [ ] Scheduled functions are private (`schedule/v1beta`, no public URL, no `CRON_SECRET`); non-CloudEvent requests return `400`; check `schedulerun` ledger and Atlas collections after scheduled runs.
- [ ] Keep `.env`, `atlas-credentials.env`, `.vercel` and secrets out of version control and rotate secrets after any exposure; only `.env.example` is tracked among env files.
