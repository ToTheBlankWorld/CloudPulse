# CloudPulse — Execution Status

> Updated after every stage. This file is the source of truth for resuming work.

## Current stage: 05 — Incidents & Analytics (completed)

### Stage history

| Stage | Status | Commit | Pushed | Notes |
| --- | --- | --- | --- | --- |
| 00 — Repository audit & environment | ✅ Completed | `ed41542` | ✅ origin/main | Atlas `ping` verified on `cloudpulse` |
| 01 — Architecture & project foundation | ✅ Completed | `e1ba5c4` | ✅ origin/main | Modular MERN foundation, health endpoints, design tokens, test harness |
| 02 — Authentication & security | ✅ Completed | `5fe0149` | ✅ origin/main | Cookie JWT sessions, refresh rotation, CSRF, rate limits, auth UI |
| 03 — Service management | ✅ Completed | `3084a5d` | ✅ origin/main | Ownership-scoped CRUD, SSRF-aware URL policy, search/filter/pagination, Services UI |
| 04 — Monitoring engine | ✅ Completed | `b03a6b6` | ✅ origin/main | Real HTTP/HTTPS probes, SSRF-safe DNS + redirect validation, scheduler, checks/incidents persistence |
| 05 — Incidents & analytics | ✅ Completed | _(this commit)_ | ✅ origin/main | Incident triage endpoints, aggregation analytics (overview, trends, per-service) |
| 06 — Frontend product experience | ⏳ Next | — | — | |
| 07 — Alerts & product refinement | ⏳ Pending | — | — | |
| 08 — Comprehensive testing & security | ⏳ Pending | — | — | |
| 09 — Code0 assessment activities | ⏳ Pending | — | — | |
| 10 — Deployment | ⏳ Pending | — | — | |
| 11 — Documentation & final delivery | ⏳ Pending | — | — | |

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
  - `GET /api/v1/incidents` — owner-scoped history, newest first, `serviceName` resolved per row; filters `status` (`open|acknowledged|resolved`), `serviceId`, `range` (`24h|7d|30d`); pagination metadata.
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
- **Commit:** see `git log --oneline`.
- **Blockers:** none.
- **Next stage:** 06 — Frontend Product Experience.
