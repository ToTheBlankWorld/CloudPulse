# CloudPulse — Security Review

> Last updated: 2026-12-18 (AgentMail production email integration; previously reviewed Stage 08). This review describes controls that exist in the code in this repository, maps them to tests that exercise them, and states residual risks honestly. It is a self-review, not a third-party penetration test.

## 1. Scope and trust boundaries

```
Browser (React SPA)
   │  same-origin cookies (cp_access, cp_refresh) + readable cp_csrf
   │  X-CSRF-Token header on mutations
   ▼
Express API (Node) ──► MongoDB (Atlas in use, in-memory in tests)
   │
   ├──► arbitrary user-submitted URLs (monitoring probes)   ← untrusted network input
   └──► AgentMail HTTPS API (alert delivery, optional key)
```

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
| Credential enumeration | Login returns the same `INVALID_CREDENTIALS` message and status for unknown email and wrong password, and runs bcrypt against a cost-matched dummy hash for unknown accounts to reduce timing differences. Registration does return `EMAIL_IN_USE` (409), which is a deliberate UX trade-off. |
| Access token | JWT HS256 (`iss=cloudpulse-api`, `aud=cloudpulse-web`, `type=access`), 15 min default (`ACCESS_TOKEN_TTL_SECONDS` 60–86400), `cp_access` cookie: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production |
| Refresh token | JWT HS256 with `jti`, 7 days default (`REFRESH_TOKEN_TTL_DAYS` 1–90), `cp_refresh` cookie: `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth` |
| Refresh rotation | Each refresh replaces the stored session `jti`; replaying a consumed refresh token fails with `401 REFRESH_INVALID` |
| Session cap | At most 10 active refresh sessions per user (oldest pruned on login), expired sessions pruned on login/refresh |
| Revocation | `requireAuth` checks the token `tv` claim against the user's current `tokenVersion` and loads the user on every request; logout and password change bump `tokenVersion` (signs out all devices). Password change requires the current password and keeps only the new session. |
| Cookies in production | `env.cookieSecure = raw.COOKIE_SECURE \|\| isProduction`, so production always sets `Secure` even if misconfigured |
| Password change | Verifies current password, re-hashes, bumps `tokenVersion`, clears all sessions, issues a fresh pair |
| Profile email change | Allowed on `PATCH /api/v1/users/me` with uniqueness check. **No re-authentication or email verification is required** (documented as a residual limitation). |

Tests: `server/tests/integration/auth.test.ts` (11), `users.test.ts` (5).

## 3. CSRF, CORS, and browser hardening

- **CSRF (double-submit + Origin check):** `/api/v1` runs `ensureCsrfCookie` → rate limit → `csrfProtection`. For `POST/PUT/PATCH/DELETE`, if an `Origin` header is present it must be in `CLIENT_ORIGIN`; the `cp_csrf` cookie (≥32 chars, 256-bit random token generated with `crypto.randomBytes(32)`) must timing-safe equal the `x-csrf-token` header. Missing/short/mismatched tokens return `403 CSRF_INVALID`. Safe methods (`GET/HEAD/OPTIONS`) pass through. Refresh and logout are also CSRF-protected.
- **Cookie scope:** access and refresh cookies are `HttpOnly`; only `cp_csrf` is readable by the SPA, which echoes it in `X-CSRF-Token`. The SPA never stores tokens in `localStorage`/`sessionStorage` (only the theme preference is stored there).
- **CORS:** explicit allowlist from `CLIENT_ORIGIN` with `credentials: true`; any other browser `Origin` is rejected with `403 ORIGIN_NOT_ALLOWED` by both the CORS middleware and the CSRF origin check. Requests without an `Origin` header (curl, health probes) pass CORS but still need auth/CSRF.
- **Headers (Helmet):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-site`, a default-src 'self' CSP, HSTS, and `x-powered-by` disabled.
- **Reverse proxy:** `trust proxy` is set to `1` only in production so secure cookies and rate-limit keys use the real client IP behind a single proxy hop.

Tests: `server/tests/integration/security.test.ts` (headers, CORS allow/deny/preflight, CSRF block/allow), `auth.test.ts` (CSRF bootstrap, origin rejection).

## 4. Rate limiting and abuse resistance

| Scope | Window | Default limit | Notes |
| --- | --- | --- | --- |
| `/api/v1` (all) | 15 min | 600 per IP (`API_RATE_LIMIT_MAX`) | Standard draft-8 headers, JSON `429 RATE_LIMITED` |
| `/auth/login`, `/auth/register` | 15 min | 30 per IP (`AUTH_RATE_LIMIT_MAX`) | Stricter limiter layered on top of the API limiter |
| `POST /services/:id/check` | 1 min | 20 per IP | Manual probes hit third-party targets |
| `POST /alerts/test` | 15 min | 5 per IP | Test emails leave through AgentMail |
| `GET /api/health` | none | public, minimal payload | Used by deploy health checks |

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
- Alerts are persisted in a MongoDB outbox with atomic 60 s leases, startup resume and a 30 s sweep; incident delivery runs in the background and never blocks checks. A unique partial index on `dedupeKey` (`<incidentId>:<type>`) plus the deterministic idempotency key prevent duplicate email storms.
- `accepted` records provider acceptance only (`message_id`, `acceptedAt`); `delivered` is reserved for future webhook delivery evidence and is never inferred from the send response.
- Alert failure never breaks checks or incident recording (wrapped, logged, swallowed).

Tests: `unit/emailSender.test.ts`, `integration/alerts.test.ts`, `AlertSettingsPage.test.tsx`, E2E unconfigured `skipped` path (all mocked or unconfigured; no real key).

## 9. Secrets, configuration, and logging

- `.env` and `atlas-credentials.env` are git-ignored and never staged; `.env.example` contains placeholders only.
- Outside tests, `env.ts` refuses to boot without explicit `MONGODB_URI`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET`, requires distinct 32+ char JWT secrets, and forces `COOKIE_SECURE=true` in production. Tests never load `.env` files.
- The E2E stack generates random JWT secrets in memory per run and never prints or persists them.
- Pino redacts `authorization`, `cookie`, `x-csrf-token`, `set-cookie`, `password`, `newPassword`, `currentPassword`, `passwordHash`, `accessToken`, `refreshToken`, API keys/`AGENTMAIL_API_KEY` and their one-level nested forms (`LOG_REDACT_PATHS`). Verified against a real Pino instance in `tests/unit/logger.test.ts`.
- Health responses expose only `{ status, service, database }` — no connection strings or env values (asserted in `security.test.ts`).
- No secrets are printed by setup scripts or logs; the error handler logs error details server-side only.

## 10. Supply chain

- `npm audit` (full and `--omit=dev`) reports **0 vulnerabilities** at Stage 08.
- npm `allowScripts` is limited to `esbuild` and `mongodb-memory-server` (needed for install/test binaries); other dependency install scripts are blocked by default.
- Dependencies are pinned via the root lockfile.

## 11. Fixes made during Stage 08

| Finding | Fix | Test |
| --- | --- | --- |
| Oversized request bodies and unsupported encodings fell through to a generic `500` | `errorHandler` now maps body-parser `entity.too.large` / 413 → `413 PAYLOAD_TOO_LARGE` and charset/encoding errors → `415 UNSUPPORTED_MEDIA_TYPE` | `security.test.ts` |
| Sensitive request headers and credential fields were not explicitly redacted from logs | Added `LOG_REDACT_PATHS` / `loggerOptions` with censor `[redacted]` and a unit test against a real Pino instance | `unit/logger.test.ts` |
| After sign-out the SPA could keep rendering stale cached data because `queryClient.clear()` detached the live auth observer | `AuthProvider` now prunes non-auth queries and updates the mounted `['auth','me']` query (`applySession`); also clears local session when the logout request fails | `auth-context.test.tsx`, E2E |
| Post-login redirect could bounce to `/` instead of the originally requested protected route | `GuestOnly` and `LoginPage` share `resolvePostAuthPath`, accepting only safe in-app paths | `route-guards.test.tsx`, E2E |
| Services table had no link to service detail | Service name links to `/services/:id` | E2E |

## 12. Residual risks and accepted limitations

- **No email verification or password reset flow:** an attacker who controls a session could change the account email without re-entering the password. Out of scope for this assessment; recommended next step is step-up auth (or verification email) for email changes.
- **Rate limit store is in-memory:** limits are per API process and reset on restart. A multi-instance deployment should use a shared store (e.g. Redis) or an edge/WAF limiter.
- **Public registration + `EMAIL_IN_USE`:** registration reveals whether an email exists. Accepted for assessment usability.
- **Double-submit CSRF** relies on `SameSite` cookies plus Origin validation; it does not use a server-side synchronizer token. Adequate for this cookie model; a same-site subdomain XSS would defeat it.
- **In-process scheduler:** single instance only; multi-instance requires a lease (noted in Stage 04).
- **No real AgentMail delivery was verified** in this environment (`AGENTMAIL_API_KEY` absent); the unconfigured `skipped` path is exercised end-to-end and accepted/failed/retry/outbox paths are verified with mocked `fetch`/injected sender. `delivered` is reserved for future webhook evidence and is currently never set.
- **CSP applies to API JSON responses via Helmet defaults**; the SPA's own headers depend on the static host (see Stage 10 deployment configuration and `docs/deployment/`).
- **Browsers other than Chromium** were not exercised in E2E; no CSP nonce/tightening has been verified in a real production host yet.

## 13. Production readiness checklist (for Stage 10)

- [ ] Set `NODE_ENV=production`, strong unique `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`, `MONGODB_URI`, `CLIENT_ORIGIN=https://<vercel-domain>` in the host's secret manager.
- [ ] Keep `COOKIE_SECURE=true` (enforced in production) and serve only over HTTPS; leave `COOKIE_DOMAIN` empty unless using a parent domain.
- [ ] Keep `MONITOR_ALLOW_PRIVATE_TARGETS=false`; set `RATE_LIMIT_ENABLED=true`.
- [ ] Configure `AGENTMAIL_API_KEY` only in the server host's secret manager, keep `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` and `ALERT_EMAIL_ENABLED=true`, then run a test alert, confirm the log is `accepted` (not assumed delivered), and verify actual inbox receipt via the mailbox/AgentMail official API.
- [ ] Confirm `trust proxy` matches the platform's single proxy hop so rate-limit keys use the real client IP.
- [ ] Keep `.env` out of version control and rotate secrets after any exposure.
