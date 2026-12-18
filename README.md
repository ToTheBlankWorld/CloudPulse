# CloudPulse

**CloudPulse** is a cloud and service monitoring dashboard built as a MERN modular monolith. It registers HTTP/HTTPS endpoints, probes them on a real background schedule from the Node.js API process, records every result in MongoDB, opens and resolves incidents automatically, delivers honest email alerts through AgentMail with a persistent outbox, and presents availability and response-time analytics in a dark-first operations console.

The repository contains a complete, tested, documented application: React + TypeScript SPA, Express 5 + TypeScript API, MongoDB/Mongoose data layer, an SSRF-safe HTTP monitoring engine, 268 automated tests (191 server, 77 client) plus 2 Playwright end-to-end tests, deployment configuration for Render + Vercel, and the assessment documentation.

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

- **Real monitoring engine** — in-process scheduler, non-pooled HTTP/HTTPS probes with a hard timeout, DNS and redirect re-validation against an SSRF policy, bounded concurrency, atomic due-service claiming, durable check history with TTL retention, and a manual **Check now** action.
- **Incidents lifecycle** — automatic open on `down`, dedupe via a partial unique index (one active incident per service), failure counting, acknowledgement, manual resolve, auto-resolve on recovery with computed duration, and ownership-scoped APIs.
- **Analytics** — overview, per-service breakdown and hourly/daily UTC trend buckets computed from real MongoDB aggregations; availability counts `up + degraded` as reachable, average response time is over reachable checks only, and empty data is reported as `null`/empty rather than invented.
- **AgentMail alerting with honest delivery states** — per-user alert preferences, AgentMail delivery through the documented API (`cloudpulse@agentmail.to` inbox, API key only on the server), a persistent outbox with background retries and idempotency keys, dedupe per incident/type, a delivery log, a test-email action, and explicit `queued` / `accepted` / `delivered` / `failed` / `skipped` outcomes. `accepted` means AgentMail accepted the message for sending — **not** that it reached the inbox; `delivered` is reserved for future provider webhook delivery evidence and is never inferred from a send response. Without an API key the UI says **Not configured** and every send is recorded as `skipped` with the reason.
- **Cookie-based authentication** — short-lived JWT access cookie (`HttpOnly`, `SameSite=Lax`), rotating refresh cookie (`HttpOnly`, `SameSite=Strict`, path-scoped), CSRF double-submit token + `Origin` allowlist, bcrypt hashing, per-user session versioning, session cap, and single-flight refresh in the SPA.
- **Complete operations UI** — Overview, Services, Service detail, History, Incidents, Analytics, Alert settings, User settings, Login/Register, Not Found and Error pages, lazy-loaded routes, skeleton/error/empty states, dark and light themes, restrained teal accent, keyboard-accessible dialogs and menus.
- **Hardening and safe errors** — Helmet headers, CORS allowlist, 100 KB JSON limit, rate limits (API, auth, manual checks, test alerts), strict Zod objects rejecting mass assignment, owner-scoped 404s, and a structured error envelope with no stack traces in production.
- **Tested at every layer** — unit, integration (real Express app + Mongoose on an ephemeral MongoDB), component/unit (RTL), and Playwright E2E against an isolated stack that never uses Atlas, real AgentMail credentials or real secrets.

## Architecture

```text
                                   Browser
                                      │
            ┌─────────────────────────┴──────────────────────────┐
            │  React 19 SPA (Vite 8, TypeScript, Tailwind CSS 4)  │
            │  React Router · TanStack Query · RHF + Zod · Recharts│
            └─────────────────────────┬──────────────────────────┘
                                      │  /api/v1  (JSON, HttpOnly cookies + x-csrf-token)
            ┌─────────────────────────▼──────────────────────────┐
            │  Express 5 API (Node.js, TypeScript, ESM)           │
            │  helmet · cors · cookie-parser · pino · rate limits │
            │                                                     │
            │  modules: auth · users · services · monitoring       │
            │           incidents · analytics · alerts · health   │
            │                                                     │
            │  in-process scheduler ──► SSRF-safe checker ──► HTTP/HTTPS targets
            │  alert outbox ──► AgentMail API (https://api.agentmail.to/v0)  │
            └─────────────────────────┬──────────────────────────┘
                                      │ Mongoose
                            ┌─────────▼─────────┐
                            │  MongoDB (Atlas)  │
                            │  users, services, │
                            │  checkresults,    │
                            │  incidents, alerts│
                            └───────────────────┘
```

### Backend module boundaries

Each module owns its routes, controller, service (business logic), Mongoose model and Zod validators; shared middleware handles auth, CSRF, validation, rate limiting and error envelopes.

| Module | Responsibility |
| --- | --- |
| `auth` | Register, login, refresh rotation, logout, current user, JWT/cookie helpers, password change support |
| `users` | Profile update (name, email, alert preferences) and password change |
| `services` | Owner-scoped CRUD of monitored endpoints, URL policy, pause/resume, cascade delete |
| `monitoring` | SSRF policy, HTTP/HTTPS checker, check persistence, snapshot updates, incident orchestration, scheduler |
| `incidents` | List/filter, detail, idempotent acknowledge, manual resolve, automatic resolve helpers |
| `analytics` | Overview, service breakdown and trend aggregations with UTC bucketing |
| `alerts` | Preference gating, persistent outbox, AgentMail transport with bounded retries and idempotency, branded HTML/text templates, delivery log, status and test alert |
| `health` | `/api/health` and `/api/v1/health` liveness probes with database state |

### Monitoring lifecycle

1. A service is created with a validated URL, interval, timeout and slow threshold. Enabled services are due immediately; the scheduler claims due services atomically and advances `nextCheckAt`.
2. Each probe opens a fresh connection, validates **every** DNS answer and every redirect target (max 3 hops) against the SSRF policy, reads only the status line and headers, and classifies the result: `up` (HTTP 200–399, fast), `degraded` (HTTP 200–399 but slower than the threshold), or `down` (anything else, with a safe message and stable `errorType`).
3. A `down` result opens a new incident or increments the existing active incident's `failureCount`; a passing result (`up` or `degraded`) auto-resolves the active incident.
4. Newly opened incidents and automatic recoveries persist one alert per incident/type in the persistent outbox and return without waiting for the email provider. A background worker delivers it through AgentMail with a timeout, bounded exponential-backoff retries and a deterministic `Idempotency-Key`; outcomes are recorded honestly as `queued`, `accepted`, `failed` or `skipped` (never `delivered` without provider delivery evidence). Manual resolution never sends a recovery email.
5. The SPA reads all of this through typed API modules with TanStack Query caching, optimistic-free refresh/invalidate flows, and honest empty/error states.

For the full route-by-route contract see [`docs/api/api-reference.md`](docs/api/api-reference.md).

## Tech stack

| Layer | Technology |
| --- | --- |
| Client | React 19, TypeScript 5.9, Vite 8, Tailwind CSS 4, shadcn-style Radix components, React Router 7, TanStack Query 5, React Hook Form 7 + Zod 4, Recharts 3, Lucide, Motion, Sonner |
| Server | Node.js ≥ 22 (ESM), Express 5, TypeScript 5.9, Mongoose 9, MongoDB, Zod 4, JWT (`jsonwebtoken`), bcryptjs, Helmet, `express-rate-limit`, Pino, `ipaddr.js`, built-in `fetch` for AgentMail |
| Testing | Vitest 5, Supertest, React Testing Library + jsdom + user-event, MongoDB Memory Server, Playwright 1.66 (Chromium) |
| Tooling | npm workspaces, ESLint 10 (flat config, typescript-eslint), Prettier, `tsx`, `concurrently` |
| Deployment config | Render Blueprint (`render.yaml`), Vercel static SPA + `/api/*` rewrite (`client/vercel.json`) |

## Project structure

```text
CloudPulse/
├─ client/                     React SPA (Vite, Tailwind, feature folders, typed API services)
│  ├─ src/app/                 Router, route guards, theme provider
│  ├─ src/components/          UI primitives, layout shell, shared tables/badges/charts
│  ├─ src/features/            auth, overview, services, history, incidents, analytics, settings, errors
│  ├─ src/services/            fetch wrapper (CSRF + single-flight refresh) and per-resource API modules
│  └─ vercel.json              Vercel rewrite/SPA/header configuration
├─ server/                     Express API (feature modules, middleware, config, scripts)
│  ├─ src/modules/             auth, users, services, monitoring, incidents, analytics, alerts, health
│  ├─ src/middleware/          auth, csrf, validate, rateLimit, errorHandler
│  ├─ src/config/              env validation, Pino logger with redaction
│  ├─ src/scripts/seed.ts      Idempotent demo account seeder
│  └─ tests/                   unit + integration suites (Vitest)
├─ e2e/                        Playwright journey spec
├─ scripts/
│  ├─ e2e-stack.mjs            Isolated E2E stack (in-memory MongoDB, API, preview, controllable target)
│  └─ capture-screenshots.mjs  Reproducible README screenshot capture against the isolated stack
├─ screenshots/                Real screenshots captured from the running app
├─ docs/                       architecture, API reference, testing, security, deployment, Code0, status
├─ render.yaml                 Render Blueprint for the API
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

Register an account in the UI, add a service such as `https://example.com`, and either wait for the scheduler or press **Check now**.

> Windows note: if PowerShell blocks `npm.ps1`, invoke `& "C:\Program Files\nodejs\npm.cmd" <script>`. npm 11 install scripts for `esbuild` and `mongodb-memory-server` are declared in root `package.json` `allowScripts`.

### 3. Optional: seed a demo account

```bash
npm run seed                                  # creates/updates demo@cloudpulse.dev, prints a one-time password
SEED_EMAIL=you@example.com SEED_PASSWORD='…' npm run seed
SEED_EXAMPLES=true npm run seed               # also adds example.com, wikipedia.org, httpbin.org/status/200
```

The seeder is idempotent: re-running updates the name/password, revokes existing sessions of that account, and never prints `MONGODB_URI` or secrets (an explicitly supplied `SEED_PASSWORD` is not echoed; a generated one is shown once). Example services are only added behind `SEED_EXAMPLES=true` and are skipped when a service with the same name already exists for that user.

### 4. Production build locally

```bash
npm run build
npm run start                                 # serves the built API from server/dist
```

The SPA build (`client/dist`) is static and can be served by any static host; it expects the API under `/api/v1` (same-origin) unless `VITE_API_BASE_URL` is set at build time.

## Environment variables

The complete annotated template lives in [`.env.example`](.env.example). Key settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` forces `COOKIE_SECURE=true`, hides stack traces and defaults `TRUST_PROXY_HOPS` to `1` |
| `PORT` | `5000` | API port (`PORT` is injected by Render in production) |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Comma-separated exact browser origins allowed by CORS and the CSRF `Origin` check |
| `MONGODB_URI` | *(required outside tests)* | MongoDB/Atlas connection string |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | *(required, distinct, ≥ 32 chars)* | HS256 signing secrets for access/refresh tokens |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_DAYS` | `900` / `7` | Cookie token lifetimes |
| `COOKIE_SECURE` / `COOKIE_DOMAIN` | `false` (forced `true` in production) / empty | Cookie attributes; leave `COOKIE_DOMAIN` empty for host-only cookies |
| `TRUST_PROXY_HOPS` | `1` in production, `0` otherwise | Express `trust proxy` hops for real client IPs |
| `AUTH_RATE_LIMIT_MAX` / `API_RATE_LIMIT_MAX` / `RATE_LIMIT_ENABLED` | `30` / `600` / `true` | 15-minute auth and API limits per IP |
| `MONITOR_ENABLED` / `MONITOR_TICK_MS` / `MONITOR_CONCURRENCY` | `true` / `5000` / `5` | Background scheduler toggle, scan interval and probe concurrency |
| `MONITOR_ALLOWED_INTERVALS` | `30,60,300,900,1800,3600` | Allowed check intervals (seconds) |
| `CHECK_RETENTION_DAYS` | `30` | TTL retention for raw check results |
| `MONITOR_ALLOW_PRIVATE_TARGETS` | `false` | **Test-only escape hatch for loopback targets — never enable in production** |
| `AGENTMAIL_API_KEY` | blank | **Server-only secret.** AgentMail API key sent only in the `Authorization` header to `https://api.agentmail.to/v0`; blank means alerts are honestly recorded as `skipped` |
| `AGENTMAIL_INBOX_ID` | `cloudpulse@agentmail.to` | AgentMail inbox used as the sender |
| `ALERT_EMAIL_ENABLED` | `true` | Master email kill switch; when `false`, alerts are recorded as `skipped` without contacting AgentMail |
| `LOG_LEVEL` | `info` | Pino log level (`silent` in tests) |
| `VITE_API_BASE_URL` | `/api/v1` | Client build-time API base |

## Available scripts

Run from the repository root.

| Script | Description |
| --- | --- |
| `npm run dev` | Starts API (`tsx watch`) and web app (Vite) concurrently |
| `npm run build` | Builds `server/dist` (tsc) and `client/dist` (tsc + Vite) |
| `npm run start` | Runs the built API (`node server/dist/server.js`) |
| `npm run typecheck` | `tsc --noEmit` for server and client |
| `npm run lint` | ESLint 10 over server, client, scripts, e2e and config files |
| `npm run format` | Prettier write |
| `npm test` | `test:server` then `test:client` |
| `npm run test:server` | Server Vitest suites (unit + integration on in-memory MongoDB) |
| `npm run test:client` | Client Vitest + React Testing Library suites |
| `npm run test:e2e` | Builds both workspaces, then runs Playwright against the isolated E2E stack |
| `npm run seed` | Seeds a demo account (see above) |
| `npm run screenshots` | Captures `screenshots/*.png` from the running app on the isolated demo stack |

## Testing and quality

Latest full validation — 2026-12-18 (AgentMail production email integration):

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 15 files, 191 tests |
| `npm run test:client` | ✅ 16 files, 77 tests |
| `npm run build` | ✅ server `tsc` + client Vite build |
| `npm run test:e2e` | ✅ 2 Playwright tests (Chromium) |
| `npm audit` | ✅ 0 vulnerabilities |

- **Server (191 tests / 15 files):** unit tests for the SSRF policy, checker (real loopback server + nock), incident index races, rate limiters, AgentMail sender/transport boundary (mocked provider success, skip states, invalid recipient, unauthorized/forbidden, rate limits, send limits, outage/5xx retries, timeout/network retries, idempotency header, no credential/raw-error leakage) and Pino redaction; integration tests against the real Express app and Mongoose models for health, auth, users, services, monitoring, incidents, analytics, alerts (outbox queuing, background acceptance, resume/lease reclamation, duplicate prevention, service down/recovery, manual test outcomes, delivery status never fabricated as `delivered`) and security. The suite includes the Stage 12 login-path refresh-replay and active-session-cap regression tests.
- **Client (77 tests / 16 files):** every page, route guards/path safety, error boundary and 404, auth context, the API client (CSRF bootstrap, single-flight refresh, structured errors), UI primitives, and the Alert settings page with AgentMail readiness, test-email outcomes and honest `queued`/`accepted`/`delivered`/`skipped`/`failed` status badges.
- **E2E (2 Playwright tests):** full journey — register, add a service, check a real local target, open/acknowledge/resolve/reopen incidents, review history and analytics, verify the honest `skipped` test-alert state without an AgentMail key, sign out/in, session refresh after clearing `cp_access`, 404 handling and unauthenticated deep-link protection — against a built API + built SPA + in-memory MongoDB + controllable target (`scripts/e2e-stack.mjs`). No Atlas, real AgentMail key or developer `.env` is used.

Details, per-file coverage and the bugs caught while building the E2E stack are in [`docs/testing/testing-strategy.md`](docs/testing/testing-strategy.md).

## AI-assisted engineering activities

Five structured activities were carried out against this repository with **OpenCode** (AI coding agent): an architecture review, a monitoring execution trace, a backend code review, a real bug investigation with fix and regression tests, and a test gap analysis. They are documented in [`docs/engineering/`](docs/engineering/README.md):

- [01 — Architecture review](docs/engineering/01-architecture-review.md)
- [02 — Monitoring execution trace](docs/engineering/02-monitoring-execution-trace.md)
- [03 — Backend code review](docs/engineering/03-backend-code-review.md)
- [04 — Bug investigation & fix](docs/engineering/04-bug-investigation.md) — confirmed and fixed a real login refresh-session defect (`addSession()` stored duplicate session `jti` entries, so a consumed login refresh token could be replayed once with HTTP 200 instead of 401 `REFRESH_INVALID`); added two regression tests (server suite 178 → 180 tests). Fix commit: `55b3745`.
- [05 — Test gap analysis](docs/engineering/05-test-gap-analysis.md)

**Tool attribution:** OpenCode was the AI coding agent used for these five activities and their findings, fix and reports. **Code0 was not used** to produce them, and no Code0 output is claimed. The separate [`docs/code0/`](docs/code0/README.md) folder contains prepared-but-not-executed Code0 playbooks and independently produced reference material.

## Deployment

Deployment configuration and the step-by-step runbook are in [`docs/deployment/deployment-guide.md`](docs/deployment/deployment-guide.md).

- **API on Render** — [`render.yaml`](render.yaml) Blueprint (`cloudpulse-api`, Node 22, health check `/api/health`, generated JWT secrets, secret prompts for `MONGODB_URI`, `CLIENT_ORIGIN`, `AGENTMAIL_API_KEY`, `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `TRUST_PROXY_HOPS=2`, production cookie/monitor/rate-limit settings).
- **SPA on Vercel** — [`client/vercel.json`](client/vercel.json) with root directory `client`: `/api/:path*` rewrite to the Render API, SPA fallback to `/index.html`, and baseline response headers. Cookies stay first-party through the rewrite.
- **Verified locally:** a production-mode boot (`NODE_ENV=production`) against an ephemeral MongoDB confirmed health `200`, `Secure` cookies, CORS/CSRF rejection paths, safe error envelopes, `render.yaml` parsing and `vercel.json` validity.
- **Not verified:** no live Render, Vercel or AgentMail deployment/send has been executed — this environment has no cloud credentials and no `AGENTMAIL_API_KEY`, so no genuine email has been sent and actual inbox receipt is unconfirmed. The rewrite target `https://cloudpulse-api.onrender.com` in `client/vercel.json` is a placeholder that must match the actual Render hostname, and Vercel preview origins must be added to `CLIENT_ORIGIN` if used. Render's free plan sleeps after inactivity, which pauses the in-process monitoring scheduler; use an always-on instance for real monitoring and a single instance (the scheduler claim is atomic, but rate limits and in-flight dedupe are in-process).

## Security highlights

- Passwords hashed with bcrypt (cost 10); access/refresh JWTs are HS256 with issuer/audience checks and session versioning.
- Tokens live only in `HttpOnly` cookies; CSRF uses a double-submit token plus exact `Origin` allowlist; CORS is allowlisted with credentials.
- Rate limiting on `/api/v1`, authentication endpoints, manual checks and test alerts; Helmet security headers; 100 KB JSON limit; strict Zod objects; generic production errors.
- SSRF-safe monitoring: scheme/credential checks, blocked hostnames, globally-routable-unicast IP validation at URL time **and** at DNS lookup time, redirect re-validation (max 3 hops), and no response bodies downloaded.
- Pino redacts cookies, `Authorization`, CSRF headers, passwords, tokens, `AGENTMAIL_API_KEY` and other API keys; the AgentMail key is sent only in the `Authorization` header to the fixed official endpoint, never logged, returned by the API, rendered in the SPA, or committed. `.env` and `atlas-credentials.env` are git-ignored and `.env.example` contains placeholders only.
- Residual risks (no email verification/password reset, in-memory rate-limit store, in-process single-instance scheduler, Chromium-only E2E, unverified live AgentMail send/inbox delivery, Atlas development access `0.0.0.0/0`) are listed honestly in [`docs/security/security-review.md`](docs/security/security-review.md).

## Code0 (CodeZero) assessment activities

The five assessment activities are prepared in [`docs/code0/`](docs/code0/README.md): exact Code0 playbooks, prompts, capability mapping, an evidence folder convention, and independently produced reference work (clearly labelled **not Code0 output**).

**Honest status:** the five activities have **not** been executed inside Code0. This project was built from a headless terminal session that cannot operate the VS Code GUI or sign in to Frigga/OpenRouter; no Code0 chats, plans, specialist reviews, or runs are claimed. A person at the keyboard in VS Code can follow the playbooks and drop genuine evidence into `docs/code0/evidence/`.

## Known limitations

- Email delivery is verified through mocked AgentMail transport tests and the honest `skipped` path end-to-end; no `AGENTMAIL_API_KEY` exists in this environment, so no genuine email was sent and actual inbox receipt is unverified. `delivered` is reserved for future AgentMail `message.delivered` webhook evidence and is never set from a send response.
- Legacy alerts stored before this integration with the old `sent` status are not migrated to `accepted`.
- The scheduler runs inside the API process. It is designed for a single instance (atomic claim prevents duplicate probes, but in-flight dedupe and rate limiting are in process). The alert outbox uses database leases, a startup resume and a 30 s sweep, but was not load-tested across multiple instances.
- No password reset, email verification or step-up authentication for email changes.
- Automated browser tests run on Chromium only; responsive layout is covered by component/CSS inspection, not a mobile E2E project.
- No live cloud deployment has been executed in this environment (configuration and runbook are ready).
- The screenshots capture the isolated demo stack (ephemeral in-memory database, local demo target plus two public endpoints), not the Atlas database.

## Documentation

- [API reference](docs/api/api-reference.md) — endpoints, validation, DTOs, auth/CSRF flow, rate limits, error codes
- [Architecture](docs/architecture/initial-architecture.md) — repository audit, target architecture, data model, key decisions
- [AI-assisted engineering activities](docs/engineering/README.md) — OpenCode architecture review, monitoring trace, backend review, real bug investigation/fix, test gap analysis
- [Execution status](docs/development/EXECUTION_STATUS.md) — stage-by-stage record with commits and verification
- [Testing strategy](docs/testing/testing-strategy.md) — test pyramid, per-file coverage, E2E stack, latest verified run
- [Security review](docs/security/security-review.md) — trust boundaries, controls, fixes, residual risks
- [Deployment guide](docs/deployment/deployment-guide.md) — Render + Vercel topology, runbook, production verification
- [Code0 assessment activities](docs/code0/README.md) — playbooks, reference work, and evidence conventions
