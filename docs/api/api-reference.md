# CloudPulse — API Reference

> Last verified against the source in Stage 14B (2026-12-18; includes Vercel serverless schedule metadata and `verify:vercel-local`). Every route, validator, status code and response shape below was read from `server/src` - this is a reference to what the code actually does, not an aspirational spec.

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base path | `/api/v1` for the versioned API; `/api/health` and `/api/v1/health` are the liveness probes |
| Content type | JSON request and response bodies, `Content-Type: application/json` |
| Body size limit | 100 KB (`express.json({ limit: '100kb' })`) → `413 PAYLOAD_TOO_LARGE` |
| IDs | 24-character hexadecimal MongoDB ObjectId strings. A malformed id in a path segment → `400 INVALID_IDENTIFIER` |
| Timestamps | ISO 8601 UTC strings (e.g. `2026-12-18T02:20:37.000Z`) |
| Validation | Zod strict objects on request bodies. Unrecognised keys, wrong types or out-of-range values → `422 VALIDATION_ERROR` with `details[]` (`{ path, message }`) |
| Ownership | Every document is scoped to the authenticated user. Unknown ids and other users' ids both return `404` (`SERVICE_NOT_FOUND`, `INCIDENT_NOT_FOUND`, …) so ids cannot be probed |
| Error envelope | Always `{ "error": { "code": "STABLE_CODE", "message": "Human readable", "details"?: … } }`. Stack hints are only attached to 5xx responses outside production |
| Success envelopes | Single resources are wrapped (`{ user }`, `{ service }`, `{ incident }`, `{ alert }`, `{ overview }`, …); lists are `{ items: T[], pagination: PaginationMeta }` unless noted otherwise |
| Logging | Pino JSON logs redact `cookie`, `authorization`, `x-csrf-token`, `set-cookie`, passwords, password hashes, access and refresh tokens |

### Pagination envelope

Every paginated list (`GET /services`, `GET /monitoring/checks`, `GET /services/:id/checks`, `GET /incidents`, `GET /alerts`) returns:

```json
{
  "items": [],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 0,
    "totalPages": 1,
    "hasNextPage": false,
    "hasPreviousPage": false
  }
}
```

`page` defaults to `1` (integer ≥ 1); `limit` defaults to `20` (integer 1–100). `totalPages` is at least `1` even when `total` is `0`.

### Error codes

| HTTP | `error.code` | When |
| --- | --- | --- |
| 400 | `INVALID_IDENTIFIER` | Path id is not a valid 24-hex ObjectId |
| 400 | `MALFORMED_JSON` | Request body is not valid JSON |
| 400 | `OTP_INVALID` | Signup verification code is missing, wrong or expired; wrong codes include `details.attemptsRemaining` |
| 401 | `UNAUTHENTICATED` | Missing, expired or revoked `cp_access` cookie (or `tokenVersion` mismatch) |
| 401 | `INVALID_CREDENTIALS` | Login with a wrong email or password |
| 401 | `INVALID_PASSWORD` | Password change with a wrong current password |
| 401 | `REFRESH_INVALID` | Missing, expired, rotated, unknown or revoked refresh token |
| 403 | `CSRF_INVALID` | Unsafe request without a matching `cp_csrf` cookie and `x-csrf-token` header |
| 403 | `ORIGIN_NOT_ALLOWED` | Browser `Origin` header is not in `CLIENT_ORIGIN` (CORS and CSRF checks) |
| 404 | `NOT_FOUND` | No route matched |
| 404 | `SERVICE_NOT_FOUND` | Service does not exist or is owned by another user |
| 404 | `INCIDENT_NOT_FOUND` | Incident does not exist or is owned by another user |
| 404 | `USER_NOT_FOUND` | Authenticated user row disappeared |
| 409 | `EMAIL_IN_USE` | Register or profile email update to an address already registered |
| 409 | `SERVICE_PAUSED` | Manual check requested while `monitoringEnabled` is `false` |
| 409 | `INCIDENT_RESOLVED` | Acknowledge or resolve on an already-resolved incident |
| 409 | `CONFLICT` | Generic duplicate-key fallback (e.g. a concurrent duplicate write) |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body exceeds 100 KB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Unsupported request body charset/encoding |
| 422 | `VALIDATION_ERROR` | Zod or Mongoose validation failure; `details` lists `{ path, message }` |
| 429 | `RATE_LIMITED` | Any limiter described in [§3](#3-rate-limits) was exceeded |
| 429 | `OTP_COOLDOWN` | A signup verification code was requested too soon; `details.retryAfterSeconds` says when a resend is allowed |
| 429 | `OTP_TOO_MANY_ATTEMPTS` | Too many wrong signup verification codes; request a new code after the resend cooldown |
| 500 | `INTERNAL_ERROR` | Unexpected server error; generic message only |
| 500 | `REGISTRATION_FAILED` | Pending signup could not be persisted while starting verification |
| 503 | `EMAIL_UNAVAILABLE` | Transactional AgentMail sender is not configured, so signup verification cannot start |
| 503 | `EMAIL_DELIVERY_FAILED` | AgentMail did not accept the signup verification email; the pending signup is discarded |

### Health

`GET /api/health` and `GET /api/v1/health` — public, not authenticated, excluded from request logging.

Returns `200` when MongoDB is connected, `503` otherwise:

```json
{
  "status": "ok",
  "service": "cloudpulse-api",
  "version": "1.0.0",
  "environment": "production",
  "database": "connected",
  "uptimeSeconds": 42,
  "schedules": {
    "monitoring": {
      "cron": "*/15 * * * *",
      "jitterMinutes": 15,
      "mode": "scheduled-tick",
      "summary": "Hosted Vercel Hobby schedules run at most every 15 minutes with a 15-minute jitter window: checks are best-effort about every 15–30 minutes, so shorter configured intervals are not honored in the hosted deployment."
    },
    "alertOutbox": {
      "cron": "*/30 * * * *",
      "jitterMinutes": 15,
      "mode": "scheduled-tick",
      "summary": "Queued alert emails are delivered by the private scheduled outbox function; on Vercel Hobby, schedule timing and jitter can add up to about 45 minutes of delay."
    }
  },
  "timestamp": "2026-12-18T02:20:33.000Z"
}
```

`status` is `"ok"` with `database: "connected"`, or `"degraded"` with a non-connected database state (`503`). `schedules` reflects `MONITOR_SCHEDULE_CRON` / `MONITOR_SCHEDULE_JITTER_MINUTES` / `ALERT_OUTBOX_SCHEDULE_CRON` / `ALERT_OUTBOX_SCHEDULE_JITTER_MINUTES` and must match `vercel.json` when schedules change. On the Vercel-only serverless architecture, non-health routes return `503 DATABASE_UNAVAILABLE` when the cached MongoDB connection cannot be established; `/api/health` stays reachable and honest about the failure.

## 2. Authentication, sessions and CSRF

The browser never stores tokens in JavaScript-accessible storage. Sessions are carried in `HttpOnly` cookies; the only readable cookie is the CSRF double-submit token.

| Cookie | `HttpOnly` | `SameSite` | `Path` | Lifetime | Purpose |
| --- | --- | --- | --- | --- | --- |
| `cp_access` | yes | `Lax` | `/` | `ACCESS_TOKEN_TTL_SECONDS` (default 900 s) | JWT access token (HS256, issuer `cloudpulse-api`, audience `cloudpulse-web`, payload `{ sub, tv, type: "access" }`) |
| `cp_refresh` | yes | `Strict` | `/api/v1/auth` | `REFRESH_TOKEN_TTL_DAYS` (default 7 days) | JWT refresh token (`{ sub, tv, type: "refresh", jti }`); rotated on every refresh |
| `cp_csrf` | no (readable by the SPA) | `Lax` | `/` | session cookie | 64-hex double-submit token; rotated whenever a new session is issued |

- `Secure` is set on all cookies when `NODE_ENV=production` (forced) or `COOKIE_SECURE=true`. `COOKIE_DOMAIN` is optional and empty for host-only cookies.
- **Access authentication** is **cookie-only**: `requireAuth` reads `cp_access` (there is no `Authorization: Bearer` path) and checks that the token's `tv` matches the user's current `tokenVersion`.
- **Refresh rotation:** `POST /auth/refresh` consumes the refresh token, issues a new access + refresh pair and a new CSRF token. Replaying an already-rotated refresh token returns `401 REFRESH_INVALID` and the auth cookies are cleared. Up to `10` active refresh sessions are tracked per user (older ones are dropped when the cap is exceeded).
- **Session invalidation:** logout removes the current refresh `jti`; password change increments `tokenVersion` and clears all other sessions (the current browser receives fresh cookies). Access tokens signed with an older `tv` are rejected immediately.
- **CSRF:** every unsafe method (`POST`, `PATCH`, `PUT`, `DELETE`) under `/api/v1` must send `x-csrf-token` equal (constant-time compare) to the `cp_csrf` cookie, and if an `Origin` header is present it must be in `CLIENT_ORIGIN`. Safe methods (`GET`, `HEAD`, `OPTIONS`) are exempt. A missing or too-short `cp_csrf` cookie is bootstrapped by `ensureCsrfCookie` on any `/api/v1` request; `GET /api/v1/auth/csrf` returns `{ "csrfToken": "<64-hex>" }` for clients that need to fetch it explicitly.
- **CORS:** only origins listed in `CLIENT_ORIGIN` (comma-separated exact origins) are allowed, with `credentials: true`, methods `GET, POST, PATCH, PUT, DELETE, OPTIONS` and allowed headers `Content-Type, X-CSRF-Token`. Requests with no `Origin` (curl, health probes) pass CORS. Disallowed origins get `403 ORIGIN_NOT_ALLOWED`.
- **Security headers:** Helmet defaults on every response (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, frame options, referrer policy, `Cross-Origin-Resource-Policy: same-site`); `X-Powered-By` is disabled.

### Middleware order (`server/src/app.ts`)

1. `helmet` → 2. `cors` allowlist → 3. `express.json` (100 KB) → 4. `cookieParser` → 5. `pino-http` (skipped in tests) → 6. `/api` health router → 7. `/api/v1`: `ensureCsrfCookie` → `apiRateLimiter` → `csrfProtection` → versioned routers → 8. `notFoundHandler` → 9. `errorHandler`.

`app.set('trust proxy', TRUST_PROXY_HOPS)` uses `1` in production by default and `0` elsewhere. On the Vercel-only architecture the request path is Browser → Vercel edge/function proxy → Express, so one hop is correct; only raise `TRUST_PROXY_HOPS` if another proxy is knowingly added in front (over-setting lets clients spoof `X-Forwarded-For` and evade IP-based rate limits).

## 3. Rate limits

Limits key on the client IP (respecting `trust proxy`) and return `429 { "error": { "code": "RATE_LIMITED", "message": "…" } }` with `RateLimit` / `RateLimit-Policy` draft-8 headers. `RATE_LIMIT_ENABLED=false` disables all of them (used only by automated tests).

| Limiter | Where | Window | Default limit | Env override |
| --- | --- | --- | --- | --- |
| API | All `/api/v1` routes | 15 min | 600 | `API_RATE_LIMIT_MAX` |
| Auth | `POST /auth/register`, `POST /auth/register/verify`, `POST /auth/login`, `PATCH /users/me/password` | 15 min | 30 | `AUTH_RATE_LIMIT_MAX` |
| Manual check | `POST /services/:id/check` | 1 min | 20 (fixed) | — |
| Test alert | `POST /alerts/test` | 15 min | 5 (fixed) | — |

The store is in-memory per API process; a multi-instance deployment should put a shared limiter in front.

## 4. Authentication endpoints

Base: `/api/v1/auth`. None require an existing session except `GET /me`.

### `GET /auth/csrf`

Returns the current double-submit token (and sets `cp_csrf` if it was missing).

- **200** `{ "csrfToken": "<64-hex>" }`

### `POST /auth/register`

Rate-limited by the auth limiter. **Starts** email-OTP verification: it stores a pending signup challenge and sends a 6-digit code through AgentMail to the submitted address, but does **not** create a user or session and sets no auth cookies.

Request body (strict):

| Field | Type | Rules |
| --- | --- | --- |
| `name` | string | trimmed, 2–80 characters |
| `email` | string | trimmed, lowercased, valid email, ≤ 254 characters |
| `password` | string | 8–72 characters, at least one letter and one digit |

- **202** `{ "verificationRequired": true, "email": string, "expiresAt": ISO-8601, "resendAvailableAt": ISO-8601 }`
- **409** `EMAIL_IN_USE` — email already registered
- **422** `VALIDATION_ERROR` — including unknown extra fields
- **429** `RATE_LIMITED`
- **429** `OTP_COOLDOWN` — a live pending code exists and was sent less than 60 seconds ago (`details.retryAfterSeconds`)
- **503** `EMAIL_UNAVAILABLE` — transactional AgentMail is not configured (`AGENTMAIL_API_KEY` / `AGENTMAIL_INBOX_ID`); unlike alert email, this ignores `ALERT_EMAIL_ENABLED`
- **503** `EMAIL_DELIVERY_FAILED` — AgentMail did not accept the message; the pending challenge is removed

Challenge rules: the code is 6 digits, expires after 10 minutes, is stored only as an HMAC-SHA256 hash bound to the normalized email, and allows at most 5 wrong guesses. Requesting a new code before expiry replaces the pending challenge after the 60-second resend cooldown. Pending signups are stored in a TTL-indexed `pending_signups` collection; no `User` document exists yet.

### `POST /auth/register/verify`

Rate-limited by the auth limiter. Verifies the emailed OTP and only then creates the `User` document, sets `cp_access`, `cp_refresh` and a fresh `cp_csrf` cookie, and returns the new account.

Request body (strict):

| Field | Type | Rules |
| --- | --- | --- |
| `email` | string | normalized the same way as registration |
| `otp` | string | trimmed, exactly 6 digits |

- **201** `{ "user": PublicUser }` + auth cookies
- **400** `OTP_INVALID` — no live pending signup, expired code, or wrong code (`details.attemptsRemaining` on a wrong guess)
- **409** `EMAIL_IN_USE` — email was registered concurrently before verification completed
- **422** `VALIDATION_ERROR` — malformed email/code or unknown fields
- **429** `RATE_LIMITED`
- **429** `OTP_TOO_MANY_ATTEMPTS` — 5 wrong guesses used; wait for the resend cooldown and request a new code

A correct code consumes the pending challenge atomically, so it is single-use even under concurrent verification requests. If the 5-attempt limit is reached, the pending row is retained until expiry/cooldown so a resend cannot bypass the cooldown.

### `POST /auth/login`

Rate-limited by the auth limiter. Sets cookies on success.

Request body (strict): `{ "email": string, "password": string }` (password 1–72 characters; email validated the same way as registration).

- **200** `{ "user": PublicUser }`
- **401** `INVALID_CREDENTIALS` — identical message for unknown email and wrong password
- **422** `VALIDATION_ERROR`
- **429** `RATE_LIMITED`

### `POST /auth/refresh`

Reads `cp_refresh` from the cookie (path-scoped to `/api/v1/auth`). No body. Requires the CSRF header like every unsafe request.

- **200** `{ "user": PublicUser }` and rotated `cp_access` / `cp_refresh` / `cp_csrf` cookies
- **401** `REFRESH_INVALID` — missing, malformed, expired, revoked or replayed token; clears the auth cookies
- **403** `CSRF_INVALID` / `ORIGIN_NOT_ALLOWED`

### `POST /auth/logout`

No auth required (works with an expired access token). Revokes the refresh session identified by `cp_refresh` when present and clears `cp_access` and `cp_refresh` (`cp_csrf` stays for the double-submit pattern).

- **204** empty body
- **403** `CSRF_INVALID` / `ORIGIN_NOT_ALLOWED`

### `GET /auth/me`

Requires `cp_access`.

- **200** `{ "user": PublicUser }`
- **401** `UNAUTHENTICATED`

## 5. User endpoints

Base: `/api/v1/users`. Both routes require `cp_access` and the CSRF header.

### `PATCH /users/me`

Updates the profile and/or email alert preferences. Body is strict and must contain at least one recognised field.

| Field | Type | Rules |
| --- | --- | --- |
| `name` | string? | trimmed, 2–80 characters |
| `email` | string? | valid email; becomes the sign-in email immediately (no re-auth/verification — see residual risks) |
| `alertPreferences` | object? | strict object with any of the fields below |
| `alertPreferences.emailEnabled` | boolean? | master switch for outbound email alerts (default `true`) |
| `alertPreferences.notifyOnDown` | boolean? | send when a new incident opens (default `true`) |
| `alertPreferences.notifyOnRecovery` | boolean? | send when an incident auto-resolves (default `true`) |
| `alertPreferences.alertEmail` | valid email or `null`? | optional delivery address; `null` clears it and falls back to the account email |

- **200** `{ "user": PublicUser }`
- **409** `EMAIL_IN_USE` — requested email belongs to another account
- **422** `VALIDATION_ERROR` — empty body, unknown keys, invalid values
- **401** `UNAUTHENTICATED`

### `PATCH /users/me/password`

Rate-limited by the auth limiter. Body (strict): `{ "currentPassword": string, "newPassword": string }`. `newPassword` follows the password policy (8–72, letter + digit) and must differ from `currentPassword`. On success `tokenVersion` is incremented, all other sessions are revoked, and the current browser receives a fresh session cookie pair plus a new CSRF token.

- **200** `{ "user": PublicUser }` + new auth cookies
- **401** `INVALID_PASSWORD` — wrong current password
- **401** `UNAUTHENTICATED`
- **422** `VALIDATION_ERROR`
- **429** `RATE_LIMITED`

## 6. Service endpoints

Base: `/api/v1/services`. All routes require `cp_access`; unsafe routes also require the CSRF header.

### `GET /services`

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `page` | integer ≥ 1 | `1` | |
| `limit` | integer 1–100 | `20` | |
| `search` | string ≤ 100 | — | Case-insensitive escaped regex over `name` and `url` |
| `status` | `unknown` \| `operational` \| `degraded` \| `down` \| `paused` | — | |
| `enabled` | `true` \| `false` | — | Maps to `monitoringEnabled` |
| `sort` | `createdAt` \| `name` \| `status` \| `lastCheckAt` \| `url` | `createdAt` | Secondary sort by `_id` |
| `order` | `asc` \| `desc` | `desc` | |

- **200** `{ "items": ServiceDto[], "pagination": PaginationMeta }`
- **422** `VALIDATION_ERROR` for unknown query values

### `POST /services`

Body (strict):

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `name` | string | — | trimmed, 2–80 characters |
| `url` | string | — | required; trimmed, 1–2048 characters; must pass the target URL policy in [§10](#10-target-url-policy-and-check-semantics). Stored normalised (default path `/`, fragment removed, canonical host) |
| `intervalSec` | integer | `60` | Must be one of `MONITOR_ALLOWED_INTERVALS` (server default `30,60,300,900,1800,3600`) |
| `timeoutMs` | integer | `10000` | 1000–30000 ms |
| `slowThresholdMs` | integer | `2000` | 200–30000 ms; checks slower than this are `degraded` |
| `monitoringEnabled` | boolean | `true` | |

New enabled services start with `status: "unknown"` and `nextCheckAt` set to now so the scheduler probes them on its next tick. New disabled services start `paused` with `nextCheckAt: null`.

- **201** `{ "service": ServiceDto }`
- **422** `VALIDATION_ERROR` — including `TARGET_BLOCKED_ADDRESS` / `TARGET_BLOCKED_HOSTNAME` / `URL_PROTOCOL` / `URL_CREDENTIALS` / `URL_INVALID` messages as issue text

### `GET /services/:id`

- **200** `{ "service": ServiceDto }`
- **400** `INVALID_IDENTIFIER`
- **404** `SERVICE_NOT_FOUND` — unknown id or owned by another user

### `PATCH /services/:id`

Body (strict, at least one field): any subset of `name`, `url`, `intervalSec`, `timeoutMs`, `slowThresholdMs`, `monitoringEnabled` with the same rules as create. Side effects:

- A changed `url` resets the last-check snapshot (`lastCheckAt`, `lastStatusCode`, `lastResponseTimeMs`, `lastError`, `lastErrorType`, `lastStatusChangeAt` → `null`, counters → `0`, status → `unknown` or `paused`) and schedules the service immediately. If an incident is still active it is not deleted; the next check decides its outcome.
- A changed `intervalSec` schedules the next check immediately.
- `monitoringEnabled: true` after `false` starts a fresh observation window (`status: "unknown"`, counters cleared, due now). `monitoringEnabled: false` sets `status: "paused"` and `nextCheckAt: null`.

- **200** `{ "service": ServiceDto }`
- **400** `INVALID_IDENTIFIER`
- **404** `SERVICE_NOT_FOUND`
- **422** `VALIDATION_ERROR`

### `DELETE /services/:id`

Deletes the service and cascades: all of its `CheckResult` rows, its incidents (active or resolved) and its alert delivery records are removed.

- **204** empty body
- **400** `INVALID_IDENTIFIER`
- **404** `SERVICE_NOT_FOUND`

### `POST /services/:id/check`

Runs a real HTTP/HTTPS probe immediately. Rate-limited to 20 requests/minute per IP. An in-flight guard prevents a scheduled and a manual probe for the same service from overlapping.

- **200**:

```json
{
  "service": ServiceDto,
  "check": CheckResultDto,
  "incidentOpened": IncidentDto | null,
  "incidentResolved": IncidentDto | null
}
```

`incidentOpened` is set only when this check opened a new incident; `incidentResolved` only when this check's `up`/`degraded` outcome automatically resolved the active incident (and a recovery email is attempted).

- **400** `INVALID_IDENTIFIER`
- **404** `SERVICE_NOT_FOUND`
- **409** `SERVICE_PAUSED` — monitoring is paused for this service
- **429** `RATE_LIMITED`

### `GET /services/:id/checks`

Paginated check history for one owned service, newest first (`timestamp` desc, `_id` desc).

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `page` | integer ≥ 1 | `1` | |
| `limit` | integer 1–100 | `20` | |
| `status` | `up` \| `degraded` \| `down` | — | |
| `range` | `24h` \| `7d` \| `30d` | — | `timestamp` within the last N time |
| `serviceId` | 24-hex string | — | Parsed but ignored: the path id is authoritative |

- **200** `{ "items": CheckResultDto[], "pagination": PaginationMeta }`
- **400** `INVALID_IDENTIFIER`
- **404** `SERVICE_NOT_FOUND`
- **422** `VALIDATION_ERROR`

## 7. Monitoring history endpoint

### `GET /api/v1/monitoring/checks`

Requires `cp_access`. Check history across all of the caller's services, newest first.

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `page` | integer ≥ 1 | `1` | |
| `limit` | integer 1–100 | `20` | |
| `status` | `up` \| `degraded` \| `down` | — | |
| `range` | `24h` \| `7d` \| `30d` | — | |
| `serviceId` | 24-hex string | — | Filters within the caller's own checks; an unknown or other-owned id simply yields an empty list |

- **200** `{ "items": CheckResultDto[], "pagination": PaginationMeta }`. `serviceName` is resolved for each item.
- **422** `VALIDATION_ERROR`

## 8. Incident endpoints

Base: `/api/v1/incidents`. All routes require `cp_access`; unsafe routes require the CSRF header.

Statuses: `open` → `acknowledged` (idempotent) → `resolved` (manual or automatic). `active` is `true` only while the incident is `open` or `acknowledged`; a partial unique index enforces at most one active incident per service.

### `GET /incidents`

Newest first (`startedAt` desc, `_id` desc). Includes `serviceName`.

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `page` | integer ≥ 1 | `1` | |
| `limit` | integer 1–100 | `20` | |
| `status` | `open` \| `acknowledged` \| `resolved` | — | |
| `active` | `true` \| `false` | — | Boolean sent as a string |
| `serviceId` | 24-hex string | — | Filters within the caller's own incidents |
| `range` | `24h` \| `7d` \| `30d` | — | `startedAt` within the last N time |

- **200** `{ "items": IncidentDto[], "pagination": PaginationMeta }`
- **422** `VALIDATION_ERROR`

### `GET /incidents/:id`

- **200** `{ "incident": IncidentDto }`
- **400** `INVALID_IDENTIFIER`
- **404** `INCIDENT_NOT_FOUND`

### `POST /incidents/:id/acknowledge`

Moves an active incident to `acknowledged`, recording `acknowledgedAt`/`acknowledgedBy`. Calling it again on an acknowledged incident is idempotent and preserves the first acknowledgement. No email is sent.

- **200** `{ "incident": IncidentDto }`
- **404** `INCIDENT_NOT_FOUND`
- **409** `INCIDENT_RESOLVED` — incident is already resolved

### `POST /incidents/:id/resolve`

Manually resolves an active incident: sets `active: false`, `status: "resolved"`, `resolvedAt`, `resolvedBy`, and `durationSec`. It detaches `service.activeIncident` **without** changing the service's last-check status; if the next check still fails, a fresh incident opens. **No recovery email is sent for manual resolution** (recovery alerts fire only on automatic resolution by a passing check).

- **200** `{ "incident": IncidentDto }`
- **404** `INCIDENT_NOT_FOUND`
- **409** `INCIDENT_RESOLVED` — incident is already resolved

## 9. Analytics endpoints

Base: `/api/v1/analytics`. All require `cp_access`. Common query parameters (strict):

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `range` | `24h` \| `7d` \| `30d` | `24h` | Window is `[now − range, now]`; `from`/`to` are echoed in the response |
| `serviceId` | 24-hex string | — | Narrows checks/incidents to one owned service. Unknown or other-owned id → `404 SERVICE_NOT_FOUND` |

Metrics definitions:

- **availabilityPct** = `(up + degraded) / total × 100`, rounded to 2 decimals; `null` when there are no checks in the window. Reachability counts degraded checks as available.
- **avgResponseMs** = arithmetic mean of `responseTimeMs` over reachable checks only (`up` + `degraded`), rounded to an integer; `null` when no check was reachable. Failed checks are excluded.
- **Trend buckets** use MongoDB `$dateTrunc` in UTC: `hour` granularity for `24h`, `day` granularity for `7d` and `30d`. Buckets with no checks are returned with zero counts and `null` rates so charts show honest gaps.

### `GET /analytics/overview`

- **200** `{ "overview": AnalyticsOverviewDto }`
- **400** `INVALID_IDENTIFIER`, **404** `SERVICE_NOT_FOUND`, **422** `VALIDATION_ERROR`

### `GET /analytics/trends`

- **200** `{ "trends": AnalyticsTrendsDto }`
- Same errors as overview

### `GET /analytics/services`

Per-service breakdown for the caller's services (optionally narrowed to one owned service).

- **200** `{ "services": AnalyticsServicesDto }`
- Same errors as overview

## 10. Target URL policy and check semantics

### URL policy (`server/src/modules/monitoring/ssrf.ts`)

Applied synchronously when a service is created or its URL is updated (and again at probe time):

- Only `http://` and `https://` schemes (`URL_PROTOCOL`).
- URLs containing embedded credentials (`user:pass@`) are rejected (`URL_CREDENTIALS`).
- Unparseable URLs or missing hostnames are rejected (`URL_INVALID`).
- Literal IP addresses must be globally routable unicast (`TARGET_BLOCKED_ADDRESS`): loopback, RFC 1918 private, link-local (including cloud metadata `169.254.169.254`), CGNAT, multicast, broadcast, documentation/reserved ranges, IPv6 ULA/link-local, IPv4-mapped blocked addresses and obfuscated numeric IPv4 forms (canonicalised by the WHATWG URL parser) are blocked.
- Blocked hostnames (`TARGET_BLOCKED_HOSTNAME`): `localhost`, `localhost.localdomain`, `ip6-localhost`, `ip6-loopback`, `metadata`, `metadata.google.internal`, `metadata.goog`, `instance-data`, `instance-data.ec2.internal`, and suffixes `.localhost`, `.local`, `.internal`, `.localdomain`, `.home.arpa`.
- `MONITOR_ALLOW_PRIVATE_TARGETS=true` disables the private-address policy **for automated tests only**; it is `false` in production config.

### Probe behaviour (`server/src/modules/monitoring/checker.ts`)

- Real `GET` request built on Node `http`/`https` with a non-pooled connection, `User-Agent: CloudPulse-Monitor/1.0 (+https://github.com/ToTheBlankWorld/CloudPulse)`, `Connection: close`; only status line and headers are read and the socket is destroyed immediately (bodies are never downloaded).
- **DNS:** a custom `lookup` validates **every** resolved address against the IP policy at connect time; if any answer is private/blocked the probe fails as `blocked`.
- **Redirects:** followed manually up to 3 hops; every redirect target is re-validated (URL policy + DNS policy); more hops → `redirect`.
- **Timeout:** a hard wall-clock budget covering DNS + connect + TLS + headers + all redirects (`timeoutMs`).
- **Classification:**
  - `up` — HTTP `200–399` within timeout and `responseTimeMs ≤ slowThresholdMs`
  - `degraded` — HTTP `200–399` within timeout but `responseTimeMs > slowThresholdMs`
  - `down` — any other outcome: non-2xx/3xx response, timeout, DNS failure, connection/TLS error, blocked target, redirect failure, invalid URL, network error
- `errorType` values: `http_status`, `timeout`, `dns`, `connection`, `tls`, `blocked`, `redirect`, `invalid_url`, `network`. `error` is a safe user-facing message (e.g. `HTTP 503 Service Unavailable`), never a raw stack or internal address.
- A check is recorded with `trigger: "scheduled"` (background scheduler) or `"manual"` (`POST /services/:id/check`).
- Raw check results are removed by a MongoDB TTL index after `CHECK_RETENTION_DAYS` (default 30 days).

### Scheduling and incidents

- **Local Node development** (`server.ts`): the in-process scheduler scans every `MONITOR_TICK_MS` (default 5000 ms), atomically claims due enabled services in `nextCheckAt` order, advances their `nextCheckAt` by `intervalSec`, and runs probes with bounded concurrency `MONITOR_CONCURRENCY` (default 5). Disable with `MONITOR_ENABLED=false`.
- **Vercel serverless** does not rely on a permanent Express process or `setInterval`: the API function starts no timers. The private scheduled function `api/monitor.mjs` (`cloudpulse-monitor`, `*/15 * * * *` UTC, 15 min jitter on Hobby → best-effort about every 15–30 minutes) runs the reusable bounded monitoring tick. Each tick claims due services with atomic `checkLeaseId`/`checkLeaseUntil` leases, recovers expired leases, fences stale workers before completion writes, caps services (`MONITOR_MAX_SERVICES_PER_TICK`, default 50) and concurrency, and defers work that cannot finish inside `MONITOR_TICK_BUDGET_MS` (default 240000 ms, with completion reserve). Shorter configured service intervals are not honored in the hosted Hobby deployment.
- A `down` check opens an `open` incident if none is active (or increments `failureCount` and updates `lastError`/`lastFailedAt` on the existing active incident — this is why repeated failures do not spam emails).
- An `up` or `degraded` check auto-resolves the active incident with `resolvedBy: null` and computed `durationSec`.
- Exact duplicate checks are prevented for concurrent scheduled/manual probes via an in-process in-flight map (local Node) and atomic leases + execution-id ledger (Vercel), in addition to the partial unique incident index.
- Scheduled CloudEvents are validated by `@vercel/schedules` (invalid/non-schedule requests get `400`); each `(schedule, executionId)` is recorded once in the `schedulerun` ledger (7-day TTL) so duplicate or concurrent duplicate dispatches do not re-run work. Failed runs are recorded with `status: "failed"` and an `errorCode`.

## 11. Alert endpoints

Base: `/api/v1/alerts`. All require `cp_access`; `POST /test` also requires the CSRF header and is rate-limited to 5 requests / 15 minutes.

Alerts are recorded for **newly opened** incidents (`down`) and for **automatic recovery** (`recovery`); manual incident resolution does not send a recovery email. A unique partial index on `dedupeKey` (`<incidentId>:<type>`) guarantees at most one down and one recovery alert per incident. Incident alerts are persisted in a MongoDB-backed outbox and delivered in the background so email provider latency never blocks checks or incident updates. Delivery status is always honest:

- `queued` — stored in the persistent outbox and waiting for a background worker (or a worker lease to expire). `detail` is `Alert is queued for AgentMail delivery.`
- `accepted` — AgentMail returned HTTP 200 with a `message_id` (`provider: "agentmail"`, `acceptedAt` set, `providerMessageId` set). **This means AgentMail accepted the message for sending, not that it reached the recipient's inbox.** `deliveredAt` stays `null`.
- `delivered` — reserved for future provider delivery evidence (AgentMail's `message.delivered` webhook). No webhook ingestion exists yet, so the send path never sets this status and `deliveredAt` is currently always `null`.
- `failed` — AgentMail rejected the request (invalid recipient, unauthorized/forbidden, inbox not found, conflict, invalid request, message rejected, send limit) or transient failures exhausted bounded retries (timeout, network error, 5xx, short 429 rate limit). `errorCode` and `attemptCount` are stored; `detail` is a safe summary, never a raw provider response or credential.
- `skipped` — no provider was contacted because email delivery is unavailable (`provider: "none"`): `ALERT_EMAIL_ENABLED=false`, `AGENTMAIL_API_KEY` missing or malformed, or `AGENTMAIL_INBOX_ID` missing. `detail` explains why.

Alert delivery is best-effort and never breaks a check or incident update. Legacy alerts stored before the AgentMail integration with the old `sent` status are not migrated.

#### AgentMail delivery behaviour

- Fixed official endpoint: `POST https://api.agentmail.to/v0/inboxes/{AGENTMAIL_INBOX_ID}/messages/send` with `{ to: [recipient], subject, text, html }`. The API key is sent only in `Authorization: Bearer <key>`; the base URL is not configurable. Default inbox sender: `cloudpulse@agentmail.to`.
- Per-request timeout: 8 s. Maximum 3 attempts with exponential backoff starting at 500 ms and capped at 4 s (a short `Retry-After` is honoured up to that cap).
- Retried: network errors, timeouts, HTTP 5xx and short-lived HTTP 429 throughput limits. Not retried: HTTP 400/401/403/404/409/422, invalid responses, or 429 send-limit/quota responses and long `Retry-After` values (> 60 s), which are classified `SEND_LIMIT_REACHED`.
- Deterministic idempotency key `cloudpulse-alert-<alertId>` is sent as `Idempotency-Key`, so retries or stale-lease reclamation for the same alert cannot create a duplicate email.
- Outbox: `queued` alerts are claimed atomically with a 60 s `lockedUntil` lease and a `lockId` fence. Locally (`server.ts`) queued alerts resume on API startup and a 30 s sweeper reclaims alerts with expired leases; shutdown stops the sweeper and drains in-flight deliveries for up to 5 s. On Vercel, the private scheduled function `api/alert-outbox.mjs` (`cloudpulse-alert-outbox`, `*/30 * * * *` UTC, 15 min jitter on Hobby → up to about **45 minutes** delay) drains the outbox in bounded, lease-fenced batches (`ALERT_OUTBOX_CONCURRENCY`, `ALERT_OUTBOX_MAX_ALERTS_PER_TICK`, `ALERT_OUTBOX_TICK_BUDGET_MS`). In-process dedupe and `lockId` fencing prevent concurrent/stale workers processing the same alert; stale senders cannot overwrite a reclaimed lease.
- Error codes: `INVALID_RECIPIENT`, `INVALID_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `MESSAGE_REJECTED`, `INBOX_NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `SEND_LIMIT_REACHED`, `PROVIDER_UNAVAILABLE`, `TIMEOUT`, `NETWORK_ERROR`, `INVALID_RESPONSE`, `UNKNOWN`.
- Emails contain both branded HTML and plain text with service name, incident context, current status, severity, failure reason/duration where applicable, HTTP status and response time when recorded on the service, event timestamp and dashboard/incidents links. Missing metrics are omitted, never fabricated; HTML fields are escaped.

### `GET /alerts`

Newest first (`createdAt` desc, `_id` desc). `serviceName` is resolved for each row (omitted on creation responses).

| Query | Type | Default | Notes |
| --- | --- | --- | --- |
| `page` | integer ≥ 1 | `1` | |
| `limit` | integer 1–100 | `20` | |
| `status` | `queued` \| `accepted` \| `delivered` \| `failed` \| `skipped` | — | |
| `type` | `down` \| `recovery` \| `test` | — | |
| `serviceId` | 24-hex string | — | Filters within the caller's own alerts; other-owned ids yield an empty list |

- **200** `{ "items": AlertDto[], "pagination": PaginationMeta }`
- **422** `VALIDATION_ERROR`

### `GET /alerts/status`

Describes whether the server can actually send email right now.

- **200**

```json
{
  "delivery": {
    "configured": false,
    "provider": "none",
    "alertsEnabled": true,
    "skipReason": "AgentMail is not configured on the server (AGENTMAIL_API_KEY is missing), so the alert was recorded as skipped instead of sent."
  },
  "outboxSchedule": {
    "cron": "*/30 * * * *",
    "jitterMinutes": 15,
    "mode": "scheduled-tick",
    "summary": "Queued alert emails are delivered by the private scheduled outbox function; on Vercel Hobby, schedule timing and jitter can add up to about 45 minutes of delay."
  }
}
```

`provider` is `"agentmail"` only when `ALERT_EMAIL_ENABLED=true`, `AGENTMAIL_API_KEY` is present and well-formed, and `AGENTMAIL_INBOX_ID` is set; otherwise `"none"` with a non-null `skipReason`. `outboxSchedule` is the same metadata surfaced under `schedules.alertOutbox` in `/api/health` and rendered as a hosted-schedule notice in the UI.

### `POST /alerts/test`

No request body is read. Records and attempts a test email to the user's delivery address (preferred `alertPreferences.alertEmail`, else the account email). Test alerts bypass the `emailEnabled` / `notifyOnDown` / `notifyOnRecovery` event toggles and are never deduplicated. Unlike incident alerts, the endpoint waits for the AgentMail outcome so the UI can report it honestly.

- **201** `{ "alert": AlertDto }` — `type: "test"`, `serviceId: null`, `incidentId: null`; `status` reflects the real outcome (`accepted`, `failed` or `skipped`; `accepted` still does not confirm inbox delivery)
- **404** `USER_NOT_FOUND`
- **429** `RATE_LIMITED`

## 12. Data transfer objects

### `PublicUser`

```json
{
  "id": "6751f0c0a1b2c3d4e5f60718",
  "name": "Ava Chen",
  "email": "ava.chen@example.com",
  "role": "user",
  "alertPreferences": {
    "emailEnabled": true,
    "notifyOnDown": true,
    "notifyOnRecovery": true,
    "alertEmail": null
  },
  "createdAt": "2026-12-18T02:20:33.000Z",
  "updatedAt": "2026-12-18T02:20:33.000Z"
}
```

`passwordHash`, `tokenVersion` and `sessions` are never returned.

### `ServiceDto`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `name` | string | |
| `url` | string | normalised URL |
| `hostname` | string | lowercase hostname |
| `intervalSec` | number | |
| `timeoutMs` | number | |
| `slowThresholdMs` | number | |
| `monitoringEnabled` | boolean | |
| `status` | `unknown` \| `operational` \| `degraded` \| `down` \| `paused` | `operational` corresponds to `up` checks |
| `lastCheckAt` | string \| null | |
| `lastStatusCode` | number \| null | HTTP status of last check, if any |
| `lastResponseTimeMs` | number \| null | |
| `lastError` | string \| null | safe message for last failed check |
| `lastErrorType` | string \| null | one of the check `errorType` values |
| `consecutiveFailures` | number | |
| `consecutiveSuccesses` | number | |
| `lastStatusChangeAt` | string \| null | |
| `nextCheckAt` | string \| null | `null` when paused |
| `activeIncidentId` | string \| null | id of the active incident, if any |
| `createdAt` / `updatedAt` | string | |

### `CheckResultDto`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `serviceId` | string | |
| `serviceName` | string \| null | resolved on list endpoints |
| `timestamp` | string | UTC time the probe finished |
| `status` | `up` \| `degraded` \| `down` | |
| `statusCode` | number \| null | HTTP status code when a response was received |
| `responseTimeMs` | number | measured duration |
| `error` | string \| null | safe message when not `up` |
| `errorType` | string \| null | see [§10](#10-target-url-policy-and-check-semantics) |
| `trigger` | `scheduled` \| `manual` | |

### `IncidentDto`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `serviceId` | string | |
| `serviceName` | string \| null | present on list/detail/check responses |
| `status` | `open` \| `acknowledged` \| `resolved` | |
| `active` | boolean | `true` while open or acknowledged |
| `startedAt` | string | |
| `acknowledgedAt` | string \| null | |
| `resolvedAt` | string \| null | |
| `durationSec` | number \| null | rounded seconds from `startedAt` to resolution |
| `failureReason` | string | first failure message |
| `errorType` | string \| null | |
| `lastError` | string \| null | most recent failure message |
| `lastFailedAt` | string | |
| `failureCount` | number | number of failed checks attached to this incident |
| `createdAt` / `updatedAt` | string | |

`acknowledgedBy` / `resolvedBy` are stored on the document but intentionally not part of the DTO.

### `AlertDto`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `serviceId` | string \| null | `null` for test alerts |
| `serviceName` | string \| null | resolved at read time; omitted on creation responses |
| `incidentId` | string \| null | `null` for test alerts |
| `type` | `down` \| `recovery` \| `test` | |
| `channel` | `email` | |
| `recipient` | string | lowercase delivery address used |
| `subject` | string | |
| `status` | `queued` \| `accepted` \| `delivered` \| `failed` \| `skipped` | `accepted` is provider acceptance, not confirmed inbox delivery |
| `provider` | string | `agentmail` or `none` |
| `detail` | string \| null | skip/queued explanation or safe failure summary |
| `errorCode` | string \| null | safe AgentMail error code on failure, else `null` |
| `attemptCount` | number | provider HTTP attempts made (0 before delivery) |
| `providerMessageId` | string \| null | AgentMail `message_id` when accepted |
| `acceptedAt` | string \| null | when AgentMail accepted the message (not delivery) |
| `deliveredAt` | string \| null | provider delivery evidence timestamp; currently always `null` until webhook ingestion exists |
| `createdAt` / `updatedAt` | string | |

The stored `providerThreadId` and rendered email bodies are internal and not exposed by the API.

### `AlertDeliveryStatus`

`{ configured: boolean, provider: "agentmail" | "none", alertsEnabled: boolean, skipReason: string | null }`

`GET /alerts/status` returns `{ delivery: AlertDeliveryStatus, outboxSchedule: ScheduleInfo }` where `ScheduleInfo` is `{ cron, jitterMinutes, mode, summary }`.

### `CheckStatsDto`

`{ total, up, degraded, down, availabilityPct: number | null, avgResponseMs: number | null }` — see [§9](#9-analytics-endpoints) for definitions.

### `AnalyticsOverviewDto`

```json
{
  "range": "24h",
  "from": "2026-12-17T02:20:33.000Z",
  "to": "2026-12-18T02:20:33.000Z",
  "services": {
    "total": 5,
    "enabled": 5,
    "paused": 0,
    "byStatus": { "unknown": 0, "operational": 3, "degraded": 1, "down": 1, "paused": 0 }
  },
  "checks": { "total": 20, "up": 10, "degraded": 4, "down": 6, "availabilityPct": 70, "avgResponseMs": 239 },
  "incidents": {
    "active": 1,
    "openedInRange": 2,
    "resolvedInRange": 1,
    "avgResolutionSec": 1
  }
}
```

`incidents.avgResolutionSec` is the rounded mean duration of incidents resolved in the range, or `null` when none resolved.

### `AnalyticsTrendsDto`

```json
{
  "range": "24h",
  "granularity": "hour",
  "from": "…",
  "to": "…",
  "points": [
    {
      "bucketStart": "2026-12-17T02:00:00.000Z",
      "total": 0,
      "up": 0,
      "degraded": 0,
      "down": 0,
      "availabilityPct": null,
      "avgResponseMs": null
    }
  ]
}
```

`granularity` is `"hour"` for `24h` and `"day"` for `7d` / `30d`. Empty buckets are present with zero counts and `null` rates.

### `AnalyticsServicesDto`

```json
{
  "range": "24h",
  "from": "…",
  "to": "…",
  "items": [
    {
      "serviceId": "…",
      "name": "Marketing site",
      "url": "https://example.com/",
      "status": "operational",
      "monitoringEnabled": true,
      "intervalSec": 60,
      "lastCheckAt": "…",
      "checks": { "total": 3, "up": 3, "degraded": 0, "down": 0, "availabilityPct": 100, "avgResponseMs": 210 }
    }
  ]
}
```

## 13. Quick client flow (curl)

`curl` has no `Origin` header, so only the CSRF header is needed. Pass the cookie jar and echo the `cp_csrf` cookie value.

```bash
# 1. Bootstrap CSRF cookie
curl -s -c jar.txt http://localhost:5000/api/v1/auth/csrf
CSRF=$(grep cp_csrf jar.txt | awk '{print $7}')

# 2. Start registration (AgentMail emails a 6-digit code; no user or session yet)
curl -s -b jar.txt -c jar.txt -H 'Content-Type: application/json' \
  -H "x-csrf-token: $CSRF" \
  -d '{"name":"Demo Operator","email":"demo@example.com","password":"CloudPulse123"}' \
  http://localhost:5000/api/v1/auth/register

# 3. Verify the emailed code (creates the account and issues session cookies)
curl -s -b jar.txt -c jar.txt -H 'Content-Type: application/json' \
  -H "x-csrf-token: $CSRF" \
  -d '{"email":"demo@example.com","otp":"123456"}' \
  http://localhost:5000/api/v1/auth/register/verify

# 4. Rotate cookies and CSRF token whenever a session is issued
CSRF=$(grep cp_csrf jar.txt | awk '{print $7}')

# 5. Create a service (SSRF policy applies — localhost/private IPs are rejected)
curl -s -b jar.txt -H 'Content-Type: application/json' -H "x-csrf-token: $CSRF" \
  -d '{"name":"Example","url":"https://example.com"}' \
  http://localhost:5000/api/v1/services

# 6. Read the overview (use a fresh CSRF value only for unsafe methods)
curl -s -b jar.txt 'http://localhost:5000/api/v1/analytics/overview?range=24h'
```

The SPA (`client/src/services/api.ts`) automates the same flow: it bootstraps `cp_csrf` through `GET /auth/csrf` when the cookie is missing, echoes it in `x-csrf-token` on every unsafe request, sends `credentials: 'include'`, and on `401` performs a single-flight `POST /auth/refresh` before retrying once.
