# CloudPulse

**CloudPulse** is a cloud and service monitoring dashboard built as a MERN modular monolith. It registers HTTP/HTTPS endpoints, probes them on a real schedule from bounded serverless ticks (or the local Node.js scheduler in development), records every result in MongoDB, opens and resolves incidents automatically, delivers honest email alerts through AgentMail with a persistent outbox, and presents availability and response-time analytics in a dark-first operations console.

The repository contains a complete, tested, documented application: React + TypeScript SPA, Express 5 + TypeScript API, MongoDB/Mongoose data layer, an SSRF-safe HTTP monitoring engine, 295 automated tests (215 server, 80 client) plus 2 Playwright end-to-end tests, Vercel-only serverless deployment configuration, and the assessment documentation.

![CloudPulse Overview — dark theme](screenshots/03-overview-dark.png)

## Screenshots

All screenshots below were captured from the **real running application** by `npm run screenshots` (`scripts/capture-screenshots.mjs`) on 2026-12-18. The script boots the same isolated stack the E2E suite uses — built API, built SPA preview, ephemeral in-memory MongoDB, and a small local demo target — registers a throwaway demo account (`ava.chen@cloudpulse.dev`, lives only in that ephemeral database), monitors two public endpoints (`example.com`, `wikipedia.org`) plus three local demo endpoints (healthy / slow / failing), records real checks and incidents, and saves every page in dark and light themes. The demo stack has no AgentMail API key, so alerts honestly show **Not configured** and **Skipped** rather than pretending an email was sent. Nothing in the capture touches Atlas or the developer's `.env`.

| Login (dark) | Login (light) |
| --- | --- |
| ![Login dark](screenshots/01-login-dark.png) | ![Login light](screenshots/02-login-light.png) |
| **Overview — dark** | **Overview — light** |
| ![Overview dark](screenshots/03-overview-dark.png) | ![Overview light](screenshots/04-overview-light.png) |
| **Services** | **Service detail — degraded** |
| ![Services](screenshots/05-services-dark.png) | ![Service detail](screenshots/06-service-detail-dark.png) |
| **Service detail — active incident** | **Monitoring history** |
| ![Service incident](screenshots/07-service-incident-dark.png) | ![History](screenshots/08-history-dark.png) |
| **Incidents** | **Analytics** |
| ![Incidents](screenshots/09-incidents-dark.png) | ![Analytics](screenshots/10-analytics-dark.png) |
| **Alert settings — skipped delivery log** | **User settings — light** |
| ![Alert settings](screenshots/11-alert-settings-dark.png) | ![User settings](screenshots/12-user-settings-light.png) |

## Features

- **Real monitoring engine** — reusable bounded monitoring tick shared by the local scheduler and the private Vercel scheduled function: non-pooled HTTP/HTTPS probes with a hard timeout, DNS and redirect re-validation against an SSRF policy, bounded concurrency, atomic due-service leases with expiry recovery and budget deferral, durable check history with TTL retention, and a manual **Check now** action. In the hosted Vercel Hobby deployment, schedules are best-effort about every 15–30 minutes and shorter configured intervals are not honored.
- **Incidents lifecycle** — automatic open on `down`, dedupe via a partial unique index (one active incident per service), failure counting, acknowledgement, manual resolve, auto-resolve on recovery with computed duration, lease-fenced writes so stale workers cannot modify incidents, and ownership-scoped APIs.
- **Analytics** — overview, per-service breakdown and hourly/daily UTC trend buckets computed from real MongoDB aggregations; availability counts `up + degraded` as reachable, average response time is over reachable checks only, and empty data is reported as `null`/empty rather than invented.
- **AgentMail alerting with honest delivery states** — per-user alert preferences, AgentMail delivery through the documented API (`cloudpulse@agentmail.to` inbox, API key only on the server), a persistent outbox with lease-fenced concurrent claims and idempotency keys, dedupe per incident/type, a delivery log, a test-email action, and explicit `queued` / `accepted` / `delivered` / `failed` / `skipped` outcomes. `accepted` means AgentMail accepted the message for sending — **not** that it reached the inbox; `delivered` is reserved for future provider webhook delivery evidence and is never inferred from a send response. On Vercel Hobby the private outbox schedule can add up to about 45 minutes of delivery delay. Without an API key the UI says **Not configured** and every send is recorded as `skipped` with the reason.
- **Cookie-based authentication** — short-lived JWT access cookie (`HttpOnly`, `SameSite=Lax`), rotating refresh cookie (`HttpOnly`, `SameSite=Strict`, path-scoped), CSRF double-submit token + `Origin` allowlist, bcrypt hashing, per-user session versioning, session cap, and single-flight refresh in the SPA.
- **Complete operations UI** — Overview, Services, Service detail, History, Incidents, Analytics, Alert settings, User settings, Login/Register, Not Found and Error pages, lazy-loaded routes, skeleton/error/empty states, dark and light themes, restrained teal accent, keyboard-accessible dialogs and menus, and honest hosted-schedule notices.
- **Hardening and safe errors** — Helmet headers, CORS allowlist, 100 KB JSON limit, rate limits (API, auth, manual checks, test alerts), strict Zod objects rejecting mass assignment, owner-scoped 404s, and a structured error envelope with no stack traces in production.
- **Tested at every layer** — unit, integration (real Express app + Mongoose on an ephemeral MongoDB), serverless handler/concurrency/lease tests, component/unit (RTL), and Playwright E2E against an isolated stack that never uses Atlas, real AgentMail credentials or real secrets.

## Architecture

```text
                                   Browser
                                      │  same-origin (https://<project>.vercel.app)
            ┌─────────────────────────┴──────────────────────────┐
            │  Vercel static SPA (React 19, Vite 8, TypeScript)   │
            │  SPA fallback rewrite for non-/api paths             │
            └─────────────────────────┬──────────────────────────┘
                                      │  /api/* rewritten to /api/index?__path=…
            ┌─────────────────────────▼──────────────────────────┐
            │  api/index.mjs — Vercel Function (Express 5 app)    │
            │  API function maxDuration 30 s, cached Mongo conn   │
            │  (no in-process timers in the serverless function)  │
            └─────────────────────────┬──────────────────────────┘
                                      │  Mongoose (cached across warm invocations)
            ┌─────────────────────────▼──────────────────────────┐
            │  MongoDB Atlas                                     │
            │  users, services, checkresults, incidents, alerts, │
            │  schedulerun ledger                                │
            └─────────────▲───────────────────────▲──────────────┘
                          │                       │
     private schedule/v1beta function        private schedule/v1beta function
     api/monitor.mjs (maxDuration 300 s)     api/alert-outbox.mjs (maxDuration 300 s)
     bounded monitoring tick                 bounded outbox drain
     atomic leases + expiry recovery         atomic lockId leases + idempotency
                          │                       │
                          ▼                       ▼
        SSRF-safe checker ──► HTTP/HTTPS targets    AgentMail API (https://api.agentmail.to/v0)

Local development (`npm run dev` / `npm run start`) keeps the same Express app and
runs the local in-process scheduler/outbox worker; no permanent Node process or
in-process timer is relied on in the Vercel deployment.
```

### Backend module boundaries

Each module owns its routes, controller, service (business logic), Mongoose model and Zod validators; shared middleware handles auth, CSRF, validation, rate limiting and error envelopes.

| Module | Responsibility |
| --- | --- |
| `auth` | Register, login, refresh rotation, logout, current user, JWT/cookie helpers, password change support |
| `users` | Profile update (name, email, alert preferences) and password change |
| `services` | Owner-scoped CRUD of monitored endpoints, URL policy, pause/resume, cascade delete |
| `monitoring` | SSRF policy, HTTP/HTTPS checker, check persistence, snapshot updates, incident orchestration, bounded scheduler tick |
| `incidents` | List/filter, detail, idempotent acknowledge, manual resolve, automatic resolve helpers |
| `analytics` | Overview, service breakdown and trend aggregations with UTC bucketing |
| `alerts` | Preference gating, persistent outbox, AgentMail transport with bounded retries and idempotency, branded HTML/text templates, delivery log, status and test alert |
| `health` | `/api/health` and `/api/v1/health` liveness probes with database state and honest schedule metadata |
| `serverless` | Vercel entry handlers, `/api/*` rewrite path restoration, cached DB connection bootstrap, schedule CloudEvent validation and idempotent execution ledger |

### Monitoring lifecycle

1. A service is created with a validated URL, interval, timeout and slow threshold. Enabled services are due immediately. A monitoring tick — the local scheduler or the private Vercel scheduled function — atomically leases due services, advances `nextCheckAt`, recovers expired leases, and defers work that would exceed its bounded time budget or per-tick service cap. On Vercel Hobby the schedule runs at most every 15 minutes with a 15-minute jitter window, so hosted checks are best-effort about every 15–30 minutes; shorter configured intervals are not honored in the hosted deployment.
2. Each probe opens a fresh connection, validates **every** DNS answer and every redirect target (max 3 hops) against the SSRF policy, reads only the status line and headers, and classifies the result: `up` (HTTP 200–399, fast), `degraded` (HTTP 200–399 but slower than the threshold), or `down` (anything else, with a safe message and stable `errorType`).
3. A `down` result opens a new incident or increments the existing active incident's `failureCount`; a passing result (`up` or `degraded`) auto-resolves the active incident. Scheduled completion is lease-fenced so a stale worker cannot write incidents after another invocation reclaimed the service.
4. Newly opened incidents and automatic recoveries persist one alert per incident/type in the persistent outbox and return without waiting for the email provider. Delivery is performed by the local background worker in development or by the private `api/alert-outbox.mjs` scheduled function on Vercel, using lease-fenced atomic claims and a deterministic `Idempotency-Key`. On Vercel Hobby that schedule can add up to about 45 minutes of delay. Outcomes are recorded honestly as `queued`, `accepted`, `failed` or `skipped` (never `delivered` without provider delivery evidence). Manual resolution never sends a recovery email.
5. The SPA reads all of this through typed API modules with TanStack Query caching, optimistic-free refresh/invalidate flows, and honest empty/error states.

For the full route-by-route contract see [`docs/api/api-reference.md`](docs/api/api-reference.md).

## Tech stack

| Layer | Technology |
| --- | --- |
| Client | React 19, TypeScript 5.9, Vite 8, Tailwind CSS 4, shadcn-style Radix components, React Router 7, TanStack Query 5, React Hook Form 7 + Zod 4, Recharts 3, Lucide, Motion, Sonner |
| Server | Node.js ≥ 22 (ESM), Express 5, TypeScript 5.9, Mongoose 9, MongoDB, Zod 4, JWT (`jsonwebtoken`), bcryptjs, Helmet, `express-rate-limit`, Pino, `ipaddr.js`, built-in `fetch` for AgentMail |
| Testing | Vitest 5, Supertest, React Testing Library + jsdom + user-event, MongoDB Memory Server, Playwright 1.66 (Chromium) |
| Tooling | npm workspaces, ESLint 10 (flat config, typescript-eslint), Prettier, `tsx`, `concurrently` |
| Deployment config | Vercel-only: root `vercel.json` (static SPA, `api/index.mjs` API function, private `schedule/v1beta` functions via `@vercel/schedules`); no Render configuration |

## Project structure

```text
CloudPulse/
├─ client/                     React SPA (Vite, Tailwind, feature folders, typed API services)
│  ├─ src/app/                 Router, route guards, theme provider
│  ├─ src/components/          UI primitives, layout shell, shared tables/badges/charts
│  ├─ src/features/            auth, overview, services, history, incidents, analytics, settings, errors
│  └─ src/services/            fetch wrapper (CSRF + single-flight refresh) and per-resource API modules
├─ server/                     Express API (feature modules, middleware, config, scripts)
│  ├─ src/modules/             auth, users, services, monitoring, incidents, analytics, alerts, health
│  ├─ src/serverless/          Vercel API/schedule handlers, rewrite restoration, schedule ledger model
│  ├─ src/middleware/          auth, csrf, validate, rateLimit, errorHandler
│  ├─ src/config/              env validation, Pino logger with redaction
│  ├─ src/scripts/seed.ts      Idempotent demo account seeder
│  └─ tests/                   unit + integration suites (Vitest)
├─ api/                        Vercel Functions: index.mjs (API), monitor.mjs, alert-outbox.mjs
├─ vercel.json                 Vercel build/output/functions/schedules/rewrites/headers
├─ e2e/                        Playwright journey spec
├─ scripts/
│  ├─ e2e-stack.mjs            Isolated E2E stack (in-memory MongoDB, API, preview, controllable target)
│  ├─ capture-screenshots.mjs  Reproducible README screenshot capture against the isolated stack
│  └─ verify-vercel-local.mjs  Non-linking local compatibility harness for the actual Vercel entry points
├─ screenshots/                Real screenshots captured from the running app
├─ docs/                       architecture, API reference, testing, security, deployment, Code0, status
├─ .env.example                Environment template (placeholders only)
└─ package.json                npm workspaces + root scripts
```

## Quick start

### Prerequisites

- Node.js **≥ 22** and npm (developed and verified on Node 26.13.0 / npm 11.20.0)
- A MongoDB database — MongoDB Atlas (free tier works) or a local MongoDB instance
- Optional for E2E: Playwright Chromium via `npm exec playwright install chromium`

### 1. Configure

```bash
cp .env.example .env
```

Fill in at least `MONGODB_URI`, `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (two different random secrets ≥ 32 characters). The API validates configuration at boot and refuses to start without them outside tests. The `.env` file is git-ignored; never commit real credentials.

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### 2. Install and run

```bash
npm install
npm run dev
```

- API: `http://localhost:5000` (`/api/health` for liveness)
- Web app: `http://localhost:5173` — Vite proxies `/api` to the API

Register an account in the UI, add a service such as `https://example.com`, and either wait for the local scheduler or press **Check now**. Local development uses the in-process scheduler/outbox worker; the Vercel API function does not start timers.

> Windows note: if PowerShell blocks `npm.ps1`, invoke `& "C:\Program Files\nodejs\npm.cmd" <script>`. npm 11 install scripts for `esbuild` and `mongodb-memory-server` are declared in root `package.json` `allowScripts`.

### 3. Optional: seed a demo account

```bash
npm run seed                                  # creates/updates demo@cloudpulse.dev, prints a one-time password
SEED_EMAIL=you@example.com SEED_PASSWORD='…' npm run seed
SEED_EXAMPLES=true npm run seed               # also adds example.com, wikipedia.org, httpbin.org/status/200
```

The seeder is idempotent: re-running updates the name/password, revokes existing sessions of that account, and never prints `MONGODB_URI` or secrets (an explicitly supplied `SEED_PASSWORD` is not echoed; a generated one is shown once). Example services are only added behind `SEED_EXAMPLES=true` and are skipped when a service with the same name already exists for that user. Never run seed scripts against production Atlas.

### 4. Production build locally

```bash
npm run build
npm run start                                 # local Node server from server/dist (with local scheduler)
```

The SPA build (`client/dist`) is static and served by Vercel in production; it expects the API under `/api/v1` (same-origin) unless `VITE_API_BASE_URL` is set at build time. For a non-linking check of the actual Vercel function entry points against an ephemeral MongoDB, run `npm run verify:vercel-local`.

## Environment variables

The complete annotated template lives in [`.env.example`](.env.example). Key settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` forces `COOKIE_SECURE=true`, hides stack traces and defaults `TRUST_PROXY_HOPS` to `1` |
| `PORT` | `5000` | Local Node API port; Vercel Functions do not need it |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Comma-separated exact browser origins allowed by CORS and the CSRF `Origin` check (set to the exact Vercel production origin) |
| `MONGODB_URI` | *(required outside tests)* | MongoDB/Atlas connection string |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | *(required, distinct, ≥ 32 chars)* | HS256 signing secrets for access/refresh tokens |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_DAYS` | `900` / `7` | Cookie token lifetimes |
| `COOKIE_SECURE` / `COOKIE_DOMAIN` | `false` (forced `true` in production) / empty | Cookie attributes; leave `COOKIE_DOMAIN` empty for host-only cookies |
| `TRUST_PROXY_HOPS` | `1` in production, `0` otherwise | Express `trust proxy` hops for real client IPs (1 for the single Vercel function proxy hop) |
| `AUTH_RATE_LIMIT_MAX` / `API_RATE_LIMIT_MAX` / `RATE_LIMIT_ENABLED` | `30` / `600` / `true` | 15-minute auth and API limits per IP |
| `MONITOR_ENABLED` / `MONITOR_TICK_MS` / `MONITOR_CONCURRENCY` | `true` / `5000` / `5` | Local scheduler toggle, scan interval and probe concurrency |
| `MONITOR_TICK_BUDGET_MS` / `MONITOR_LEASE_MS` / `MONITOR_MAX_SERVICES_PER_TICK` | `240000` / `120000` / `50` | Bounded tick wall-clock budget, service lease length and per-tick cap |
| `MONITOR_SCHEDULE_CRON` / `MONITOR_SCHEDULE_JITTER_MINUTES` | `*/15 * * * *` / `15` | Hosted schedule metadata surfaced by health/UI; must match `vercel.json` when changed |
| `ALERT_OUTBOX_CONCURRENCY` / `ALERT_OUTBOX_MAX_ALERTS_PER_TICK` / `ALERT_OUTBOX_TICK_BUDGET_MS` | `3` / `10` / `240000` | Bounded outbox drain concurrency, batch cap and wall-clock budget |
| `ALERT_OUTBOX_SCHEDULE_CRON` / `ALERT_OUTBOX_SCHEDULE_JITTER_MINUTES` | `*/30 * * * *` / `15` | Hosted outbox schedule metadata surfaced by alerts status/UI |
| `MONITOR_ALLOWED_INTERVALS` | `30,60,300,900,1800,3600` | Allowed check intervals (seconds); hosted Vercel Hobby schedules cannot honor intervals shorter than the ~15–30 min cadence |
| `CHECK_RETENTION_DAYS` | `30` | TTL retention for raw check results |
| `MONITOR_ALLOW_PRIVATE_TARGETS` | `false` | **Test-only escape hatch for loopback targets — never enable in production** |
| `AGENTMAIL_API_KEY` | blank | **Server-only secret.** AgentMail API key sent only in the `Authorization` header to `https://api.agentmail.to/v0`; blank means alerts are honestly recorded as `skipped`. Never use a `VITE_*` variable for secrets |
| `AGENTMAIL_INBOX_ID` | `cloudpulse@agentmail.to` | AgentMail inbox used as the sender |
| `ALERT_EMAIL_ENABLED` | `true` | Master email kill switch; when `false`, alerts are recorded as `skipped` without contacting AgentMail |
| `LOG_LEVEL` | `info` | Pino log level (`silent` in tests) |
| `VITE_API_BASE_URL` | `/api/v1` | Client build-time API base (keep relative `/api/v1` on Vercel so cookies stay first-party) |

## Available scripts

Run from the repository root.

| Script | Description |
| --- | --- |
| `npm run dev` | Starts API (`tsx watch`) and web app (Vite) concurrently |
| `npm run build` | Builds `server/dist` (tsc) and `client/dist` (tsc + Vite) |
| `npm run start` | Runs the built local Node API (`node server/dist/server.js`) |
| `npm run typecheck` | `tsc --noEmit` for server and client |
| `npm run lint` | ESLint 10 over server, client, scripts, e2e and config files |
| `npm run format` | Prettier write |
| `npm test` | `test:server` then `test:client` |
| `npm run test:server` | Server Vitest suites (unit + integration on in-memory MongoDB) |
| `npm run test:client` | Client Vitest + React Testing Library suites |
| `npm run test:e2e` | Builds both workspaces, then runs Playwright against the isolated E2E stack |
| `npm run verify:vercel-local` | Builds the server and runs the non-linking local compatibility harness against the actual `api/*.mjs` entry points and ephemeral MongoDB |
| `npm run seed` | Seeds a demo account (see above) |
| `npm run screenshots` | Captures `screenshots/*.png` from the running app on the isolated demo stack |

## Testing and quality

Latest full validation - 2026-12-19 (Stage 14D Production verification and final client fixes):

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 17 files, 215 tests |
| `npm run test:client` | ✅ 16 files, 80 tests |
| `npm run build` | ✅ server `tsc` + client Vite build |
| `npm run test:e2e` | ✅ 2 Playwright tests (Chromium) |
| `npm run verify:vercel-local` | ✅ 28/28 entry-point compatibility checks |
| Production live API (`https://cloudpulse-gilt.vercel.app`) | ✅ 103/103 checks |
| Production live browser (desktop/tablet/mobile) | ✅ 34/34 checks |
| `npm audit --omit=dev` | ✅ 0 vulnerabilities |

- **Server (215 tests / 17 files):** unit tests for the SSRF policy, checker (real loopback server + nock), incident index races, rate limiters, AgentMail sender/transport boundary (mocked provider success, skip states, invalid recipient, unauthorized/forbidden, rate limits, send limits, outage/5xx retries, timeout/network retries, idempotency header, no credential/raw-error leakage), Pino redaction and Vercel Preview origin trust (`VERCEL_URL`/`VERCEL_BRANCH_URL` accepted only when `VERCEL_ENV=preview`, configured origins preserved, malformed system origins ignored); integration tests against the real Express app and Mongoose models for health, auth, users, services, monitoring, incidents, analytics, alerts (outbox queuing, background acceptance, resume/lease reclamation, duplicate prevention, service down/recovery, manual test outcomes, delivery status never fabricated as `delivered`) and security; plus `serverless.test.ts` (21 tests) covering Vercel API rewrite path restoration and traversal rejection, same-origin auth/cookies/CSRF, schedule metadata, database failure 503 vs honest health, cached Mongo single-flight/retry, invalid CloudEvent 400, scheduled monitoring/outbox handlers, duplicate and concurrent duplicate executionId, failed run ledger, concurrent monitoring claims, lease expiry/recovery, stale-worker discard, budget/max-service deferral, outbox concurrent claims/idempotency, stale sender fencing, interrupted lease recovery, budget deferral and failed status honesty. The suite includes the Stage 12 login-path refresh-replay and active-session-cap regression tests.
- **Client (80 tests / 16 files):** every page, route guards/path safety, error boundary and 404, auth context (including logout-active-query reset and pre-logout cancellation/abort regressions), the API client (CSRF bootstrap, single-flight refresh, structured errors, active-request abort on session revocation), UI primitives, responsive single-column grid fixes, and the Alert settings page with AgentMail readiness, test-email outcomes, honest `queued`/`accepted`/`delivered`/`skipped`/`failed` status badges and hosted-schedule notices.
- **E2E (2 Playwright tests):** full journey — register, add a service, check a real local target, open/acknowledge/resolve/reopen incidents, review history and analytics, verify the honest `skipped` test-alert state without an AgentMail key, sign out/in, session refresh after clearing `cp_access`, 404 handling and unauthenticated deep-link protection — against a built API + built SPA + in-memory MongoDB + controllable target (`scripts/e2e-stack.mjs`). No Atlas, real AgentMail key or developer `.env` is used.
- **Vercel entry-point compatibility (28/28):** `scripts/verify-vercel-local.mjs` imports the real `api/index.mjs`, `api/monitor.mjs` and `api/alert-outbox.mjs` handlers, simulates the `vercel.json` rewrite against an ephemeral MongoDB, checks that `installCommand` includes devDependencies (`npm ci --include=dev`, needed because Preview sets `NODE_ENV=production`) and automatic Git deployments remain disabled (`git.deploymentEnabled: false`), and verifies health/schedule metadata, CORS/CSRF/cookies, nested CRUD/query, CloudEvent rejection/acceptance, duplicate executionId, concurrent claim exactly once, outbox skip/idempotency, rate limiting and JSON 404 envelopes. It does not use the Vercel CLI, read `.env`, link/create a project, or deploy anything.

Details, per-file coverage and the bugs caught while building the E2E stack are in [`docs/testing/testing-strategy.md`](docs/testing/testing-strategy.md). Local Stage 14A production-like evidence, Stage 14B compatibility results, the earlier Stage 14C Preview blocker and the Stage 14D Production live verification results are in [`docs/testing/local-production-validation.md`](docs/testing/local-production-validation.md).

## AI-assisted engineering activities

Five structured activities were carried out against this repository with **OpenCode** (AI coding agent): an architecture review, a monitoring execution trace, a backend code review, a real bug investigation with fix and regression tests, and a test gap analysis. They are documented in [`docs/engineering/`](docs/engineering/README.md):

- [01 — Architecture review](docs/engineering/01-architecture-review.md)
- [02 — Monitoring execution trace](docs/engineering/02-monitoring-execution-trace.md)
- [03 — Backend code review](docs/engineering/03-backend-code-review.md)
- [04 — Bug investigation & fix](docs/engineering/04-bug-investigation.md) — confirmed and fixed a real login refresh-session defect (`addSession()` stored duplicate session `jti` entries, so a consumed login refresh token could be replayed once with HTTP 200 instead of 401 `REFRESH_INVALID`); added two regression tests (server suite 178 → 180 tests). Fix commit: `55b3745`.
- [05 — Test gap analysis](docs/engineering/05-test-gap-analysis.md)

**Tool attribution:** OpenCode was the AI coding agent used for these five activities and their findings, fix and reports. **Code0 was not used** to produce them, and no Code0 output is claimed. The separate [`docs/code0/`](docs/code0/README.md) folder contains prepared-but-not-executed Code0 playbooks and independently produced reference material.

## Deployment

Deployment architecture, Vercel Hobby limits, the manual project-creation gate and the step-by-step runbook are in [`docs/deployment/deployment-guide.md`](docs/deployment/deployment-guide.md).

- **Vercel-only architecture** — root [`vercel.json`](vercel.json) builds the server and SPA, serves `client/dist`, routes `/api/*` to [`api/index.mjs`](api/index.mjs) (the same Express app on the same origin), and declares two private scheduled functions with the `schedule/v1beta` trigger:
  - [`api/monitor.mjs`](api/monitor.mjs) — `cloudpulse-monitor`, cron `*/15 * * * *` UTC, 15-minute jitter, maxDuration 300 s. On Hobby this is best-effort monitoring roughly every 15–30 minutes; shorter service intervals are not honored.
  - [`api/alert-outbox.mjs`](api/alert-outbox.mjs) — `cloudpulse-alert-outbox`, cron `*/30 * * * *` UTC, 15-minute jitter, maxDuration 300 s. This can add up to about 45 minutes of alert delivery delay on Hobby.
  - Both scheduled functions are private to Vercel Schedules (no public URL, no `CRON_SECRET`), validate CloudEvent requests through `@vercel/schedules`, record each `(schedule, executionId)` once in a TTL ledger, and rely on MongoDB atomic leases/expiry recovery and deterministic idempotency keys to prevent duplicate checks or duplicate sends.
- **Serverless compatibility** — `api/index.mjs` uses a cached MongoDB connection with failure reset and no in-process timers; `server/src/serverless/` restores rewritten `/api/*` paths before Express and keeps the existing auth/CSRF/rate-limit/SSRF/incident/outbox semantics. The legacy Render Blueprint and client-level Vercel rewrite placeholder were removed.
- **Stage 14C/14D Production status (configured and live-verified)** - with explicit user approval during Stage 14C the `cloudpulse` project was created and linked under team `blankusers-projects` (GitHub `ToTheBlankWorld/CloudPulse`, root `./`, framework `vite`, Node 22.x), and during Stage 14D Production was configured and released. Both Preview and Production have 30 project environment variables (4 sensitive each: `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AGENTMAIL_API_KEY`; 0 `VITE_*` entries). Database isolation is enforced: local `.env` uses `cloudpulse`, Preview uses `cloudpulse_preview` and Production uses the dedicated `cloudpulse_production`; Production has fresh Production-only JWT secrets, `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=1`, `MONITOR_ALLOW_PRIVATE_TARGETS=false`, rate limits enabled, and AgentMail configured (`AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true`). `CLIENT_ORIGIN` on Production is exactly `https://cloudpulse-gilt.vercel.app,https://cloudpulse-blankusers-projects.vercel.app`. Latest Production deployment `dpl_AGFG3gbpkzc6R4YCqphtH7Jtowqu` (commit `1030424`, READY) is served at `https://cloudpulse-oerx5iahe-blankusers-projects.vercel.app` with aliases `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app`. Deployment Protection remains enabled (`ssoProtection.deploymentType = "all_except_custom_domains"`, project `protectionBypass` count 0) and the Production alias was verified directly without a bypass. Automatic Git deployments remain disabled in `vercel.json` (`git.deploymentEnabled: false`). Production and Preview static schedules are active; a real Production `cloudpulse-monitor` dispatch was observed in function logs (scheduled 04:00 UTC window executed 04:11 UTC, 29 services claimed/completed, 0 failed). The Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains at commit `4670d12` with its earlier 20/22 DB-independent checks; DB-backed Preview verification was not separately re-run after Atlas connectivity recovered because live verification was performed against Production.
- **Local verification** - Stage 14D fixes passed `typecheck`, `lint`, server 215 tests (17 files), client 80 tests (16 files), `build`, 2/2 Playwright E2E, `verify:vercel-local` 28/28, and `npm audit --omit=dev` 0 vulnerabilities. Stage 14A verified genuine AgentMail sends and inbox content locally against isolated `cloudpulse_local_test`. `vercel dev --local` could not run on this Windows host because the Vercel CLI cache requires symlink creation (`EPERM`); this is documented in the deployment guide and local validation report.
- **Production live verification (Stage 14D, 2026-12-19)** - after fixing mobile auto-track overflow (`c038fad`) and the logout in-flight request/refetch race (`1030424`), live API verification against `https://cloudpulse-gilt.vercel.app` passed **103/103** checks (health/database connected, schedule metadata, Helmet/no `X-Powered-By`, CSRF/cookies/CORS/origin enforcement, registration/login/refresh rotation/replay rejection/logout, password change revocations, profile/alert preferences, 11 SSRF/URL-policy blocks, ownership isolation, service CRUD/pause/resume, live manual checks, incident open/dedupe/auto-resolve/manual-resolve, analytics exact math and UTC trends, alert honesty, AgentMail test accepted and verified in the inbox through the official API, and manual-check rate-limit `429`). Live browser verification passed **34/34** checks across desktop 1366x900, tablet 820x1180 and mobile 390x844: sign-up/sign-in/sign-out, keyboard skip link, add services via UI, Check now up/down, nested-route refresh, incident acknowledgement, History, Analytics, Alert settings AgentMail readiness + test email accepted/delivery log, profile edit persistence, populated Overview, drawer navigation, no horizontal overflow, zero unexpected console/page errors, zero failed same-origin requests and zero unexpected 4xx/5xx responses (only whitelisted signed-out `/auth/me` and `/auth/refresh` 401s). Evidence is recorded in `docs/testing/local-production-validation.md`.
- **Hobby plan limits checked** — Schedules Beta requires Schedules to be enabled for the team; minimum schedule interval is 15 minutes, jitter is always 15 minutes, up to 100 schedules and 5,000 runs per billing period; function maxDuration defaults/max are 300 s with 2 GB / 1 vCPU; when the schedule run limit is exceeded, scheduled/manual runs are blocked until the next billing period. Re-check current Vercel limits before deploying.

## Security highlights

- Passwords hashed with bcrypt (cost 10); access/refresh JWTs are HS256 with issuer/audience checks and session versioning.
- Tokens live only in `HttpOnly` cookies; CSRF uses a double-submit token plus exact `Origin` allowlist; CORS is allowlisted with credentials.
- Rate limiting on `/api/v1`, authentication endpoints, manual checks and test alerts; Helmet security headers; 100 KB JSON limit; strict Zod objects; generic production errors.
- SSRF-safe monitoring: scheme/credential checks, blocked hostnames, globally-routable-unicast IP validation at URL time **and** at DNS lookup time, redirect re-validation (max 3 hops), and no response bodies downloaded.
- Pino redacts cookies, `Authorization`, CSRF headers, passwords, tokens, `AGENTMAIL_API_KEY` and other API keys; the AgentMail key is sent only in the `Authorization` header to the fixed official endpoint, never logged, returned by the API, rendered in the SPA, or committed. All secrets are server-side Vercel environment variables — never `VITE_*` variables. `.env` and `atlas-credentials.env` are git-ignored and `.env.example` contains placeholders only.
- Scheduled functions have no public URL and require a valid Vercel Schedules CloudEvent; schedule execution is idempotent per `executionId`, and monitoring/outbox claims are lease-fenced (stale workers cannot write results or send duplicates).
- Residual risks (no email verification/password reset, per-instance in-memory rate-limit store, Hobby schedule best-effort cadence/jitter and run limits, actual alert-outbox schedule dispatch not yet observed, Preview not separately re-verified with DB after Atlas connectivity recovered, Production test data not yet cleaned up, Atlas development user still `atlasAdmin` with network access `0.0.0.0/0`, `delivered` webhook not implemented) are listed honestly in [`docs/security/security-review.md`](docs/security/security-review.md).

## Code0 (CodeZero) assessment activities

The five assessment activities are prepared in [`docs/code0/`](docs/code0/README.md): exact Code0 playbooks, prompts, capability mapping, an evidence folder convention, and independently produced reference work (clearly labelled **not Code0 output**).

**Honest status:** the five activities have **not** been executed inside Code0. This project was built from a headless terminal session that cannot operate the VS Code GUI or sign in to Frigga/OpenRouter; no Code0 chats, plans, specialist reviews, or runs are claimed. A person at the keyboard in VS Code can follow the playbooks and drop genuine evidence into `docs/code0/evidence/`.

## Known limitations

- **Preview not separately re-verified after Atlas recovered:** the `cloudpulse` Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains on deployment `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) with its earlier 20/22 DB-independent checks. Live DB-backed API/browser verification was run against Production (`cloudpulse_production`) after Atlas connection issues were resolved; the Preview was not re-run separately and does not include the two final client fixes in `c038fad`/`1030424`. Production is configured and live-verified; see the earlier Deployment section for the verified Production environment and checks.
- **Production schedule dispatch:** Production static schedules `cloudpulse-monitor` (`*/15 * * * *`) and `cloudpulse-alert-outbox` (`*/30 * * * *`) are active. A real `cloudpulse-monitor` dispatch was observed in Vercel function logs (scheduled 04:00 UTC window executed 04:11 UTC, 29 services claimed/completed, 0 failed), and endpoint authorization/CloudEvent handling is covered by tests. Actual `cloudpulse-alert-outbox` scheduled dispatch has not yet been observed in logs; outbox idempotency/lease behavior is covered by integration and local compatibility tests. Production currently contains test users/services/checks/incidents/alerts created during Stage 14C/14D verification (cleanup pending).
- **Hosted schedule cadence on Vercel Hobby:** `cloudpulse-monitor` runs at most every 15 minutes with a 15-minute jitter window (~15–30 min best effort), and `cloudpulse-alert-outbox` runs every 30 minutes with up to 15 minutes jitter (up to ~45 min delivery delay). Shorter service intervals offered by the UI are not honored in the hosted deployment; health/alerts metadata and UI notices state this honestly. Schedules are in Beta and deployment fails unless Schedules is enabled for the team.
- **`vercel dev --local` not runnable on this Windows host:** the Vercel CLI cache symlink step failed with `EPERM` (no symlink privilege). The actual `api/*.mjs` handlers were exercised by `npm run verify:vercel-local` against an ephemeral MongoDB instead; deployed Production static/rewrite/API/browser flows were verified live in Stage 14D.
- **Email delivery:** genuine AgentMail API sends and inbox content were verified locally in Stage 14A against isolated `cloudpulse_local_test`. In Stage 14D Production-scoped AgentMail variables are configured in Vercel; a live test email sent from Production was accepted by AgentMail and independently verified in the `cloudpulse@agentmail.to` inbox through the official API, with the delivery-log row persisted as `accepted`. Incident down/recovery alerts from Production are persisted honestly as `queued` and their dedupe/status semantics passed the live API suite, but actual scheduled outbox dispatch on Vercel has not yet been observed. `delivered` is reserved for future AgentMail `message.delivered` webhook evidence and is never set from a send response. Legacy alerts stored before this integration with the old `sent` status are not migrated to `accepted`.
- **Rate limiting and in-process state:** limiters use an in-memory store; in serverless they are per function instance/cold start and not shared across concurrent isolates. A multi-instance/shared rate-limit store would need external state (e.g. Redis or edge/WAF limits).
- **Outbox and monitoring in serverless:** database leases, executionId idempotency and deterministic AgentMail idempotency keys prevent duplicate checks/sends across concurrent or retried invocations, but the system is designed for Hobby-scale workloads and has not been load-tested on Vercel.
- No password reset, email verification or step-up authentication for email changes.
- Automated browser tests run on Chromium only; responsive layout is covered by component/CSS inspection, not a mobile E2E project.
- The screenshots capture the isolated demo stack (ephemeral in-memory database, local demo target plus two public endpoints), not Atlas.

## Documentation

- [API reference](docs/api/api-reference.md) — endpoints, validation, DTOs, auth/CSRF flow, rate limits, error codes
- [Architecture](docs/architecture/initial-architecture.md) — repository audit, target architecture, data model, key decisions
- [AI-assisted engineering activities](docs/engineering/README.md) — OpenCode architecture review, monitoring trace, backend review, real bug investigation/fix, test gap analysis
- [Execution status](docs/development/EXECUTION_STATUS.md) — stage-by-stage record with commits and verification
- [Testing strategy](docs/testing/testing-strategy.md) — test pyramid, per-file coverage, E2E stack, latest verified run
- [Local production validation](docs/testing/local-production-validation.md) - Stage 14A local Atlas/AgentMail evidence, Stage 14B Vercel compatibility results, Stage 14C Preview verification history and Stage 14D Production live verification (API 103/103, browser 34/34)
- [Security review](docs/security/security-review.md) — trust boundaries, controls, fixes, residual risks
- [Deployment guide](docs/deployment/deployment-guide.md) — Vercel-only topology, schedules/limits, manual project-creation gate, runbook, verification
- [Code0 assessment activities](docs/code0/README.md) — playbooks, reference work, and evidence conventions
