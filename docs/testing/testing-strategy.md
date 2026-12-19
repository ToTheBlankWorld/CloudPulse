# CloudPulse — Testing Strategy & Evidence

> Last verified: 2026-12-19 (email-OTP account registration update). Every number in this document comes from a real run in this workspace.

## 1. Test pyramid

| Layer | Tooling | Scope | Files / tests |
| --- | --- | --- | --- |
| Server unit | Vitest | SSRF URL/IP policy, HTTP checker against a real local server, incident model races, rate limiters, AgentMail sender/transport boundary (alert + transactional OTP sender), log redaction | 7 files |
| Server integration | Vitest + Supertest + `mongodb-memory-server` | Real Express app + real Mongoose models on an ephemeral MongoDB: health, auth (including two-step email-OTP registration), users, services, monitoring, incidents, analytics, alerts/outbox, security, Vercel serverless handlers/schedules/leases/idempotency | 10 files |
| Client component / unit | Vitest + React Testing Library + jsdom + user-event | Pages (Login, two-step Register, Overview, Services, ServiceDetail, History, Incidents, Analytics, Alert settings, User settings), route guards, error boundary, 404, `apiRequest`/CSRF/refresh client, `AuthProvider`, primitives | 16 files / 85 tests |
| End-to-end | Playwright (Chromium) | Built SPA + built API + in-memory MongoDB + controllable target endpoint: full user journey (including OTP signup with a local-only captured code) and unauthenticated deep-link protection | 1 spec / 2 tests |

**Totals (after email-OTP registration update, 2026-12-19):** **224 server tests across 17 files** (7 unit + 10 integration), **85 client tests across 16 files**, **2 Playwright E2E tests**, plus **29/29 non-linking Vercel entry-point compatibility checks** via `npm run verify:vercel-local`. The Stage 14B baseline was 212 server tests across 16 files and 77 client tests across 16 files.

## 2. Commands

Run from the repository root (`E:\Projects\CloudPulse`). On this Windows machine npm is invoked as `& "C:\Program Files\nodejs\npm.cmd" <script>`.

| Command | What it does |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` for server and client |
| `npm run lint` | ESLint 10 flat config over server, client, scripts, e2e and config files |
| `npm run test:server` | Vitest server suite (17 files, 224 tests) |
| `npm run test:client` | Vitest client suite (16 files, 85 tests) |
| `npm run build` | Builds `server/dist` and the client production bundle (`client/dist`) |
| `npm run test:e2e` | Runs `npm run build`, then Playwright; Playwright boots `scripts/e2e-stack.mjs` automatically |
| `npm run verify:vercel-local` | Builds `server/dist`, then runs `scripts/verify-vercel-local.mjs`: non-linking compatibility harness importing the real `api/*.mjs` entry points against ephemeral MongoDB (never reads `.env`, no Vercel CLI/project link/deploy) |
| `npm run test` | `test:server` followed by `test:client` |
| `npm run seed` | Seeds a demo account (and optionally example services) into the database named by `MONGODB_URI`; see [§7](#7-delivery-artifacts-verified-in-stage-11) |
| `npm run screenshots` | Boots the isolated stack + local demo target and captures `screenshots/*.png` from the running app; see [§7](#7-delivery-artifacts-verified-in-stage-11) |

Single file examples: `npm run test -w server -- tests/integration/security.test.ts`, `npm run test -w client -- src/services/api.test.ts`.

**Playwright prerequisite (one-time per machine):** `npm exec playwright install chromium`. Chromium is already installed on this machine (`chromium-1259` / `chromium_headless_shell-1259` under `%LOCALAPPDATA%\ms-playwright`).

## 3. Server tests

- Harness: `server/vitest.config.ts` (`fileParallelism: false`, setup file `server/tests/setup.ts`). Vitest injects isolated `AGENTMAIL_API_KEY=''`, `AGENTMAIL_INBOX_ID='cloudpulse@agentmail.to'` and `ALERT_EMAIL_ENABLED='true'`, so the default test state is the honest unconfigured `skipped` path.
- `server/tests/setup.ts` does **not** load any `.env` file. It forces `NODE_ENV=test`, starts `mongodb-memory-server`, connects Mongoose to a throwaway database, and clears all collections before every test. `server/src/config/env.ts` ignores dotenv files in test mode and the logger is silent.
- Rate limiters are disabled by env in tests (`RATE_LIMIT_ENABLED=false`) so they never interfere with unrelated assertions; limiter behaviour is tested directly in `tests/unit/rateLimit.test.ts`.
- External HTTP is never used: the checker tests talk to a loopback HTTP server and `nock`, and `MONITOR_ALLOW_PRIVATE_TARGETS=true` is test-only.

Coverage by file:

| File | Focus |
| --- | --- |
| `integration/auth.test.ts` | Two-step email-OTP registration (pending challenge only, hashed OTP, normalized email, no user/session before verify, wrong-code attempts, attempt cap/lockout, resend cooldown, expiry, single-use and concurrent consume, 503 when AgentMail is unconfigured or delivery fails, strict validation), login, cookie flags, refresh rotation + replay rejection, active-session cap, logout revocation, password change invalidates sessions, rate-limit config |
| `integration/users.test.ts` | Profile updates, duplicate email, alert preferences, password change, auth requirements |
| `integration/services.test.ts` | Owner-scoped CRUD, SSRF URL policy error paths, strict validation/mass assignment, search escaping, filters/sort/pagination |
| `integration/monitoring.test.ts` | Manual checks, snapshot updates, timeouts, incident open/update/resolve lifecycle, concurrent dedupe, paused 409, history filters/pagination, cascade delete, scheduler claim/skip/overlap |
| `integration/incidents.test.ts` | List filters (`status`, `active`, `serviceId`, `range`), pagination, detail, acknowledge idempotency, resolve 409, reopen flow, cross-user isolation |
| `integration/analytics.test.ts` | Aggregation accuracy, null rates with no data, reachable-only averages, UTC trend buckets with null gaps, service breakdown, ownership |
| `integration/alerts.test.ts` | Unconfigured `skipped` state (down/recovery/test), AgentMail accepted down/recovery with telemetry + dedupe, non-blocking persistent outbox (`queued` → `accepted`), preferences/custom recipient, manual resolve vs reopen, test alert accepted/failed/skipped, failed delivery isolation + no credential/raw-error leakage, outbox resume/idempotency key/active lease skipped/expired lease reclaimed, `delivered` never fabricated, filters/pagination/cascade/isolation |
| `integration/security.test.ts` | Helmet headers + no fingerprint, CORS allow/deny, CSRF missing/wrong token, malformed JSON 400, oversized body 413, NoSQL operator rejection, unexpected/prototype-pollution fields, regex-escaped search, safe error envelopes, cross-user 404 non-disclosure |
| `integration/health.test.ts` | Liveness payload, DB state, schedule metadata, 404 envelope |
| `integration/serverless.test.ts` | Vercel API rewrite path restoration + traversal rejection, same-origin auth/cookies/CSRF, schedule metadata, DB failure 503 vs honest health, cached Mongo single-flight/retry, invalid CloudEvent 400, scheduled monitoring/outbox handlers, duplicate/concurrent duplicate executionId, failed run ledger, concurrent monitoring claims, lease expiry/recovery, stale-worker discard, budget/max-service deferral, outbox concurrent claims/idempotency, stale-sender fencing, interrupted lease recovery, outbox budget deferral, failed status honesty (21 tests) |
| `unit/checker.test.ts` | Real local HTTP target: 200, redirect, degraded, 4xx/5xx, timeout, refused, loopback block, redirect SSRF, 3-hop limit, mixed DNS answers, DNS failure |
| `unit/ssrf.test.ts` | URL normalization/policy and literal/obfuscated IPv4/IPv6 ranges |
| `unit/incident.test.ts` | Concurrent dedupe (partial unique index), resolution, reopening |
| `unit/rateLimit.test.ts` | 429 envelope and standard headers from a real limiter instance |
| `unit/emailSender.test.ts` | Skip states (disabled, missing/malformed key, missing inbox), mocked AgentMail success (fixed URL, Bearer header, no key in body/logs), invalid recipient 400, unauthorized 401, forbidden/404/409/invalid response, transient 429 retry/backoff, send-limit 429 no retry, 503 outage retries then recovery, exhausted retries outage, timeout/network retries, no retries for auth/validation, idempotency header, safe structured errors; transactional signup OTP sender independent of `ALERT_EMAIL_ENABLED` and test override reset |
| `unit/logger.test.ts` | Pino redaction contract: cookies, Authorization, `x-csrf-token`, passwords, tokens are censored in real log output |

## 4. Client tests

- Harness: `client/vitest.config.ts` + `client/test/setup.ts` (jest-dom matchers, polyfills for pointer capture, `scrollIntoView`, `ResizeObserver`). Tests run in jsdom with `@testing-library/react` and `user-event`.
- Components that need routing are wrapped in `MemoryRouter`; data-fetching pages are wrapped in a fresh `QueryClientProvider` with retries disabled. API modules (`@/services/*`), auth context and `sonner` are mocked per test file.

Highlighted files:

- `src/services/api.test.ts` — CSRF bootstrap from missing cookie, cookie reuse, CSRF header on mutations, `204` handling, structured `ApiError` parsing and non-JSON fallback, 401 → single-flight refresh → retry, `skipRefresh`, CSRF bootstrap failure.
- `src/features/auth/auth-context.test.tsx` — session observer updates on login/logout, other cached queries pruned, local session cleared even when the logout request fails (regression for the E2E logout bug), and registration start does not apply a session while OTP verification does.
- `src/app/route-guards.test.tsx` — loader state, signed-out redirect, signed-in home redirect, returning to the originally requested route after login, and `resolvePostAuthPath` safety (rejects `//host`, absolute URLs, backslash paths, `/login`, `/register`, non-string input).
- `src/features/auth/RegisterPage.test.tsx` — form validation, details → verify step, OTP submission and navigation only after verification, malformed/`OTP_INVALID` errors, resend cooldown + resend + back-to-edit, expired-code state, disallowed resend before cooldown, server field-error mapping (`EMAIL_IN_USE`), and connection errors on both steps; `src/features/settings/UserSettingsPage.test.tsx`, `src/features/history/MonitoringHistoryPage.test.tsx` — dirty-state save/reset, URL-synced filters, empty/error/retry states and pagination.
- `src/features/errors/errors.test.tsx` — `ErrorBoundary` fallback and standalone/in-shell `NotFoundPage`.
- Page suites: `OverviewPage` (3), `ServicesPage` (5), `ServiceDetailPage` (5), `IncidentsPage` (6), `AnalyticsPage` (4), `AlertSettingsPage` (13 — including AgentMail readiness, accepted/failed/skipped test outcomes and distinct queued/accepted/delivered badges), `LoginPage` (4), plus `lib/utils` (2) and `components/ui/button` (2).

## 5. End-to-end stack

`npm run test:e2e` builds both workspaces and Playwright starts `scripts/e2e-stack.mjs` as its `webServer` (`playwright.config.ts`). Stack topology:

```
Playwright (Chromium, http://127.0.0.1:4173)
   │  same-origin /api requests
   ▼
Vite preview (client/dist, 127.0.0.1:4173) ──proxy──► CloudPulse API (server/dist, 127.0.0.1:5055)
                                                              │
                                                              ├─► mongodb-memory-server (ephemeral, database cloudpulse_e2e)
                                                              └─► controllable target (127.0.0.1:5099)
```

Isolation and honesty guarantees:

- **No Atlas**: the API receives the in-memory MongoDB URI; the root `.env` database is never touched.
- **No real AgentMail**: `AGENTMAIL_API_KEY` is blank and `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to` with `ALERT_EMAIL_ENABLED=true`, so the alert sender returns `skipped`; the E2E asserts the UI shows `Not configured`, the `Test alert recorded as skipped` toast and a `Skipped` log row whose detail mentions `AGENTMAIL_API_KEY is missing`.
- **Signup OTP capture is local-only**: `scripts/e2e-stack.mjs` launches the built API through `scripts/e2e-api-entry.mjs`, which replaces only the transactional OTP sender with an append-only capture sink in a temporary file and exposes the latest captured code for a recipient at `GET http://127.0.0.1:5099/__otp?to=<email>` on the loopback target. The application, built `server/dist/server.js`, and Production have no OTP bypass; tests fetch the code the same way a real user reads their inbox.
- **No real secrets**: JWT secrets are generated with `randomBytes(48)` for the spawned process and never printed or persisted; cookies use `COOKIE_SECURE=false` over loopback HTTP.
- **Test-only server settings**: `NODE_ENV=development`, `MONITOR_ENABLED=true`, `MONITOR_TICK_MS=1000`, `MONITOR_ALLOW_PRIVATE_TARGETS=true`, `RATE_LIMIT_ENABLED=true`, generous auth/API limits so the journey is not throttled.
- **Controllable target** on `127.0.0.1:5099`: `GET /health` returns `200` in `ok` mode, `503` in `fail` mode (and a delayed `200` in `slow` mode); `POST /__control` with `{ "mode": "ok" | "fail" | "slow" }` switches modes. Only bound to loopback.
- `playwright.config.ts` runs one worker, `fullyParallel: false`, retries only on CI, keeps traces and screenshots on failure, and writes the HTML report to the git-ignored `playwright-report/`.
- Set `E2E_DEBUG=1` to forward API/web/target child-process logs to stdout. Ports 4173, 5055 and 5099 must be free; `reuseExistingServer` is disabled so every run starts from a fresh database and fresh build. When Playwright ends it terminates the stack process tree; the E2E stack was confirmed to leave all three ports free and no `mongod` running.

What the journey spec (`e2e/cloudpulse.spec.ts`) verifies against the real compiled app:

1. Signed-out `/` redirects to `/login`; invalid credentials show a safe error and stay on `/login`.
2. Register a unique user → pending verification step (no account yet) → fetch the locally captured 6-digit OTP → verify → lands on the empty Overview (`No services monitored yet`) with no ErrorBoundary fallback and no uncaught browser errors.
3. Add a service (`http://127.0.0.1:5099/health`) through the dialog → open it from the Services table link.
4. `Check now` against the healthy target → `Operational` badge, success toast, no active incident.
5. Switch target to `fail`, `Check now` → `Down` badge, error toast, active-incident banner.
6. Incidents page → acknowledge (badge updates, Acknowledge disappears), then Resolve with confirmation dialog → toast + `Resolved`.
7. Recover target → `Check now` → `Operational`, incident banner cleared (automatic resolution). Fail again → new incident opens; recover → second incident auto-resolves. Incidents page shows two resolved incidents; filtering to `Open` shows the filtered empty state and `All` restores both.
8. History page shows recorded checks (`Up` and `Down` rows, pagination summary, service link).
9. Analytics page shows the per-service breakdown row containing a real availability percentage.
10. Alert settings shows `Not configured` / `Provider: none`; `Send test email` produces the skipped toast and a `Skipped` + `Test` row in the delivery log for the user's email with the missing `AGENTMAIL_API_KEY` explanation.
11. Sign out via the account menu → `/login`; visiting `/services` while signed out redirects to `/login`; signing back in returns to `/services`; the service link is still there.
12. Reload persists the session; clearing only `cp_access` and reloading transparently refreshes the session and still shows Services.
13. Unknown authenticated route renders the 404 page and `Back to workspace` returns to Overview.
14. Second test: unauthenticated visits to `/incidents`, `/analytics`, `/settings/alerts`, `/services` all redirect to `/login`.

### Bugs caught while building the E2E stack (and fixed)

| Issue found by E2E | Fix | Regression cover |
| --- | --- | --- |
| After sign-out the URL went to `/login` and then bounced back to `/`, leaving the shell rendered from stale auth state because `queryClient.clear()` detached the mounted `['auth','me']` observer before `setQueryData(..., null)` | `AuthProvider` now prunes non-auth queries and calls `setQueryData(AUTH_QUERY_KEY, user)` on the live query (`applySession`) | `auth-context.test.tsx`; E2E sign-out + protected redirect |
| Signing in after a redirect from a protected route landed on `/` because `GuestOnly` redirected any authenticated user to `/` before the login page's `navigate(from)` took effect | `GuestOnly` and `LoginPage` both use `resolvePostAuthPath(location.state)` (in-app paths only) | `route-guards.test.tsx`; E2E sign-in returns to `/services` |
| Services table listed services without a link to their detail page | Service name in `ServicesPage` is now a `Link` to `/services/:id` | E2E opens detail from the table |

## 6. Not covered by automated tests

- Real public endpoints on the internet (SSRF-safe probing is exercised against loopback + nock/mocked DNS in unit tests).
- Live AgentMail delivery inside automated suites: only the honest `skipped` path runs against the real sender in tests/E2E, and accepted/failed/skip/retry/outbox paths are verified there with mocked `fetch` and the injected sender seam. Separately, Stage 14A local production-like validation verified 16 genuine AgentMail inbox messages (test/down/recovery/outbox-resume) through the official API against isolated `cloudpulse_local_test`; Stage 15 live-verified a Production signup OTP arriving in the `cloudpulse@agentmail.to` inbox via the official API (`"Your CloudPulse verification code"`, `2026-12-19T06:33:29.159Z`). The OTP verify-to-account step was not completed on Production to avoid leaving a live test user; it is covered by integration tests, E2E, and `verify:vercel-local` against isolated stacks. See [`local-production-validation.md`](local-production-validation.md). AgentMail `message.delivered` webhook ingestion is not implemented, so `delivered` is intentionally never produced.
- MongoDB Atlas in automated suites; the Atlas connection was verified separately with a `ping` in Stage 00. Stage 14A validated against isolated Atlas `cloudpulse_local_test`; root `.env` values are never read by tests, E2E or `verify:vercel-local`.
- Browsers other than Chromium (no Firefox/WebKit projects yet) and mobile viewport E2E (responsive layout is covered only by static CSS/component tests and manual inspection so far).
- Load, soak and multi-instance scheduler behaviour beyond the concurrent/overlapping-invocation lease, idempotency and stale-worker tests in `serverless.test.ts`; no load test on deployed Vercel infrastructure.
- `server/src/scripts/seed.ts` against the real Atlas cluster: it was verified against an ephemeral in-memory MongoDB only (see §7); run `npm run seed` once with the real `.env` when a demo account is wanted. Never run seed scripts against production Atlas.
- Live Vercel hosting/deployment, the cloud `/api/*` rewrite proxy, real Vercel Schedules dispatch/timeouts and `vercel dev --local`: hosted static/rewrite/API/browser flows were subsequently verified against Production in Stages 14D and 15 (103/103 API + 34/34 browser in Stage 14D; health, registration start `202`, OTP screen, and AgentMail inbox OTP receipt in Stage 15 — see [`local-production-validation.md`](local-production-validation.md)). `vercel dev --local` failed on this Windows host with a CLI cache symlink `EPERM` (environment limitation). Local compatibility remains covered by `verify:vercel-local` + `serverless.test.ts` + a local production-mode smoke test from Stage 10. Automated Playwright E2E still runs against the local isolated stack rather than a deployed URL; deployed verification used separate session harnesses outside the repository.

## 7. Delivery artifacts verified in Stage 11

### `npm run seed` (`server/src/scripts/seed.ts`)

Verified on 2026-12-18 against an ephemeral `mongodb-memory-server` instance (a temporary harness in `scripts/`, removed after the check) with random per-run JWT secrets — no Atlas connection.

| Run | Command shape | Observed result |
| --- | --- | --- |
| 1 | `SEED_EMAIL=Seed.Check@Example.com SEED_PASSWORD=SeedPass123 SEED_EXAMPLES=true` | Account created (email normalised lowercase), 3 example services created (`example.com`, `wikipedia.org`, `httpbin.org/status/200`, all enabled and scheduled), explicit password not printed |
| 2 | Same as run 1 | Account updated (idempotent), example services: 0 created / 3 already present |
| 3 | Same email, no `SEED_PASSWORD`, `SEED_EXAMPLES=false` | Name reset to default, new one-time password generated and printed once; stored bcrypt hash matched the generated password and rejected the old one; `tokenVersion` incremented and sessions cleared; no service added |

Output was checked to contain no database URI, connection string or `mongodb://` prefix. Failures print only `error.message`. Example services are only created with `SEED_EXAMPLES=true`; without it the seeder only touches the demo account.

### `npm run screenshots` (`scripts/capture-screenshots.mjs`)

Verified on 2026-12-19 with a real run against the built app:

- The script starts `scripts/e2e-stack.mjs` (ephemeral in-memory MongoDB, built API on 127.0.0.1:5055, Vite preview on 127.0.0.1:4173, controllable target on 127.0.0.1:5099) and its own local demo target on 127.0.0.1:5098 with `/api/checkout` (slow 420 ms), `/api/notifications` (HTTP 503) and `/api/reports` (starts failing, then healthy so its incident auto-resolves).
- The script boots the isolated stack with local-only OTP capture, registers a throwaway account through the real UI (capturing the OTP verification step and then entering the captured 6-digit code), creates 5 services through the API (two public: `example.com`, `wikipedia.org`; three local demo endpoints), triggers 17 manual checks (within the 20/min limiter budget), switches `/api/reports` from failing to healthy, verifies the resulting state (5 services, 21 checks including scheduler runs, 2 incidents: 1 active + 1 auto-resolved) and sends a real test alert.
- Output: 13 PNG screenshots in `screenshots/` (login dark/light, OTP verification dark, overview dark/light, services, service detail degraded, service detail with active incident, history, incidents, analytics, alert settings with the skipped delivery log, user settings light). All 13 were visually inspected.
- The alert screenshot shows `Not configured` / `Provider: none`, the `Test alert recorded as skipped` toast and four `Skipped` rows in the delivery log — the honest unconfigured state, not a faked `sent`.
- Requirements: Playwright Chromium installed, ports 4173/5055/5098/5099 free, outbound HTTPS to `example.com` and `wikipedia.org` (if a public endpoint is unreachable the script fails with a clear message and suggests retrying or adjusting the script). Set `SCREENSHOTS_DEBUG=1` to stream stack logs.

### Documentation

`docs/api/api-reference.md` was written by reading the actual routes, validators, controllers, models and services in `server/src`; `README.md` links to the checks above and labels the demo stack, seed status and unverified deployment honestly.

## 8. Latest verified run (2026-12-19, email-OTP account registration)

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 17 files, **224 tests** |
| `npm run test:client` | ✅ 16 files, **85 tests** |
| `npm run build` | ✅ server `tsc` + client Vite build |
| `npm run test:e2e` | ✅ 2 tests passed (Chromium, isolated stack, OTP captured locally) |
| `npm run verify:vercel-local` | ✅ **29/29** checks against actual `api/index.mjs` / `api/monitor.mjs` / `api/alert-outbox.mjs` + ephemeral MongoDB |
| `npm audit` | ✅ 0 vulnerabilities (root `@vercel/oidc` override `3.5.0`) |
| `npm run screenshots` | ✅ 13 PNGs captured from the running app (includes the new OTP verification step; demo stack has no AgentMail key so alerts show `Skipped`; OTP uses the local-only capture) |
| `npm run seed` verification harness | ✅ 3 runs against ephemeral in-memory MongoDB (Stage 11; local seeding creates demo users directly without signup OTP) |
| Genuine AgentMail send + inbox receipt | ✅ Verified locally in Stage 14A (16 inbox messages via official API against isolated `cloudpulse_local_test`); Production alert test email verified in Stage 14D; Production signup OTP verified in the `cloudpulse@agentmail.to` inbox via the official API in Stage 15 (`"Your CloudPulse verification code"`, `2026-12-19T06:33:29.159Z`, deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f`) |
| Production live OTP registration start | ✅ Stage 15 deployment `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f`: health `200`/connected, `POST /api/v1/auth/register` `202` with no auth cookies, deployed OTP screen rendered with 0 page errors; verify-to-account intentionally not completed on Production |

### Vercel entry-point compatibility coverage (`scripts/verify-vercel-local.mjs`, 29/29)

- Imports the real root `api/index.mjs`, `api/monitor.mjs`, `api/alert-outbox.mjs` handlers from built `server/dist` in a temp cwd with all env explicitly set (no `.env` read, no Vercel CLI, no project linking, no deploy), and simulates the `/api/(.*)` → `/api/index?__path=$1` rewrite. The harness swaps only the OTP sender in-process with a local capture sink so no real email is sent.
- Verified: rewritten `GET /api/health` 200 + connected DB + Hobby schedule metadata; traversal rejection; CORS disallowed origin / allowed preflight with credentials; protected route 401; CSRF bootstrap cookie + security headers; nested rewritten registration **start** returns `202` without auth cookies and captures an OTP, then `/auth/register/verify` returns `201`; HttpOnly/Secure cookie scoping; mutation without CSRF 403 `CSRF_INVALID`; service creation + nested list query-string preservation; monitor schedule non-CloudEvent 400 / valid invocation 200 + real scheduled probe; duplicate `executionId` acknowledged without re-running; concurrent monitoring invocations claim a due service exactly once; outbox queued → honest `skipped` / `deliveredAt: null`; duplicate outbox `executionId` does not process newly queued alerts; rate-limit 429 (register start + verify consume 2 of 3 auth requests); JSON 404 envelope.
- `vercel dev --local` itself could not run on this Windows host (CLI cache symlink `EPERM` / missing `SeCreateSymbolicLinkPrivilege`); documented in the deployment guide and local validation report. The compatibility harness itself never links a project or deploys anything.

### AgentMail test coverage summary (mocked/no real key in automated suites)

- Server coverage includes the two-step signup OTP contract: `POST /auth/register` returns `202` (no user, no session, no auth cookies), wrong/expired/replayed OTPs fail, the attempt cap and resend cooldown hold, and only `POST /auth/register/verify` creates the user and issues cookies.
- Client coverage includes the two-step `RegisterPage` (OTP input, expiry/resend countdown, resend/back to edit, error mapping) and `AuthProvider` applying a session only after verification.
- E2E coverage starts the real SPA, submits details, reads the locally captured OTP, verifies, and asserts the Overview renders without an ErrorBoundary fallback or uncaught page errors.
- Provider success: mocked AgentMail 200 accepted with `message_id`/`thread_id`; verifies fixed endpoint, `Authorization` header only, no key in payload/logs, `accepted` status, `deliveredAt` null.
- Failure classification: missing/malformed key and disabled alerts produce `skipped`; invalid recipient 400, unauthorized 401, forbidden/404/409/422, invalid response, transient 429 retry with backoff, hard 429 send-limit/quota no retry, 5xx outage with bounded retry then acceptance, exhausted outage `failed`, timeout/abort retries, network failure retries; auth/validation failures never retried; safe structured error codes with no raw provider body or key.
- Reliability/outbox: incident down/recovery enqueues without waiting for provider; worker moves `queued` → `accepted`; startup resume; active lease skipped; expired lease reclaimed; deterministic `Idempotency-Key` `cloudpulse-alert-<alertId>`; duplicate dedupeKey prevented; failure isolation; test alert returns real accepted/failed/skipped; `delivered` never fabricated.
- Client: AgentMail ready/Not configured state, test-email accepted/failed/skipped/queued toasts, distinct `Queued`/`Accepted`/`Delivered`/`Failed`/`Skipped` badges and explanatory copy.
