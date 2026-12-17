# CloudPulse — Execution Status

> Updated after every stage. This file is the source of truth for resuming work.

## Current stage: 10 — Deployment (configuration + runbook complete, validated locally; live cloud deploy not executed — no credentials)

### Stage history

| Stage | Status | Commit | Pushed | Notes |
| --- | --- | --- | --- | --- |
| 00 — Repository audit & environment | ✅ Completed | `ed41542` | ✅ origin/main | Atlas `ping` verified on `cloudpulse` |
| 01 — Architecture & project foundation | ✅ Completed | `e1ba5c4` | ✅ origin/main | Modular MERN foundation, health endpoints, design tokens, test harness |
| 02 — Authentication & security | ✅ Completed | `5fe0149` | ✅ origin/main | Cookie JWT sessions, refresh rotation, CSRF, rate limits, auth UI |
| 03 — Service management | ✅ Completed | `3084a5d` | ✅ origin/main | Ownership-scoped CRUD, SSRF-aware URL policy, search/filter/pagination, Services UI |
| 04 — Monitoring engine | ✅ Completed | `b03a6b6` | ✅ origin/main | Real HTTP/HTTPS probes, SSRF-safe DNS + redirect validation, scheduler, checks/incidents persistence |
| 05 — Incidents & analytics | ✅ Completed | `48b6376` | ✅ origin/main | Incident triage endpoints, aggregation analytics (overview, trends, per-service) |
| 06 — Frontend product experience | ✅ Completed | `735ed54` | ✅ origin/main | Overview, Service detail, History, Incidents, Analytics, Alert & User settings pages |
| 07 — Alerts & product refinement | ✅ Completed | `1821534` | ✅ origin/main | SMTP alert delivery with honest sent/failed/skipped states, dedupe, test email, delivery log UI |
| 08 — Comprehensive testing & security | ✅ Completed | `6e35e73` | ✅ origin/main | Security headers/CORS/CSRF/input hardening tests, Pino redaction, page + API-client tests, Playwright E2E against isolated in-memory stack, bug fixes, security review + testing strategy docs |
| 09 — Code0 assessment activities | ⚠️ Playbooks delivered; genuine Code0 runs pending human | `01485d7` | ✅ origin/main | `docs/code0/` five playbooks + independent equivalents + evidence folder; Code0 v2.3.4 installed but no GUI/provider/CLI, so no Code0 output is claimed; backslash open-redirect hardening + test |
| 10 — Deployment | ✅ Config + runbook complete; live deploy pending credentials | `fce9830` | ✅ origin/main | `render.yaml` Blueprint, `client/vercel.json` rewrite/SPA config, configurable `TRUST_PROXY_HOPS` proxy trust, `docs/deployment/deployment-guide.md`; local production-mode smoke test passed; no real Render/Vercel deploy |
| 11 — Documentation & final delivery | ⏳ Next | — | — | |

### Stage 03 — Service Management

- **Backend:**
  - `Service` model with owner index, scheduler claim index (`monitoringEnabled, nextCheckAt`), status lifecycle (`unknown | operational | degraded | down | paused`), last-check snapshot and scheduling fields.
  - `/api/v1/services` CRUD (list, create, get, update, delete) scoped by `owner`; cross-user access returns 404 so ids cannot be probed.
  - Validation (Zod, strict objects → mass-assignment rejected): name 2–80 chars, interval from allowlist (30s–1h), timeout 1–30 s, slow threshold 200 ms–30 s; `monitoringEnabled` toggles pause/resume with immediate rescheduling.
  - URL policy (shared `monitoring/ssrf.ts`): http/https only, no embedded credentials, blocks `localhost`/`.local`/`.internal`/cloud metadata hostnames, literal private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 and obfuscated numeric forms; URL normalised and fragment stripped before storage.
  - List query supports `search` (escaped regex over name/URL), `status`, `enabled`, `sort`, `order`, `page`, `limit` with pagination metadata.
- **Frontend:**
  - `AppShell` (responsive sidebar + topbar, theme toggle, account menu with sign-out), `PageHeader`, `EmptyState`, `ErrorState`, `StatusBadge`.
  - Reusable UI primitives: dialog, alert-dialog, select, dropdown-menu, switch, table, toaster.
  - Services page: debounced search, status/enabled filters, sorting, pagination, loading skeletons, error retry, contextual empty states, row actions (edit, pause/resume, delete with confirmation), responsive table.
  - `ServiceFormDialog` with RHF + Zod, server field-error mapping, pause switch.
- **Tests:** 103 server tests (SSRF policy, services integration, auth, users, rate limiter, health) and 13 client tests (ServicesPage + auth + primitives) pass.
- **Commit:** `3084a5d`.
- **Blockers:** none.

### Stage 04 — Monitoring Engine

- **Backend:**
  - `monitoring/checker.ts`: real `http`/`https` GET probe built for SSRF safety:
    - fresh non-pooled connection per check with a custom `lookup` that validates **every** DNS answer against the SSRF IP policy at connect time (IPv4 + IPv6; private/loopback/link-local/reserved blocked unless `MONITOR_ALLOW_PRIVATE_TARGETS=true` for tests);
    - manual redirect handling (max 3 hops), each redirect target re-validated with the same URL/IP policy;
    - hard wall-clock timeout across DNS + connect + headers + redirects, destroys sockets and releases responses after headers (bodies are never downloaded);
    - status classification: `up` = HTTP 200–399 within timeout; `degraded` = reachable but `responseTimeMs > slowThresholdMs`; `down` = non-2xx/3xx or timeout / DNS / connection / TLS / blocked / redirect failure, with safe user-facing error messages and stable `errorType`.
  - `CheckResult` model with service/owner/timestamp indexes and TTL retention index (`MONITOR_CHECK_RETENTION_DAYS`).
  - `Incident` model with statuses `open | acknowledged | resolved`, `active` dedupe flag and a partial unique index (`{ service: 1 }` where `active: true`) guaranteeing at most one active incident per service; concurrent-failure race handled by attaching to the existing incident.
  - Check orchestration (`monitoring/check.service.ts`): persists every check, updates the service snapshot (status, last status code/response time/error, consecutive counters, `lastStatusChangeAt`, `nextCheckAt`), opens/updates an incident on `down`, auto-resolves the active incident with computed duration when checks reach `up`/`degraded` (acknowledgement state preserved until resolution). Reloads the service after the probe so edits/pauses/deletions during a probe are respected. In-process in-flight map deduplicates concurrent scheduled/manual probes per service.
  - Background scheduler (`monitoring/scheduler.ts`): single-flight ticks on `MONITOR_TICK_MS`, atomically claims due enabled services via `findOneAndUpdate` with an aggregation pipeline reservation (advances `nextCheckAt` by `intervalSec`), bounded concurrency (`MONITOR_CONCURRENCY`), graceful `stop()` waits for active tick; started and shut down with the API process (`server.ts`), disabled when `MONITOR_ENABLED=false`.
  - Endpoints: `POST /api/v1/services/:id/check` (manual probe with dedicated 20/min rate limiter; 404 cross-user, 409 when paused), `GET /api/v1/services/:id/checks` (per-service paginated history with `status`, `range`), `GET /api/v1/monitoring/checks` (owner-wide history with `serviceId`, `status`, `range`).
  - Service deletion now cascades checks and incidents.
- **Frontend:**
  - Shared `CheckResult` / `Incident` DTO types and typed `servicesApi.checkNow` response.
  - Services row actions include **Check now** (disabled while paused/in-flight) with status-aware toast feedback and cache invalidation.
- **Tests:** 138 server tests pass, including 11 checker unit tests against a real local HTTP server and nock (200, redirect, degraded, 5xx/4xx, timeout, connection refused, loopback blocked, redirect SSRF to metadata/localhost, 3-hop limit, DNS answers private/IPv6 mixed blocked, DNS error, public resolution), incident unit tests (concurrent dedupe, resolution, reopening) and 14 monitoring integration tests (persistence, snapshot updates, timeout, incident lifecycle, concurrent dedupe, paused 409, ownership/auth, history filters/pagination, cascade, scheduler claim/skip/overlap-dedupe/incident lifecycle). 13 client tests pass.
- **Verification:** typecheck ✅, lint ✅, build ✅.
- **Commit:** `b03a6b6`.
- **Blockers:** none (scheduler runs in-process; multi-instance deployments would need an external lease).

### Stage 05 — Incidents & Analytics

- **Backend — incidents:**
  - `GET /api/v1/incidents` — owner-scoped history, newest first, `serviceName` resolved per row; filters `status` (`open|acknowledged|resolved`), `active` (`true|false`, added in Stage 06), `serviceId`, `range` (`24h|7d|30d`); pagination metadata.
  - `GET /api/v1/incidents/:id` — ownership-scoped detail with service name; cross-user and unknown ids return 404 `INCIDENT_NOT_FOUND`.
  - `POST /api/v1/incidents/:id/acknowledge` — moves an active incident to `acknowledged` with timestamp + user; idempotent (original timestamp preserved); 409 `INCIDENT_RESOLVED` once resolved.
  - `POST /api/v1/incidents/:id/resolve` — manual resolution records resolver, `resolvedAt`, computed `durationSec`, marks `active: false` and detaches `activeIncident` from the service without rewriting the last observed status; 409 when already resolved. A subsequent failed check opens a fresh incident.
- **Backend — analytics (`/api/v1/analytics/*`, `range=24h|7d|30d`, optional owned `serviceId`):**
  - Real MongoDB aggregation pipelines over `CheckResult` + `Incident` + `Service` collections (no mocked metrics).
  - `GET /overview` — current service counts by status (total/enabled/paused + `byStatus`), windowed check stats (`total, up, degraded, down`, `availabilityPct = (up+degraded)/total*100`, `avgResponseMs` over reachable checks only), incident stats (`active`, `openedInRange`, `resolvedInRange`, `avgResolutionSec`). Rates are `null` when there is no data (never fake zeros).
  - `GET /trends` — UTC-aligned buckets (`hour` for 24h, `day` for 7d/30d) via `$dateTrunc`, every bucket in the window emitted with explicit `null` rates for empty buckets.
  - `GET /services` — per-service windowed check stats (including services with zero checks → null rates), current status, interval and last-check snapshot, sorted by name.
  - Shared range/window utility (`utils/timeWindow.ts`) reused by check history and incidents.
- **Tests:** 151 server tests pass (13 new: incident history filters/pagination/isolation/auth/id validation, acknowledge idempotency and 409, manual resolve + detach + reopen flow, real failed-check → acknowledge → recovery auto-resolve; analytics overview accuracy with reachable-only averages, null rates for empty data, incident window counts, hourly/daily trend buckets with null gaps, per-service breakdown, query validation, ownership 404s and auth).
- **Verification:** typecheck ✅, lint ✅, server tests ✅.
- **Commit:** `48b6376`.
- **Blockers:** none.

### Stage 06 — Frontend Product Experience

- **App shell & routing:**
  - Full sidebar navigation grouped into **Monitor** (Overview, Services, History, Incidents, Analytics) and **Account** (Alert settings, User settings), mobile drawer, active-route indicator, theme toggle and account menu.
  - `/` now renders the Overview; routes added for `/services/:id`, `/history`, `/incidents`, `/analytics`, `/settings`, `/settings/alerts`, plus the in-shell 404. Authenticated pages are code-split with `React.lazy` and a content-area `Suspense` fallback; a top-level `ErrorBoundary` provides a recoverable error screen.
- **Typed client API layer:** `analyticsApi` (overview/trends/services), `incidentsApi` (list/get/acknowledge/resolve), `monitoringApi` (owner-wide + per-service check history), `usersApi` (profile/password), and shared DTO types for analytics, check stats, trends and per-service breakdown.
- **Shared components:** `StatCard`, `RangeTabs` (24h/7d/30d), `ChecksTable`, `PaginationBar`, `CheckStatusBadge` / `IncidentStatusBadge`, and Recharts wrappers (`AvailabilityChart`, `ResponseTimeChart`, `OutcomeBarsChart`) wired to CSS design tokens so charts follow light/dark themes. Empty buckets render as gaps/no bars rather than zero.
- **Pages:**
  - **Overview** — range-scoped KPI cards (availability, average reachable response time, active incidents, monitored services), service-health distribution with "needs attention" list, active incidents, latest checks and availability trend; first-run empty state links to Services.
  - **Service Details** — current state strip with external endpoint link and active-incident callout; Check now / Edit / Pause-Resume / Delete (with confirmation) actions; range-scoped stat cards; performance charts (availability, response time, outcome counts); configuration list; filtered paginated check history; recent incidents with acknowledge/resolve.
  - **Monitoring History** — owner-wide check table with service/result/time-window filters synced to URL query params, pagination, loading/error/empty states.
  - **Incidents** — status tabs, service & time-window filters, lifecycle actions (acknowledge, resolve with confirmation), detail dialog with timeline/failure context, pagination and empty/error states.
  - **Analytics** — range tabs + service scope selector; KPI cards; availability, response-time and outcome charts; per-service breakdown table with links to service details.
  - **Alert settings** — email alert master switch, down/recovery toggles, optional delivery address (blank = account email), validation, dirty-state save/discard, and an honest explanation of SMTP-dependent delivery.
  - **User settings** — account summary, profile form (name/email with `EMAIL_IN_USE` handling), password change form (client validation mirroring server rules, field errors, fresh-credentials notice).
- **Server refinement:** `GET /api/v1/incidents` accepts `active=true|false` (validated) for the Overview's active-incident card; covered by existing incident integration tests.
- **Tests:** 36 client tests pass (new: OverviewPage, ServiceDetailPage, IncidentsPage, AnalyticsPage, AlertSettingsPage) alongside 151 server tests. Typecheck ✅, lint ✅, client build ✅ (route-level chunks; no oversized-chunk warning).
- **Commit:** `735ed54`.
- **Blockers:** none.

### Stage 07 — Alerts & Product Refinement

- **Backend — `alerts` module:**
  - `Alert` model (`owner`, `service`, `incident`, `type: down|recovery|test`, `channel: email`, `recipient`, `subject`, `status: sent|failed|skipped`, `provider`, `detail`, `sentAt`, `dedupeKey`) with owner/time indexes and a unique partial index on `dedupeKey` (`<incidentId>:<type>`) so an incident can produce at most one down email and one recovery email.
  - **Email provider boundary (`email.sender.ts`):** lazily creates a `nodemailer` SMTP transport with bounded connection/greeting/socket timeouts; when `SMTP_HOST` is empty, `ALERT_EMAIL_ENABLED=false` or `SMTP_FROM` is missing it never touches a transport and returns `{ status: 'skipped', provider: 'none', detail: <honest reason> }`. Configured sends report `sent`, rejected recipients or transport errors report `failed` with a safe detail (no raw SMTP error text or credentials leak into records/API responses).
  - **Alert orchestration (`alerts.service.ts`):** evaluates the owner's `alertPreferences` (master switch, down/recovery toggles, optional `alertEmail` → falls back to account email, normalised lowercase). Records the alert before sending so dedupe holds under concurrency (reserved as `failed`/pending, then updated to the real outcome; a crash never leaves a record claiming delivery). Only new incidents trigger down alerts (repeat failures do not re-send); only automatic recovery via successful checks triggers recovery alerts (manual resolution never sends a recovery email); a new incident after manual resolution sends a new down alert.
  - **Check pipeline hook:** `check.service.ts` calls `notifyIncidentDown` / `notifyIncidentRecovered` after persisting the check/service snapshot; both swallow and log errors so alert delivery can never break checks or incident recording. Service deletion cascade now also removes the service's alert records.
  - **Endpoints (all `requireAuth`, owner-scoped):**
    - `GET /api/v1/alerts/status` → `{ delivery: { configured, provider: 'smtp'|'none', alertsEnabled, skipReason } }` — honest server readiness for the UI.
    - `POST /api/v1/alerts/test` (dedicated 5-per-15-min rate limiter) → `201 { alert }`; sends/records a `test` alert to the effective delivery address, independent of event toggles, and always returns the real `sent|failed|skipped` outcome.
    - `GET /api/v1/alerts` → paginated delivery log (newest first, `serviceName` joined) with `status`, `type`, `serviceId` filters and validation.
- **Frontend:**
  - `alertsApi` (`deliveryStatus`, `list`, `sendTest`), `AlertRecord`/`AlertDeliveryStatus` DTOs, `AlertStatusBadge` with alert type labels.
  - **Alert settings page** now shows live **Email delivery** status (`SMTP ready` vs `Not configured` with the server's skip reason), a **Send test email** action with outcome-specific toasts (`sent` → success, `skipped` → warning with reason, `failed`/request error → error), and a paginated **Alert delivery log** table (type + subject, service link, recipient, outcome badge + detail, relative time) with loading/empty/error states. Copy explains that incidents are always recorded, manual resolution sends no recovery email, and unconfigured SMTP is logged as skipped rather than faked.
  - Refined event descriptions in the settings sidebar (dedupe + manual-resolve behaviour).
- **Tests:** 166 server tests pass (new: 6 sender-boundary unit tests covering skipped/sent/rejected/error-safe paths, and 9 alerts integration tests covering unconfigured skipped state for down/recovery/test, per-incident dedupe, preferences gating and custom recipient, manual resolve vs reopen, failed/throw provider outcomes without breaking checks, test email outcomes, filters/pagination/cascade, cross-user isolation and 401s). 43 client tests pass (AlertSettingsPage expanded to 12 tests covering delivery status, test-email outcomes, delivery log rendering and error retry).
- **Verification:** typecheck ✅, lint ✅, server tests ✅ (13 files / 166 tests), client tests ✅ (9 files / 43 tests), production build ✅.
- **Commit:** see `git log --oneline`.
- **Blockers / notes:** No real SMTP credentials exist in this environment, so real outbound email was not delivered; the skipped path is exercised end-to-end against the real unconfigured sender and sent/failed paths are verified through the sender boundary with injected fake transports/fake senders. Live SMTP delivery remains to be confirmed once credentials are supplied.
- **Next stage:** 08 — Comprehensive Testing & Security.

### Stage 08 — Comprehensive Testing & Security

- **Server hardening:**
  - `middleware/errorHandler.ts` now maps body-parser failures to the structured error envelope: `entity.too.large` / status 413 → `413 PAYLOAD_TOO_LARGE`, unsupported charset/encoding → `415 UNSUPPORTED_MEDIA_TYPE` (previously fell through to a generic `500`). Stack traces/hints remain non-production only.
  - `config/logger.ts` exports `LOG_REDACT_PATHS` and `loggerOptions`; Pino censors `req.headers.authorization`, `req.headers.cookie`, `req.headers["x-csrf-token"]`, `res.headers["set-cookie"]`, `password`, `newPassword`, `currentPassword`, `passwordHash`, `accessToken`, `refreshToken` and one-level nested variants with `[redacted]`.
- **New server security tests:**
  - `tests/integration/security.test.ts` (10 tests): Helmet headers (CSP `default-src 'self'`, HSTS, nosniff, frame options, referrer policy, cross-origin resource policy) + hidden `x-powered-by` + minimal health payload; CORS allow/deny + preflight; CSRF blocks cookie-authenticated mutations with missing/wrong/short tokens and allows safe reads + valid mutations; malformed JSON `400 MALFORMED_JSON`; oversized body `413 PAYLOAD_TOO_LARGE`; NoSQL operator payloads rejected; unexpected fields + prototype-pollution keys rejected without mutating prototypes; regex-escaped search; safe structured errors for invalid ids/unknown routes; cross-user resource access does not reveal ownership.
  - `tests/unit/logger.test.ts` (2 tests): real Pino instance redacts all sensitive fields; every exported redaction path is covered.
- **New client tests (7 files, 32 tests → client total 16 files / 75 tests):**
  - `src/services/api.test.ts` (7): CSRF bootstrap from a missing cookie and cookie reuse, `X-CSRF-Token` on mutations, `204` handling, structured `ApiError` parsing + non-JSON fallback, 401 → single-flight refresh → single retry, `skipRefresh`, CSRF bootstrap failure.
  - `src/features/auth/auth-context.test.tsx` (2): mounted session observer updates on login/logout while other cached queries are pruned; local session cleared even when logout request fails.
  - `src/app/route-guards.test.tsx` (4): loader, signed-out redirect to `/login` with state, signed-in `GuestOnly` redirect, post-login return to the originally requested in-app route.
  - `src/features/auth/RegisterPage.test.tsx` (4), `src/features/settings/UserSettingsPage.test.tsx` (7), `src/features/history/MonitoringHistoryPage.test.tsx` (4), `src/features/errors/errors.test.tsx` (4): registration validation/server errors, profile + password forms (dirty state, `EMAIL_IN_USE`/`INVALID_PASSWORD`, reset), URL-synced history filters/pagination/empty/error states, `ErrorBoundary` fallback and standalone/in-shell 404.
- **End-to-end testing:**
  - `scripts/e2e-stack.mjs` boots an isolated stack: `mongodb-memory-server` (database `cloudpulse_e2e`, Atlas never touched) → built API on `127.0.0.1:5055` with per-run random JWT secrets in memory, `NODE_ENV=development`, `COOKIE_SECURE=false`, `MONITOR_ENABLED=true`, `MONITOR_TICK_MS=1000`, `MONITOR_ALLOW_PRIVATE_TARGETS=true`, `RATE_LIMIT_ENABLED=true`, generous auth/API limits, blank SMTP (honest `skipped`) → controllable target on `127.0.0.1:5099` (`GET /health`: `ok`→200, `fail`→503, `slow`→delayed 200; `GET/POST /__control` `{mode}`) → `vite preview` of `client/dist` on `127.0.0.1:4173` proxying `/api` to the API.
  - `client/vite.config.ts`: dev and preview proxy targets now read `API_PROXY_TARGET` (default `http://localhost:5000`).
  - `playwright.config.ts`: Chromium Desktop Chrome 1366×900, single worker, not parallel, retries only on CI, trace + screenshot on failure, HTML report in git-ignored `playwright-report/`, `webServer` starts `node scripts/e2e-stack.mjs` (`E2E_EXTERNAL_STACK` opts out). Root `test:e2e` = `npm run build && playwright test`.
  - `e2e/cloudpulse.spec.ts` (2 tests):
    1. Full journey — signed-out `/` → `/login`; invalid credentials error; register unique account → empty Overview; add service pointing at `http://127.0.0.1:5099/health` via dialog → open detail from the Services table link; healthy `Check now` → `Operational` + no incident banner; target `fail` → `Check now` → `Down` + active-incident banner; Incidents page → `Acknowledge` (badge updates, button disappears) → `Resolve` with confirmation dialog → `Resolved`; recovery check auto-resolves; another failure opens a second incident and recovery auto-resolves it; Incidents lists 2 resolved incidents, `Open` filter shows the empty state, `All` restores; History shows `Up`/`Down` rows, service link and pagination summary; Analytics shows per-service breakdown with a real `%`; Alert settings shows `Not configured` + `Provider: none`, `Send test email` → toast `Test alert recorded as skipped` and a `Test`/`Skipped` row for the account email; account menu sign-out → `/login`, visiting `/services` redirects to `/login`, signing back in returns to `/services` with the service visible; reload persists the session; clearing only `cp_access` and reloading transparently refreshes via `cp_refresh`; unknown authenticated route shows `Page not found` and `Back to workspace` returns to Overview.
    2. Unauthenticated visits to `/incidents`, `/analytics`, `/settings/alerts`, `/services` all redirect to `/login`.
- **Real bugs found and fixed by the new tests:**
  - **Stale session after sign-out:** `AuthProvider` called `queryClient.clear()`, which detached the mounted `['auth','me']` observer before `setQueryData(..., null)`; the SPA kept rendering the authenticated shell and bounced `/login` → `/`. Replaced with `applySession` (cancels queries, removes all non-auth queries, updates the mounted auth query) used by login, register and logout; logout also clears the local session if the API request fails. Regression: `auth-context.test.tsx` + E2E sign-out/protected redirect.
  - **Post-login redirect lost:** `GuestOnly` always redirected authenticated users to `/` before `LoginPage` navigated to `location.state.from`. Both now use `resolvePostAuthPath` (in-app paths only; rejects `//host`, `/login`, `/register`). Regression: `route-guards.test.tsx` + E2E return to `/services`.
  - **Services table had no detail link:** the service name in `ServicesPage` is now a `Link` to `/services/:id`.
  - Oversized/unsupported-encoding bodies returned `500` → now `413`/`415`; log redaction contract made explicit and unit tested.
- **Documentation:** `docs/testing/testing-strategy.md` (test pyramid, commands, per-file coverage map, E2E topology and journey, uncovered areas, verified run) and `docs/security/security-review.md` (trust boundaries, controls per area, test mapping, Stage 08 fixes, residual risks, production checklist).
- **Verification:** typecheck ✅; lint ✅; `test:server` ✅ 15 files / 178 tests (6 unit / 88, 9 integration / 90); `test:client` ✅ 16 files / 75 tests; `build` ✅; `test:e2e` ✅ 2/2 Chromium; `npm audit` (full and `--omit=dev`) ✅ 0 vulnerabilities. After E2E, ports 4173/5055/5099 are free and no `mongod` process remains.
- **Commit:** `6e35e73`.
- **Blockers / notes:** No blockers for Stage 08. Intentionally outside automated coverage: real SMTP delivery (no credentials), real internet targets (SSRF policy exercised against loopback/nock), Atlas (verified separately in Stage 00), browsers other than Chromium, load/soak tests. Residual security limitations (no email verification/step-up for email change, in-memory rate-limit store per process, no per-account lockout) are listed in `docs/security/security-review.md`.
- **Next stage:** 09 — Code0 assessment activities.

### Stage 09 — Code0 Assessment Activities

- **Honest status:** the five activities were **not executed in Code0** during this automated session. Environment audit on 2026-12-18: extension `frigga.code0` v2.3.4 is installed (`C:\Users\Ares\.vscode\extensions\frigga.code0-2.3.4`); built-in agent profile folders exist in `~/.code0/agents`; `~/.code0/plans` and `~/.code0/scratch` are empty (no plans/tasks saved); none of `code0`, `claude`, `codex`, `copilot`, `cursor-agent` is on PATH; no `OPENROUTER_*`/`FRIGGA_*`/`CODE0_*` environment variables exist; no interactive VS Code GUI session was driven. No Code0 chats, plans, specialist reports, screenshots or session logs were produced, and none are claimed.
- **Deliverables (`docs/code0/`):**
  - `README.md` — honesty note, environment audit, five-activity map (which Code0 capability/specialist each exercises), one-time setup (Frigga sign-in, OpenRouter free key or supported CLI, add repo to graph, index), evidence rules, status table, checklist to tick after genuine runs.
  - `01-explore-the-system.md` — Chat + Code Graph + Functions playbook with prompts; independent reference trace of `POST /api/v1/services` and the monitoring/incident/alert flow with real file and symbol references.
  - `02-plan-and-build-a-feature.md` — Planned mode & Tasks playbook with prompt; independent reference plan for a real, **not implemented** enhancement: per-service maintenance windows (phases, files, design questions with recommended answers, allowed commands, acceptance criteria, risks/rollback).
  - `03-security-review.md` — Security Reviewer specialist playbook with prompt; independent findings table (12 items with severity/status linked to `docs/security/security-review.md`) and baseline checks (`npm audit` 0 vulnerabilities, tracked-secret `git grep` no matches, security/auth/logger tests passing).
  - `04-pr-and-git-review.md` — Git Tree + PR Reviewer playbook with prompt; independent review of the real Stage 08 change (`1821534..6e35e73`, 23 files, +2279/−34) with six findings, verified-correct list, missing-test list and verdict. Findings: `slow` E2E mode delay (1500 ms) below default `slowThresholdMs` (2000 ms) and unused (deferred); backslash open-redirect edge in `resolvePostAuthPath` (fixed in Stage 09); fire-and-forget `cancelQueries()` nit; missing `scripts/capture-screenshots.mjs` referenced by root `screenshots` script (Stage 11 follow-up); fixed E2E ports; E2E isolation verified.
  - `05-debug-and-test-writing.md` — Bug Hunter + Test Writer playbook with two live investigation prompts (the `slow`/degraded E2E gap; missing 415 test and ServicesPage link assertion); independent write-up of the two real Stage 08 bugs (sign-out stale session from `queryClient.clear()` detaching the mounted auth query; post-login redirect lost because `GuestOnly` always went to `/`), root causes, smallest fixes and regression tests; record of the Stage 09 test-writing exercise.
  - `evidence/README.md` — evidence folder layout, required metadata header, redaction rules (no `.env`, cookies, tokens, personal data), and an empty status table.
- **Code change during Stage 09 (independent test-writing exercise):** `client/src/app/route-guards.tsx` `resolvePostAuthPath` now also rejects paths containing a backslash (`!from.includes('\\')`); `client/src/app/route-guards.test.tsx` gained a fifth test with 10 assertions covering safe in-app paths and rejection of `//host`, absolute URLs, backslash paths, `/login`, `/register`, non-string, `null` and `{}`.
- **Verification (2026-12-18):** typecheck ✅; lint ✅; server tests ✅ 15 files / 178 tests (server unchanged); client tests ✅ 16 files / **76 tests**; `npm run build` ✅; E2E ✅ 2/2 Chromium with ports 4173/5055/5099 free afterwards.
- **Commit:** `01485d7`.
- **Blockers / notes:** genuine Code0 usage remains **pending** — it needs a person in VS Code signed in to Frigga with OpenRouter or a supported coding-agent CLI, running the five playbooks and saving evidence in `docs/code0/evidence/`; the independent equivalents are reference material only and do not replace Code0 output. The `slow` E2E delay issue and missing 415/link tests are recorded follow-ups (Stage 10/11 or the next genuine Code0 run).
- **Next stage:** 10 — Deployment (configuration and documentation only unless deployment credentials are supplied).

### Stage 10 — Deployment

- **Honest status:** deployment configuration and runbook are delivered and validated locally; **no Render or Vercel deployment was executed** because this environment holds no cloud credentials. No live URL exists yet.
- **Server change — configurable proxy trust:** `server/src/config/env.ts` adds `TRUST_PROXY_HOPS` (integer 0–10, blank treated as unset; defaults to `1` in production, `0` elsewhere) and `server/src/app.ts` sets `trust proxy` from it instead of a hard-coded production `1`. Reason: with the Vercel rewrite proxy in front of Render there are two proxy hops (Browser → Vercel edge → Render proxy → Express); `TRUST_PROXY_HOPS=2` keeps rate limiting keyed on the real client IP, and over-setting it would let clients spoof `X-Forwarded-For`. `.env.example` documents the variable (`TRUST_PROXY_HOPS=0` for local development).
- **`render.yaml` (Render Blueprint):** one Node web service `cloudpulse-api`, `plan: free` (documented caveat: free instances sleep and pause monitoring; switch to `0.5c-512mb` for always-on), `region: oregon`, `branch: main`, `autoDeployTrigger: commit`, build `npm ci --include=dev && npm run build -w server` (dev deps needed for TypeScript even with `NODE_ENV=production`), start `npm run start -w server`, health check `/api/health`, `maxShutdownDelaySeconds: 30`. 27 env vars: `NODE_VERSION=22.14.0`, `NODE_ENV=production`, `MONGODB_URI` (`sync: false`), generated distinct `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET` (`generateValue: true`), TTLs, `COOKIE_SECURE=true` (no `COOKIE_DOMAIN`), `CLIENT_ORIGIN` (`sync: false`), `TRUST_PROXY_HOPS=2`, rate limits, monitor settings with `MONITOR_ALLOW_PRIVATE_TARGETS=false`, optional blank SMTP prompts (`sync: false` for host/user/pass/from), `LOG_LEVEL=info`.
- **`client/vercel.json`:** for a Vercel project with Root Directory `client`: `framework: vite`, `installCommand: "cd .. && npm ci"` (uses root workspace lockfile), `buildCommand: "npm run build"`, `outputDirectory: "dist"`, rewrite `/api/:path*` → `https://cloudpulse-api.onrender.com/api/:path*` (documented as editable if Render assigns a different hostname), SPA fallback `/((?!api/).*)` → `/index.html`, and baseline headers for non-API paths (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`). No Vercel env vars required; the SPA keeps using relative `/api/v1` so cookies stay first-party on the Vercel origin.
- **`docs/deployment/deployment-guide.md`:** topology diagram and rationale for the rewrite proxy (first-party HttpOnly cookies; `CLIENT_ORIGIN` needed for CORS + CSRF Origin; extra proxy hop), Atlas preparation (least-privilege user, network access/current `0.0.0.0/0` risk), Render Blueprint and manual options with full env table, Vercel step-by-step project settings, preview-deployment origin caveat, proxy-hop verification guidance, optional SMTP setup and expected honest `skipped` behaviour, post-deploy curl + browser checklist, local production-mode verification table, rollback/operations, known limitations, and a security go-live checklist.
- **Local production-mode smoke test (real run, 2026-12-18 local):** built server started with `NODE_ENV=production`, `TRUST_PROXY_HOPS=2`, `CLIENT_ORIGIN=https://cloudpulse.vercel.app`, random 96-hex secrets and an ephemeral MongoDB. `GET /api/health` → `200` with `environment: "production"`, `database: "connected"`; `GET /api/v1/auth/csrf` with the allowed Origin → `200`, `Set-Cookie: cp_csrf=…; Max-Age=604800; Path=/; Secure; SameSite=Lax`, `Access-Control-Allow-Origin` reflected for the allowed origin with credentials, no `x-powered-by`, CSP present; disallowed Origin on `POST /api/v1/auth/login` → `403 ORIGIN_NOT_ALLOWED`; missing CSRF → `403 CSRF_INVALID`; malformed JSON → `400 MALFORMED_JSON` with no stack trace; protected route unauthenticated → `401 UNAUTHENTICATED`; unknown route → `404 NOT_FOUND`. `render.yaml` parsed with PyYAML (web/node/cloudpulse-api, 27 env vars) and `client/vercel.json` parsed as JSON (2 rewrites, 1 header rule).
- **Verification:** `npm run typecheck` ✅; `npm run lint` ✅; server tests ✅ 15 files / 178 tests.
- **Commit:** `fce9830`.
- **Blockers / notes:** live Render/Vercel deploy, the Vercel rewrite proxy in front of Render (including the real `X-Forwarded-For` chain to confirm `TRUST_PROXY_HOPS=2`), Atlas access from Render and outbound SMTP delivery are unverified until accounts/credentials are supplied. Free Render instances sleep (monitoring pauses) — documented.
- **Next stage:** 11 — Documentation & final delivery.
