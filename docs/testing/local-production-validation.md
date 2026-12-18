# Local Production-Like Validation (Stage 14A) and Vercel Compatibility (Stage 14B)

Date: 2026-12-18 (local run)
Scope: The Stage 14A section below validates the full CloudPulse stack locally against an
isolated MongoDB Atlas database and the real AgentMail API using the local
`.env` configuration. **No Vercel CLI command, project creation, project
linking or deployment was executed.** At the time of that Stage 14A run, Stage 14B
(Vercel-only serverless preparation) had not started; Stage 14B was completed later
the same day with no project creation, linking or deployment, and its local
compatibility results are appended in the final section of this document.

## Environment and isolation

| Item | Result |
| --- | --- |
| Local frontend URL | `http://localhost:5173` (Vite dev server, proxies `/api` to `http://localhost:5000`) |
| Local backend URL | `http://localhost:5000` (`GET /api/health` -> `200`, `database: "connected"`) |
| Isolated database | `cloudpulse_local_test` on the existing Atlas cluster; original `.env` database `cloudpulse` was never used by validation |
| Database override method | Runtime only: the launched API processes derived the URI from `.env` and replaced the path with `/cloudpulse_local_test` without editing or printing `.env` |
| Required AgentMail configuration | `AGENTMAIL_API_KEY` present in local `.env` (value never printed, logged or committed), `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true`; confirmed loaded by the running API and verified by real sends |
| `.env.example` | Placeholder-only; no real secrets tracked; `.env` was not overwritten, printed or committed |
| Final running mode | Strict mode (`MONITOR_ALLOW_PRIVATE_TARGETS=false`, `allowPrivate: false`); all 13 localhost/127.0.0.1 services created during controlled-target testing are paused (`localEnabledServices: 0`) |
| Secret handling | Genuine AgentMail API key and JWT/Mongo credentials were never passed on CLI arguments, returned by the API or written to logs/served HTML; the failed-delivery test supplied a non-secret invalid sentinel value only to force a provider rejection |

Local user-completed configuration verified: `AGENTMAIL_API_KEY` (secret in
`.env`), `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`,
`ALERT_EMAIL_ENABLED=true`. No new local configuration was required during
Stage 14A.

## Database and index verification (27/27 passed)

Verified against `cloudpulse_local_test` (`infra-strict-final.log`, 27/27 PASS):

- Connection succeeded to the isolated database; collections present:
  `alerts`, `checkresults`, `incidents`, `services`, `users` (only expected
  application collections).
- All Mongoose-declared indexes exist with intended options:
  - `users.email_1` (unique)
  - `services.owner_1`, `services.monitoringEnabled_1_nextCheckAt_1`,
    `services.owner_1_createdAt_-1`, `services.owner_1_status_1`
  - `incidents.owner_1_startedAt_-1`, `incidents.owner_1_status_1_startedAt_-1`,
    `incidents.service_1_startedAt_-1`, `incidents.one_active_incident_per_service`
    (unique partial: one active incident per service)
  - `alerts.owner_1_createdAt_-1`, `alerts.owner_1_status_1_createdAt_-1`,
    `alerts.status_1_lockedUntil_1_createdAt_1` (outbox scan),
    `alerts.one_alert_per_incident_type` (unique partial on `dedupeKey`)
  - `checkresults.service_1_timestamp_-1`, `checkresults.owner_1_timestamp_-1`,
    `checkresults.service_1_status_1_timestamp_-1`,
    `checkresults.check_retention_ttl` (TTL 2,592,000 s / 30 days)
- No secret values in API/web logs; no MongoDB credentials/URI in logs; no
  production Render hostname in logs; no production hostname or embedded
  secrets in served frontend HTML; frontend entry module reachable with no
  production hostname.
- Single monitoring scheduler start in the current API log.

Final isolated DB state after validation: 22 users, 15 services, 13 incidents,
18 alerts (16 `accepted`, 2 `failed`, 0 `queued`, 0 `delivered`, 0 `skipped`),
0 enabled localhost services. Check-result count continues to grow slowly while
the strict stack runs scheduled checks against the two remaining `https://example.com`
services.

### Transient Atlas connectivity note

The Atlas cluster intermittently refused connections during the session
(`MongooseServerSelectionError` and TLS internal-error alerts, typically on
startup or fresh clients). The API launcher retried every 4 s and connected on
a later attempt; standalone DB scripts retried and connected. This is an
environment/network flake, not an application failure. It caused the single
environmental failure recorded in the controlled API harness below; a
standalone direct-DB verification passed 11/11.

## Strict-mode API and security validation (100/100 passed)

First live suite ran against the strict-mode stack (`allowPrivate: false`,
isolated `cloudpulse_local_test`) - `strict-api.json`, 100/100 passed:

- Health, security headers (Helmet), CORS allow/reject/preflight, CSRF
  rejection, cookie flags, CSRF rotation.
- Registration/validation, auth/me/protected/tampered-token checks, alert
  preference validation/normalization.
- 9 SSRF/URL-policy rejections (private/loopback/link-local/metadata and
  related unsafe targets), service validation, CRUD, search, pagination,
  pause/resume, delete, manual check while paused semantics.
- Background scheduler made a real probe of `https://example.com`; monitoring
  history and analytics overview/trends/services endpoints returned real data;
  alert status reported configured.
- Structured errors: 413 payload too large, 400 malformed JSON, 415 unsupported
  media type, prototype-pollution rejection, 404 envelope.
- Two-user ownership isolation (user B cannot access user A resources), manual
  check rate limiter 20/min returned `429 RATE_LIMITED`, refresh-token rotation
  with replay rejection and cookie clearing, multi-session/password change
  invalidation, logout/refresh invalidation.

## Controlled-target validation (55/56 in harness, direct DB 11/11)

Controlled-target stack ran with `MONITOR_ALLOW_PRIVATE_TARGETS=true` and a
local controllable target on `http://127.0.0.1:5099/health` (`ok` -> 200,
`fail` -> 503, `slow` -> 1300 ms delayed 200). `controlled-api.json`: 55/56
passed; the only failure was the harness's inline direct-MongoDB inspection
(`Could not connect directly to isolated DB` - transient Atlas flake). The same
database assertions were re-run standalone in `cloudpulse-stage14a-directdb.mjs`:
**11/11 passed** (`controlled-directdb.json`).

### Monitoring, incidents, analytics

- User C preferences: alert email `cloudpulse@agentmail.to`, email/down/recovery
  enabled. User D: all alerts disabled.
- `GET /alerts/status` -> AgentMail ready/configured.
- Scheduler-driven probe of the controlled target in `fail` mode recorded a
  scheduled `down` check (HTTP 503), marked the service down with
  `activeIncidentId`, opened one incident, and produced an accepted down alert
  (`[CloudPulse] Stage14A Controlled Target is down`) with dedupe key
  `<incidentId>:down`.
- Duplicate failure via manual check: no second incident, `failureCount` 2,
  still one incident and one down alert (dedupe verified).
- Recovery manual check (`ok` mode): service up/operational, incident
  auto-resolved with `resolvedAt`/`durationSec` 5, `failureCount` 2, recovery
  alert accepted (`[CloudPulse] Stage14A Controlled Target recovered`, distinct
  provider message ID). Repeated success created no new incident or recovery
  alert.
- Slow mode (`/health` delayed ~1300 ms): record classified `degraded` with
  `responseTimeMs` 1308, service `degraded`, no incident opened; restore `ok`
  -> operational.
- Analytics math verified against 6 stored checks (3 up, 1 degraded, 2 down):
  overview checks totals exactly matched (availability 66.67%, average response
  330 ms), services total 1/enabled 1/paused 0, incidents active 0/opened 1/
  resolved 1/avg resolution 5 s, trends returned 25 hourly points summing to the
  stored totals/statuses, per-service analytics matched.
- Trends intentionally emit inclusive partial-edge buckets: 24h -> 25 hourly
  points, 7d -> 8 daily points, 30d -> 31 daily points (documented and covered
  by `server/tests/integration/analytics.test.ts`; not a defect).
- User D (alerts disabled): scheduled failure still recorded down check,
  service and incident, but created 0 alert records. Deleting user D's service
  cascaded incidents, checks, alerts and service records to zero (also verified
  standalone).
- User C ended with exactly 3 alerts (test/down/recovery), all `accepted`,
  `deliveredAt: null`, no `queued`/`failed`/`skipped` records.

### Standalone direct DB assertions (11/11)

- 3 alert documents with rendered text/HTML bodies, IDs/dedupe keys
  (`<incidentId>:down`, `<incidentId>:recovery`, test `null`), provider message
  IDs, `attemptCount` 1, `errorCode` null, `deliveredAt` null.
- 6 check documents (1 scheduled, 5 manual; 2 down HTTP 503, 1 degraded >=1000 ms,
  3 up 200).
- 1 resolved incident (`failureCount` 2, `durationSec` 5); service operational
  with `activeIncidentId` null.
- User D cascade zeros; user C alert preferences persisted.

## Outbox resume validation (passed)

- Inserted one `queued` alert directly into the isolated database for user C
  (recipient `cloudpulse@agentmail.to`, persisted text/HTML bodies,
  `PENDING_DELIVERY_DETAIL`, `attemptCount: 0`, no lock, null dedupe key).
- Started a separate API-only process on port 5001 with the genuine local
  `.env` AgentMail key and strict URL policy.
- Startup log contained exactly: `Resumed queued alert deliveries` with
  `count: 1` (alert ID `6b24cffff86c70cae3c1aac2`).
- Stored alert transitioned `queued` -> `accepted`, `provider: "agentmail"`,
  `attemptCount: 1`, `providerMessageId` set
  (`<010001a287ccb00d-2e6d8a49-2837-4ce0-80df-46eba9f8605a-000000@email.amazonses.com>`),
  `acceptedAt: 2026-12-18T06:17:48.370Z`, `deliveredAt: null`, lock cleared,
  rendered text/HTML present.
- Official AgentMail API `GET /v0/inboxes/cloudpulse@agentmail.to/messages/{id}`
  returned HTTP 200 with sender `AgentMail <cloudpulse@agentmail.to>`, recipient
  `cloudpulse@agentmail.to`, expected subject, non-empty text (255 chars) and
  HTML (631 chars), including expected body/link content (`outbox-inbox.json`,
  `pass: true`).

## Failed alert record validation (8/8 passed)

- Started API-only instance on port 5001 with a non-secret invalid AgentMail
  sentinel supplied through process environment (no real key on CLI, no secret
  logged).
- Registered fresh user, set alert preferences to `cloudpulse@agentmail.to`,
  confirmed `GET /alerts/status` reported provider `agentmail`/configured, then
  called `POST /alerts/test`.
- Result (`failed-alert.json`, 8/8 checks passed): HTTP 201 with alert
  `status: "failed"`, `provider: "agentmail"`, `recipient: "cloudpulse@agentmail.to"`,
  `attemptCount: 1`, `errorCode: "FORBIDDEN"`, safe detail
  `AgentMail refused the send request (forbidden).`, no credential value in the
  record, `providerMessageId: null`, `acceptedAt: null`, `deliveredAt: null`.
- Persisted failed record returned by `GET /alerts?status=failed`.
- Inbox message count was 16 before and 16 after the failed attempts (no email
  sent). The harness ran twice while adjusting assertions; both produced real
  persisted failed rows (final DB: 2 `failed` alerts) with no delivery claims.

## Genuine AgentMail verification (official API)

All inbox access used the official API only:
`GET https://api.agentmail.to/v0/inboxes/cloudpulse@agentmail.to/messages`
(list omits bodies; returns labels) and
`GET .../messages/{message_id}` (returns `message_id`, `thread_id`, `from`,
`to`, `subject`, `text`, `html`). Only list/get/send were used; no message was
replied to, deleted, archived or modified. The inbox contained only messages
sent during this validation.

Inbox summary (`inbox-after-failed.json`, `count: 16`):

- 13 x `[CloudPulse] Test alert` (1 from the controlled API harness + 12 from
  browser UI validation runs, including the final clean 73/73 run).
- 1 x `[CloudPulse] Stage14A Controlled Target is down`.
- 1 x `[CloudPulse] Stage14A Controlled Target recovered`.
- 1 x `[CloudPulse] Queued outbox resume verification`.

Individually fetched and content-verified messages:

- Controlled test alert (`6b24c4972483b64400a1c126`):
  sender `AgentMail <cloudpulse@agentmail.to>`, recipient `cloudpulse@agentmail.to`,
  subject `[CloudPulse] Test alert`, non-empty text/HTML with expected delivery
  address, account email and settings/incidents links.
- Controlled down alert (`6b24c49c2483b64400a1c129`) and recovery alert
  (`6b24c4a12483b64400a1c12d`): expected subjects, severity, service/incident
  context, HTTP status/response metrics, timestamp and dashboard links; distinct
  provider message IDs; exactly one down and one recovery message for the
  incident.
- Final UI-triggered test alert
  (`<010001a287c97323-f5d74417-1022-4ad5-9276-5aaed960fa72-000000@email.amazonses.com>`):
  sender/recipient/subjects/text (667 chars)/HTML (3388 chars) verified;
  labels `sent, received, unread` (`browser-validation.json`).
- Outbox-resume message: verified as described above.

Status semantics were preserved honestly throughout: `queued` = persisted
outbox row; `accepted` = AgentMail HTTP 200 with provider message ID;
`delivered` was never set (0 delivered rows; `deliveredAt: null` everywhere) and
no webhook ingestion exists yet; `failed` = provider rejection with safe
`errorCode`/detail; `skipped` was not produced in this run because AgentMail was
configured. Provider inbox presence was verified through the API, not by a
delivery webhook.

## Browser and accessibility validation (73/73 passed)

Final clean Playwright run (`browser-validation.json`, 73/73 passed) against the
local Vite app (`http://localhost:5173`) with the local API and isolated DB:

- Viewports: desktop 1366x900, tablet 820x1180, mobile 390x844.
- Auth: signed-out redirect to login, register via UI, session cookies
  (`cp_access` HttpOnly/Lax/`/`, `cp_refresh` HttpOnly/Strict/`/api/v1/auth`,
  `cp_csrf` readable/Lax; tokens absent from `document.cookie`), keyboard skip
  link, sign-out, protected redirect, sign-in returning to protected
  destination.
- Loading/empty/error states: Overview/Services/Incidents empty states; History
  loading state, empty state, simulated API 500 error state, and Retry recovery;
  Email delivery skeleton loading while status query pending; Alert settings
  empty delivery log.
- Alert settings UI: saved preferences (down/recovery toggles off, delivery
  address `cloudpulse@agentmail.to`), `AgentMail ready` status, `Send test email`
  from the UI returned accepted alert with provider message ID, toast wording
  `Test email accepted by AgentMail for cloudpulse@agentmail.to`, delivery log
  row `Test`, `[CloudPulse] Test alert`, `Accepted`, and honest detail
  `Accepted by AgentMail for delivery. Inbox delivery is not yet confirmed.`;
  `deliveredAt` stayed null; UI-triggered email was verified in the AgentMail
  inbox.
- Service lifecycle UI: create service via dialog pointing at controlled
  target, detail `Check now` transitions Operational -> Down with active
  incident banner -> Operational after recovery.
- Populated pages: Overview, Incidents (resolved incident, survives refresh),
  History (real Up and Down rows), Analytics (availability % breakdown, survives
  refresh), User settings (profile, survives refresh); 404 route and Back to
  workspace.
- Nested-route refresh verified for service detail, alerts settings, incidents,
  analytics, user settings, and service detail on mobile.
- Responsive navigation: tablet/mobile use drawer (`Open navigation`), drawer
  opens/closes and reaches Alert settings; sidebar hidden.
- No horizontal page overflow on any tested page at desktop/tablet/mobile.
- Basic accessibility on 8 pages x 3 viewports: exactly one `h1`, `main`
  landmark, skip link present on authenticated shell, `html[lang]`, no unnamed
  buttons/links, no unlabeled inputs (switch hidden inputs with
  `aria-hidden="true"` excluded).
- Zero uncaught page errors, zero unexpected console errors, zero unexpected
  failed network requests, zero unexpected HTTP >= 400 responses.
- All browser requests targeted `localhost:5173` only (Vite proxy to local API);
  no production hostname or `onrender.com` request.
- Screenshots captured in the session temp evidence folder: `desktop-overview.png`,
  `desktop-alert-settings.png`, `tablet-user-settings.png`,
  `tablet-services.png`, `mobile-overview.png`, `mobile-alert-settings.png`,
  `mobile-service-detail.png` (not committed).

### Browser harness notes (not product failures)

Earlier iterations of the validation script failed on test-side assumptions
(e.g. skip link exists only on the authenticated shell; refresh cookie is Strict
and scoped to `/api/v1/auth`; route heading exact-match; drawer has two
close-navigation controls; full-page `goto` aborted in-flight SPA queries with
`net::ERR_ABORTED`; repeated runs exhausted the in-memory auth/API/test-email
rate limiters, producing legitimate 429s). The harness was corrected to wait for
queries and state correctly; the final clean run above was 73/73 with zero
console/page/network errors after restarting the API process to reset in-memory
limiters. Earlier UI test-email sends are included in the 16 inbox messages.

## Automated checks (all passed)

| Command | Result | Notes |
| --- | --- | --- |
| `npm run typecheck` | Passed | Server and client `tsc --noEmit` |
| `npm run lint` | Passed | ESLint 0 problems |
| `npm run test:server` | Passed | 15 files / 191 tests |
| `npm run test:client` | Passed | 16 files / 77 tests |
| `npm run build` | Passed | Server TypeScript build + Vite production build |
| `npm run test:e2e` | Passed | 2/2 Chromium tests against isolated in-memory stack (API 5055, preview 4173, target 5099; 10.6 s) |
| `npm audit` | Passed | 0 vulnerabilities |

## Feature status summary

| Feature / requirement | Status | Evidence |
| --- | --- | --- |
| Local env loading, required variables, placeholder-only example, no secret leakage | Passed | 27/27 infra checks; `/alerts/status`; real sends; scans |
| Isolated DB `cloudpulse_local_test`, no production data touched | Passed | Index/collection checks; runtime URI override only |
| Full local stack start, health/readiness, single scheduler, outbox resume | Passed | Strict stack health 200; 1 scheduler start; outbox resume log count 1; proxy health 200 |
| Auth, sessions, cookies, CSRF, refresh rotation, logout/password invalidation | Passed | Strict suite 100/100; browser 73/73 |
| Dashboard metrics / populated Overview | Passed | Controlled analytics exact math; browser overview |
| Service CRUD, pause/resume, validation, ownership | Passed | Strict suite; controlled; browser UI lifecycle |
| Monitoring with controlled endpoints and real Mongo records | Passed | Scheduler/manual checks, 503/200/1300 ms behavior, stored check docs |
| Incidents down/recovery/dedupe and auto-resolve | Passed | Controlled 1 incident, dedupe, recovery in 5 s; direct DB 11/11; browser |
| Analytics math and trend buckets | Passed | Controlled exact totals; server tests for bucket semantics; browser |
| Alert preferences, test email, status semantics | Passed | Controlled user C/D; browser UI; failed-alert 8/8; outbox resume |
| Genuine AgentMail send, inbox inspection, content, down/recovery, dedupe, failed record | Passed | 16 inbox messages via official API; individual GET content checks; failed attempts added none |
| Two-user authorization isolation and cascade cleanup | Passed | Strict isolation; controlled user D cascade zeros |
| SSRF/URL policy, Helmet/CORS/CSRF, input validation, rate limits | Passed | Strict 100/100; 9 SSRF blocks; 429 observed for manual/auth/API limits |
| Browser desktop/tablet/mobile, refresh, states, console/network, accessibility | Passed | 73/73 browser checks; 7 screenshots; zero errors |
| Automated typecheck/lint/server/client/build/E2E/audit | Passed | Table above |
| Vercel/Render deployment | Not tested (intentionally out of scope) | No Vercel CLI commands or project linking run; Stage 14B pending approval |
| Provider `delivered` webhook status | Not tested / not implemented | `delivered` remains reserved; 0 delivered rows; `deliveredAt: null` |
| Non-Chromium browsers, load/soak tests | Not tested | Out of Stage 14A scope; Chromium only |

## Failures and blockers

- No functional failures in the final validation results.
- One environmental failure in the controlled API harness (inline direct-DB
  connect failed because of transient Atlas connectivity) was re-verified by the
  standalone direct-DB script: 11/11 passed.
- Blockers: none for Stage 14A. The current strict-mode local stack is running
  on `http://localhost:5173` / `http://localhost:5000` against
  `cloudpulse_local_test`.

## Readiness for Stage 14B (Vercel-only deployment)

> **Historical note:** this section records the Stage 14A hand-off before Stage 14B existed. Stage 14B was subsequently implemented and locally verified (see the next section); it used Vercel Schedules `schedule/v1beta` private functions instead of authenticated public cron endpoints, so no shared cron secret exists. No project was created/linked/deployed.

Stage 14A is complete and no deployment config was changed. The current API
still relies on an in-process monitoring scheduler and an in-process alert
outbox sweeper started from `server.ts`, so Stage 14B needs a serverless-safe
architecture before deploying:

- Express API exposed through Vercel Functions (same-origin `/api/*`), SPA
  static build + SPA fallback rewrite; remove the Render rewrite placeholder in
  `client/vercel.json` and do not use Render.
- Vercel Cron invokes authenticated monitoring-tick and outbox-sweep functions
  with bounded batches, execution-time limits and shared-secret protection;
  MongoDB atomic leases/claims prevent duplicate checks and duplicate alert
  deliveries across concurrent/overlapping invocations.
- Verify the current Vercel plan's cron frequency, duration and function limits
  before choosing schedules; ask the user before accepting a degraded schedule.
- Configure all secrets/environment variables server-side only (never
  `VITE_*` secrets); use the production Vercel origin for `CLIENT_ORIGIN`.
- Stop and ask the user for manual Vercel project creation/linking/team
  prompts; verify a preview deployment before the final production deploy via
  Vercel CLI, then update docs, run checks, and commit/push
  `feat(deployment): deploy CloudPulse on Vercel`.

## Stage 14B — Vercel-only serverless local compatibility (2026-12-18)

Stage 14B replaced the Render + Vercel split with a Vercel-only architecture and
verified it locally **without creating, naming or linking a Vercel project, without
reading `.env`, without configuration of production environment variables, and
without any deployment**.

### Architecture implemented

- Root `vercel.json` builds `server/dist` and `client/dist`, serves the SPA from
  `client/dist` with SPA fallback, rewrites `/api/(.*)` → `/api/index?__path=$1`,
  declares `api/index.mjs` (maxDuration 30 s), and declares two private scheduled
  functions via `experimentalTriggers: [{ "type": "schedule/v1beta" }]`:
  `api/monitor.mjs` (`cloudpulse-monitor`, `*/15 * * * *` UTC, jitter 15,
  maxDuration 300 s) and `api/alert-outbox.mjs` (`cloudpulse-alert-outbox`,
  `*/30 * * * *` UTC, jitter 15, maxDuration 300 s).
- `server/src/serverless/api.ts`: rewrite path restoration before Express
  (query preserved, traversal rejected), cached single-flight MongoDB connection
  with failure reset, non-health `503 DATABASE_UNAVAILABLE` when DB is down,
  honest health output; no in-process timers in the serverless API.
- `server/src/serverless/schedules.ts` + `schedule-run.model.ts`: CloudEvent
  validation through `@vercel/schedules`, unique `(schedule, executionId)` ledger
  with 7-day TTL and `completed`/`failed` statuses, bounded reusable monitoring
  tick and outbox tick with atomic leases, expiry recovery, stale-worker fencing,
  budget/max-item deferral and deterministic AgentMail idempotency keys;
  `accepted` is never marked `delivered`.
- `/api/health` and `/api/v1/alerts/status` expose schedule/outbox metadata and
  client UI displays hosted Hobby cadence notices honestly (monitoring best-effort
  ~15–30 min; outbox up to ~45 min delay; shorter intervals not honored hosted).
- Removed `render.yaml` and `client/vercel.json`; updated `.env.example` and the
  root `verify:vercel-local` script.

### Local validation executed (no Vercel CLI project commands)

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 16 files / **212 tests** (includes 21 new `serverless.test.ts` tests) |
| `npm run test:client` | ✅ 16 files / 77 tests |
| `npm run build` | ✅ server `tsc` + client Vite build |
| `npm run test:e2e` | ✅ 2/2 Playwright tests (Chromium, isolated stack) |
| `npm run verify:vercel-local` | ✅ **26/26** compatibility checks against actual `api/index.mjs`, `api/monitor.mjs`, `api/alert-outbox.mjs` and ephemeral MongoDB |
| `npm audit` | ✅ 0 vulnerabilities (`@vercel/oidc` overridden to `3.5.0`) |

The non-linking harness `scripts/verify-vercel-local.mjs` runs in a temp cwd with
all environment variables set explicitly (never reads `.env`), imports the real
built entry points, simulates the `/api/*` rewrite, and checks: health + schedule
metadata, traversal rejection, CORS allow/deny/preflight, auth/CSRF/cookies,
nested CRUD/query preservation, invalid CloudEvent `400`, valid schedule `200`,
duplicate `executionId` skipped, concurrent monitor invocations claiming a due
service exactly once, outbox queued → honest `skipped` / `deliveredAt: null`,
duplicate outbox execution not processing newly queued alerts, rate-limit `429`,
and the JSON `404` envelope.

### `vercel dev --local` environment limitation

Direct `vercel dev --local` / local schedule invocation through the Vercel CLI
could not run on this Windows host: the CLI cache builder step failed with `EPERM`
creating a symlink under `C:\Users\Ares\AppData\Local\com.vercel.cli\Cache\builders-vlt\...`
because the account lacks `SeCreateSymbolicLinkPrivilege`. This is an environment
limitation, not an application or project-linking failure. No project was linked
and any `.vercel` metadata was removed. The actual handlers were therefore exercised
by the non-linking harness and the Vitest suites; real Vercel CLI preview/production
verification remains pending manual project creation by the user.

### Not yet verified (requires manual Vercel project creation)

- Actual Vercel project build/linking, cloud `/api/*` rewrite proxy, real Schedules
  dispatch/CloudEvent delivery and timeout behavior, Atlas connectivity from Vercel
  Functions, production `X-Forwarded-For` behavior for `TRUST_PROXY_HOPS=1`, and
  AgentMail sends from the deployed Vercel origin.
- **No Vercel project was created, named or linked automatically; no production
  environment variables were set in Vercel; no preview or production deployment was
  executed.** Manual project creation/name by the user is the next required gate,
  followed by preview verification before any production deploy with explicit
  confirmation.
