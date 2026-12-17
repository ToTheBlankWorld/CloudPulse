# Activity 01 — Explore the System and Trace Real Flows

**Code0 capability exercised:** Chat with indexed codebase, Code Graph (organisation/repository graph), Functions (cross-file function tracing).

**Code0 run status:** ⏳ Not executed in Code0. This file contains the playbook and an independent reference answer produced without Code0.

---

## Playbook (run this in VS Code with Code0)

### Before you start

- Complete the one-time setup in [`README.md`](README.md): sign in to Frigga, connect a provider, add `E:\Projects\CloudPulse` to the graph, wait until indexing finishes, and commit/stash local changes so the graph snapshot matches the working tree you want to ask about.
- Keep the chat in **Normal** mode. Do not approve any edits for this activity; it is read-only exploration.

### Steps

1. Open **CodeZero: Chat** for the CloudPulse repository.
2. Send prompt A (below). Let the lead agent answer, optionally delegating to its helpers.
3. Open the Command Palette and run **CodeZero: Open Repository Graph** (or **CodeZero: Graph**) — locate the `server` and `client` workspaces and note the module edges (for example `services → monitoring`, `monitoring → incidents`, `monitoring → alerts`). Take a screenshot.
4. Run **CodeZero: Functions** and trace `runServiceCheck` (or `createService`). Follow it through the files it touches. Take a screenshot of the trace.
5. Send prompt B to confirm the trace in prose with file references, and ask Code0 to flag anything that differs between its indexed snapshot and the current working tree (Code0 reads uncommitted files from the working tree and says which source it used).

### Prompt A — architecture overview

```text
Using the indexed CloudPulse repository (do not modify any files), explain the system architecture for a new engineer:

1. The monorepo layout: what lives in client/, server/, scripts/, e2e/, docs/.
2. The backend module boundaries under server/src/modules and what each module owns.
3. The full middleware order for /api/v1 requests in server/src/app.ts and why each step exists.
4. How the background monitoring scheduler is started and shut down in server/src/server.ts.

Cite file paths and symbol names for every claim. Produce a compact ASCII diagram of the runtime topology: browser SPA -> Express API -> MongoDB, plus outgoing monitoring probes and optional SMTP.
```

### Prompt B — trace one request and one scheduled check

```text
Trace these two flows end-to-end using the indexed code, citing file paths and function names:

A. A signed-in user clicks "Add service" in the Services page:
   client component -> client service module -> apiRequest (including CSRF header and cookie handling) -> Express middleware -> route -> controller -> Zod validation -> service layer -> Mongoose model -> HTTP response -> React Query cache update.

B. A scheduled monitoring check for a due service:
   scheduler tick -> how due services are claimed efficiently -> check service -> HTTP checker -> SSRF/DNS validation and redirect handling -> CheckResult persistence -> Service snapshot update -> Incident open/update/auto-resolve -> alert notification hooks.

For each flow, list the exact files and symbols involved in order, and call out any place where a failure is handled or swallowed.
```

### Evidence to capture

- [ ] Screenshot of the Code Graph / Repository Graph with `server` and `client` modules visible.
- [ ] Screenshot of the Functions trace for `runServiceCheck` (or `createService`).
- [ ] Screenshot or saved text of Code0's Prompt A and Prompt B answers (provider/model visible in the chat header).
- [ ] A short note on anything Code0 found that you did not expect, or anything it got wrong when checked against the files.
- [ ] Save under `docs/code0/evidence/01-explore/` (see [`evidence/README.md`](evidence/README.md)).

### Acceptance checklist for this activity

- [ ] Graph shows both workspaces (`server`, `client`) of this repository.
- [ ] Function trace starts from a real symbol and crosses at least three files.
- [ ] Answers cite real paths; you verified at least two citations against the files.
- [ ] No secrets or personal data in the evidence.

---

## Independent equivalent — not Code0 output

> Produced on 2026-12-18 by reading the repository directly (the automated agent that built CloudPulse), so there is a grounded reference answer to compare Code0 against. It is not Code0 output.

### A. Monorepo layout

| Path | Contents |
| --- | --- |
| `client/` | React 19 + TypeScript + Vite SPA: `src/app` (router, providers, guards), `src/components/{ui,layout,shared}`, `src/features/{auth,overview,services,history,incidents,analytics,settings,errors}`, `src/services` (typed API clients), `src/types`, `src/lib`, `src/styles`; Tailwind v4 tokens, dark-first theme with light mode |
| `server/` | Express 5 + TypeScript (ESM, `NodeNext`) API: `src/config` (env, logger), `src/middleware` (auth, csrf, errorHandler, rateLimit, validate), `src/modules/*`, `src/database/connection.ts`, `src/utils/timeWindow.ts`, `src/app.ts` (app factory), `src/server.ts` (process entrypoint) |
| `scripts/` | `e2e-stack.mjs` — boots the isolated E2E stack (in-memory MongoDB, controllable target, built API, client preview) |
| `e2e/` | `cloudpulse.spec.ts` — Playwright end-to-end journey tests |
| `docs/` | `architecture/`, `development/EXECUTION_STATUS.md`, `testing/`, `security/`, `code0/` (deployment and final docs in Stages 10–11) |
| Root | `package.json` npm workspaces (`client`, `server`) with root scripts, `eslint.config.mjs`, `playwright.config.ts`, `.env.example` (placeholders only; real `.env` is git-ignored) |

### B. Backend modules (`server/src/modules`)

| Module | Owns | Key files |
| --- | --- | --- |
| `health` | Liveness/readiness endpoints (`/api/health`, mounted again under `/api/v1`) | `health.routes.ts` |
| `auth` | Register, login, logout, refresh, CSRF bootstrap, `/auth/me`; user model; cookies and JWT helpers | `auth.routes.ts`, `auth.controller.ts`, `auth.service.ts`, `auth.tokens.ts`, `auth.validators.ts`, `user.model.ts` |
| `users` | Profile update, alert preferences, password change endpoints | `users.routes.ts` (mounted under `/api/v1/users`) |
| `services` | Owner-scoped CRUD for monitored services, search/filter/sort/pagination | `service.routes.ts`, `service.controller.ts`, `service.service.ts`, `service.model.ts`, `service.validators.ts` |
| `monitoring` | SSRF policy, real HTTP checker, check orchestration, scheduler, manual check + check history endpoints | `ssrf.ts`, `checker.ts`, `check.service.ts`, `scheduler.ts`, `check.model.ts`, `check.controller.ts`, `monitoring.routes.ts`, `check.validators.ts` |
| `incidents` | Incident history/detail/acknowledge/resolve endpoints; incident model with active-dedupe partial unique index | `incident.routes.ts`, `incident.controller.ts`, `incident.service.ts`, `incident.model.ts`, `incident.validators.ts` |
| `analytics` | MongoDB aggregation pipelines for overview, trends, per-service breakdown | `analytics.routes.ts`, `analytics.controller.ts`, `analytics.service.ts`, `analytics.validators.ts` |
| `alerts` | Alert preferences evaluation, SMTP sender boundary, dedupe, test alerts, delivery log | `alerts.routes.ts`, `alerts.controller.ts`, `alerts.service.ts`, `alerts.validators.ts`, `alert.model.ts`, `email.sender.ts` |

`routes/index.ts` mounts all feature routers under `/api/v1`; `app.ts` mounts `/api` for health and `/api/v1` behind the security chain.

### C. Middleware order for `/api/v1` (`server/src/app.ts`)

1. `app.disable('x-powered-by')`; `trust proxy` set to `1` only in production (single proxy hop).
2. `helmet({ crossOriginResourcePolicy: { policy: 'same-site' } })` — baseline security headers (CSP `default-src 'self'`, HSTS, nosniff, frame options, referrer policy).
3. `cors(...)` — allows only origins in `CLIENT_ORIGIN` with `credentials: true`, allows `Content-Type` and `X-CSRF-Token`, rejects other browser origins with `403 ORIGIN_NOT_ALLOWED`.
4. `express.json({ limit: '100kb' })` — bounded JSON body parsing (413/415 mapped in `errorHandler.ts`).
5. `cookieParser()` — parses `cp_access`, `cp_refresh`, `cp_csrf`.
6. `pinoHttp(...)` (skipped in tests) — structured request logging using the redacting `logger`.
7. `/api` → `healthRouter` (public health probes, minimal payload).
8. `/api/v1` → `ensureCsrfCookie` (issues readable `cp_csrf` when missing) → `apiRateLimiter` (600 / 15 min default per IP) → `csrfProtection` (safe methods pass; mutations require allowlisted `Origin` if present and `cp_csrf` cookie equal to `x-csrf-token` header) → `apiV1Router` → `notFoundHandler` → `errorHandler`.

Per-route additions: `authRouter` adds `authRateLimiter` on `/register` and `/login`; `servicesRouter` applies `requireAuth` to the whole router and `manualCheckRateLimiter` (20 / min) to `POST /:id/check`; `alertsRouter` applies `alertTestRateLimiter` (5 / 15 min) to `POST /alerts/test`; `requireAuth` verifies the access JWT and compares its `tv` claim with the user's `tokenVersion`.

### D. Process lifecycle (`server/src/server.ts`)

`main()` → `connectDatabase()` → `createApp()` → `app.listen(env.port)` → `monitorScheduler.start()` (registered with `onShutdown`). `shutdown(signal, exitCode)` is guarded against re-entry, starts a 15 s unref'd force-exit timer, runs all `shutdownHooks` (scheduler stop waits for an in-flight tick), closes the HTTP server, disconnects Mongo, exits. It is wired to `SIGINT`, `SIGTERM`, `uncaughtException` (exit 1) and logs `unhandledRejection`.

### E. Flow A — `POST /api/v1/services` ("Add service")

| Step | File / symbol |
| --- | --- |
| 1. User submits the dialog | `client/src/features/services/ServicesPage.tsx` → `ServiceFormDialog.tsx` (React Hook Form + Zod client validation) |
| 2. Mutation calls the API module | `client/src/services/services.ts` → `servicesApi.create(input)` |
| 3. HTTP call with cookies + CSRF | `client/src/services/api.ts` → `apiRequest('/services', { method: 'POST', body })`: sets `Accept`/`Content-Type`, awaits `ensureCsrfToken()` (reads `cp_csrf`, else single-flight `GET /auth/csrf`), adds `X-CSRF-Token`, sends `credentials: 'include'`. On `401` (unless `skipRefresh`) calls single-flight `refreshSession()` (`POST /auth/refresh` with `X-CSRF-Token`) and retries once. Non-2xx parses `{ error: { code, message, details } }` into `ApiError`; `204` returns `undefined` |
| 4. Proxy in dev/preview | `client/vite.config.ts` proxies `/api` to `API_PROXY_TARGET ?? http://localhost:5000` |
| 5. API middleware chain | `server/src/app.ts` as listed above |
| 6. Auth + route | `server/src/modules/services/service.routes.ts`: `requireAuth` → `POST /` → `serviceController.createService` |
| 7. Controller | `server/src/modules/services/service.controller.ts:createService`: `requireUser(req)` → `createServiceSchema.parse(req.body ?? {})` → `serviceService.createService(user.id, input)` → `201 { service }` |
| 8. Service layer + model | `server/src/modules/services/service.service.ts:createService` normalises/validates the URL via `monitoring/ssrf.ts`, sets owner, status `unknown`, `nextCheckAt = now` for immediate scheduling, saves via `ServiceModel` (`service.model.ts`), returns `toServiceDto(service)` |
| 9. Client cache | The mutation's `onSuccess` shows the "Service added" toast and invalidates service queries through TanStack Query (`useQuery`/`useMutation`) |

Errors on this path: Zod failures → `422 VALIDATION_ERROR` (`errorHandler`); invalid ObjectId → `400 INVALID_IDENTIFIER`; CSRF → `403 CSRF_INVALID`; rate limit → `429 RATE_LIMITED`; unknown route → `404 NOT_FOUND`.

### F. Flow B — a monitoring check (scheduled and manual)

1. **Scheduling (`monitoring/scheduler.ts`):** `createMonitorScheduler()` exposes `monitorScheduler` (`start`, `stop`, `runTick`, `isRunning`). `start()` returns early with a warning when `MONITOR_ENABLED=false`; otherwise it registers a `setInterval` of `MONITOR_TICK_MS` (default 5000 ms) and runs an immediate first tick. `runTick()` is single-flight (`activeTick` promise) so overlapping ticks never duplicate work. `executeTick()` loops up to `maxRoundsPerTick`: `claimDueServices(concurrency)` atomically claims due, enabled services (advancing `nextCheckAt` so another tick/instance cannot claim the same service), `Promise.all(batch.map(checkClaimed))` runs them with bounded concurrency, and the loop stops when a batch is smaller than the concurrency limit. `checkClaimed` calls `runScheduledCheck(serviceId)` inside try/catch and logs errors instead of crashing the tick.
2. **Manual trigger:** `POST /api/v1/services/:id/check` → `manualCheckRateLimiter` → `checkController.runManualCheck` → `check.service.ts:runManualCheck(serviceId)` (throws `409` for paused services; ownership is enforced by the service layer). Both triggers converge on `runServiceCheck(serviceId, trigger)`.
3. **In-flight dedupe (`monitoring/check.service.ts`):** an in-flight `Map` keyed by service id returns the existing promise when a scheduled and manual check overlap for the same service.
4. **Probe (`monitoring/checker.ts:checkUrl`):**
   - validates the URL with `ssrf.ts:validateTargetUrlSync` (http/https only, no embedded credentials, blocked hostnames, private/reserved literal IP ranges);
   - opens a fresh non-pooled `http`/`https` request with a custom `lookup` that validates **every** DNS answer through `ssrf.ts:isBlockedIp` before connecting (unless `MONITOR_ALLOW_PRIVATE_TARGETS=true`, which is test-only);
   - handles redirects manually (max 3 hops), re-validating each redirect target; enforces a wall-clock timeout across DNS/connect/headers/redirects; destroys the response after headers (body never downloaded);
   - classifies the result: `up` = HTTP 200–399 within timeout; `degraded` = reachable but `responseTimeMs > slowThresholdMs`; `down` = timeout/DNS/connection/TLS/non-2xx-3xx/blocked/redirect errors with a stable `errorType` and safe message.
5. **Persistence + snapshot (`check.service.ts`):** reloads the service after the probe (so edits/pauses/deletes during the probe are respected), inserts a `CheckResult` (`check.model.ts`; TTL retention index), then updates the `Service` snapshot: `status`, `lastCheckAt`, `lastStatusCode`, `lastResponseTimeMs`, `lastError`, consecutive counters, `lastStatusChangeAt`, and advances `nextCheckAt`.
6. **Incidents (`incidents/incident.model.ts`, `incident.service.ts`):** a `down` result opens an incident if none is active (partial unique index on `{ service: 1 } where active: true`; duplicate-key races attach to the existing active incident and increment `failureCount`); repeated failures update the active incident; a later `up`/`degraded` result auto-resolves the active incident with `resolvedAt`, computed `durationSec` and clears `service.activeIncident`. Manual resolve (API) records `resolvedBy` without changing the last observed service status.
7. **Alerts (`alerts/alerts.service.ts`, `alerts/email.sender.ts`):** only a **newly opened** incident calls `notifyIncidentDown`; only **automatic recovery** calls `notifyIncidentRecovered` (manual resolve never sends recovery email). The service evaluates the owner's `alertPreferences`, records the `Alert` first with a unique `dedupeKey` (`<incidentId>:<type>`, unique partial index) and only then sends via `email.sender.ts`. Unconfigured SMTP (`ALERT_EMAIL_ENABLED=false`, no `SMTP_HOST`, no `SMTP_FROM`) records `status: 'skipped'` with an honest reason; send failures are stored as `failed` with a safe summary. Alert errors are caught and logged so they can never break checks.
8. **Response:** manual checks return `{ service, check, incidentOpened, incidentResolved }` (`servicesApi.checkNow`), and the client invalidates affected queries.

### G. Client data layer

- `client/src/App.tsx` defines lazy-loaded authenticated routes inside `AppShell` (`components/layout/app-shell.tsx`); `RequireAuth`/`GuestOnly` (`app/route-guards.tsx`) gate routes using `useAuth()`.
- `AuthProvider` (`features/auth/auth-context.tsx`) owns the `['auth', 'me']` query and exposes `login`/`register`/`logout`; session changes prune all non-auth cached queries and update the mounted auth query.
- Feature pages use TanStack Query with polling intervals and typed modules in `client/src/services/` (`services.ts`, `monitoring.ts`, `incidents.ts`, `analytics.ts`, `alerts.ts`, `auth.ts`, `users.ts`) built on `apiRequest`.

### H. Things worth double-checking in Code0's answer

- Whether it correctly says **cookie-based** auth (JWT in `HttpOnly` cookies) rather than `Authorization: Bearer` tokens stored in JS.
- Whether it identifies the **custom DNS `lookup`** in the checker as the SSRF enforcement point (URL validation alone is not enough).
- Whether it finds the **partial unique index** that deduplicates active incidents and alert `dedupeKey`.
- Whether it notes that the scheduler is **in-process** (single instance per deployment).
