# Local Production-Like Validation (Stage 14A), Vercel Compatibility (Stage 14B), Vercel Preview Verification (Stage 14C), Production Live Verification (Stage 14D) and Email-OTP Production Verification (Stage 15)

Date: 2026-12-18 (local runs; Stage 14C appended the same day); Stage 14D and Stage 15 appended 2026-12-19
Scope: The Stage 14A section below validates the full CloudPulse stack locally against an
isolated MongoDB Atlas database and the real AgentMail API using the local
`.env` configuration. **No Vercel CLI command, project creation, project
linking or deployment was executed during Stage 14A.** At the time of that run, Stage 14B
(Vercel-only serverless preparation) had not started; Stage 14B was completed later
the same day with no project creation, linking or deployment. Stage 14C (appended at the
end) subsequently created and linked the `cloudpulse` Vercel project with explicit user
approval, configured Preview-only environment variables, deployed a Preview and verified
DB-independent behavior; live DB-backed verification was **blocked** by Atlas TLS rejection at that time. Stage 14D (appended at the end, 2026-12-19) resolved that blocker, configured Production with explicit user approval, fixed two remaining client issues, and live-verified Production (103/103 API checks, 34/34 browser checks). Stage 15 (appended at the end, 2026-12-19) deployed email-OTP account registration to Production as `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` and live-verified health, the `202` registration start with no auth cookies, the OTP screen, and AgentMail inbox receipt.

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
- **No Vercel project was created, named or linked automatically during Stage 14B; no production
  environment variables were set in Vercel; no preview or production deployment was
  executed.** Manual project creation/name by the user was the next required gate; that gate
  was passed in Stage 14C with explicit approval (see below).

## Stage 14C - Vercel Preview deployment & live verification (2026-12-18, historical: blocked at the time by Atlas TLS rejection)

> **Update (2026-12-19):** Atlas connectivity was later restored and Stage 14D configured and live-verified Production (see the Stage 14D section at the end). The Preview stable alias remains at `4670d12` with the DB-independent checks below; DB-backed Preview verification was not separately re-run.

**Status: ⚠️ BLOCKED — not passed.** With explicit user approval the `cloudpulse` Vercel
project was created and linked, Preview-only environment variables were configured, a
Preview deployment was built and published, and DB-independent behavior was verified.
Live DB-backed verification could not run because MongoDB Atlas rejects TLS handshakes on
all three cluster shards. Stage 14D/Production configuration and release were not started.
The one bootstrap Production deployment that Vercel required to unlock Preview is
intentionally unconfigured/unverified and is **not** a production release.

### Authorization boundaries observed

- Approved and performed: inspect Vercel auth/team; create/link project `cloudpulse`;
  connect GitHub; root `./`; Node 22+; `npm ci`; configure Preview env vars; deploy and
  verify Preview; safe fixes with tests; docs; commit/push. The user separately approved
  **only** the initial bootstrap Production deployment required because Vercel assigns a
  new project's first deployment to Production.
- Not performed: Production env configuration (0 Production project entries), verified
  Production release, DNS/domain changes, deleting projects/deployments, promoting Preview,
  changing Atlas users/network rules/data, alerts to unrelated recipients, disabling
  Deployment Protection or other security controls, exposing secrets, or putting secrets
  in `VITE_*`.
- Secret handling: API keys, Mongo credentials, JWT secrets, bypass secrets and tokens were
  never printed, logged, staged or committed. The temporary Vercel automation bypass secret
  created by the CLI for verification was revoked afterwards.

### Project, GitHub link and deployments

| Item | Verified state |
| --- | --- |
| Vercel project | `cloudpulse` (`prj_QyV0pMIAMywQSAuIxZkT4VBLIyUv`), team `blankusers-projects` (`team_ExFOicICAHCUV5eGSydLjwg4`), Hobby plan, framework `vite`, Node `22.x`, root `./`, local repo linked |
| GitHub link | `ToTheBlankWorld/CloudPulse`, production branch `main` |
| Git deployment guard | `vercel.json` `"git": { "deploymentEnabled": false }` (commits `977616f`, `d081fd5`) so pushes cannot trigger automatic deployments until release plumbing is explicitly enabled |
| Preview build fix | `installCommand: "npm ci --include=dev"` (commit `81b46e2`); Preview-scoped `NODE_ENV=production` made plain `npm ci` omit build devDependencies; harness checks 26 → 28 |
| Preview origin fix | `resolveClientOrigins` (`server/src/config/env.ts`, commit `4670d12`) trusts `VERCEL_URL`/`VERCEL_BRANCH_URL` only when `VERCEL_ENV=preview`; configured `CLIENT_ORIGIN` stays first; Production/development remain explicit; `server/tests/unit/env.test.ts` (3 tests) |
| Preview deployment | `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG`, READY, Preview target, commit `4670d12`, stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` |
| Branch Preview deployment | `dpl_DtfcQ16mmXngw2iLjtnCQwkG5Vk4`, READY, Preview target (`target: []`), from local branch `stage14c-preview` at `4670d12`, URL `https://cloudpulse-qikxaprf3-blankusers-projects.vercel.app` |
| Bootstrap Production deployment | `dpl_7HPAhfNBtYRWmMdKFaBsDmfD8PnP`, READY, URL `https://cloudpulse-8d4cfix92-blankusers-projects.vercel.app`, alias `https://cloudpulse-gilt.vercel.app`; **Production has 0 project env vars**; auto-created Production schedules have failed invocations (monitor: 4/4 failed, error rate 1, avg ~10.9 s); not a release |
| Deployment Protection | `ssoProtection.deploymentType = "all_except_custom_domains"`; direct Preview request without bypass returns `302` to Vercel SSO; temporary `automation-bypass` revoked (`protectionBypass` count 0) |

### Preview environment and database isolation

- `vercel env ls --json`: **30 project entries, all Preview-scoped**; Production has **0**
  project entries; no `VITE_*` keys exist.
- Preview values verified: `NODE_ENV=production`, `LOG_LEVEL=info`, `COOKIE_SECURE=true`,
  `TRUST_PROXY_HOPS=1`, `RATE_LIMIT_ENABLED=true`, `AUTH_RATE_LIMIT_MAX=30`,
  `API_RATE_LIMIT_MAX=600`, `MONITOR_ALLOW_PRIVATE_TARGETS=false`,
  `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true`,
  `CLIENT_ORIGIN=https://cloudpulse-preview-blankusers-projects.vercel.app`, and schedule/
  tick/outbox metadata values.
- Sensitive values (never displayed): `MONGODB_URI` targets the isolated database
  `/cloudpulse_preview` (never `cloudpulse`); `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`
  are fresh and distinct; `AGENTMAIL_API_KEY` is present. `vercel env pull --environment
  preview` returned `[SENSITIVE]` placeholders for secrets (51 total keys including
  system/injected keys, zero `VITE_*`).

### Preview static / DB-independent verification (20/22 passed)

Protected-Preview checks passing:

- SPA HTML, built assets and CSS served; baseline static security headers present; no
  `localhost` or secret markers in HTML/assets.
- Deep-link and nested-route SPA fallback returns the SPA (`200` HTML), not a Vercel 404.
- `/api/*` rewrite reaches the Express API/health; health payload shape and redaction
  correct; Helmet headers present; no `X-Powered-By`.
- Stable Preview origin and Vercel-provided immutable Preview origin accepted by
  CORS/CSRF origin checks; disallowed origin rejected with `403 ORIGIN_NOT_ALLOWED`;
  CORS preflight for the Preview origin works.
- Unknown nested API route returns JSON `404`; nested `/api/v1/services` reaches Express;
  path traversal attempt rejected; malformed JSON returns `400 MALFORMED_JSON` without
  stack trace.

Failures (both caused by unreachable database):

- `GET /api/v1/auth/csrf` returned `503` and no cookie.
- Direct-origin CSRF check returned `503`.

Health observations through the protected Preview: at `10:23:39Z` and `10:46:01Z`,
`GET /api/health` returned `503` with `status: "degraded"`, `environment: "production"`,
`database: "disconnected"`, and honest schedule metadata (`*/15 * * * *` monitoring,
`*/30 * * * *` outbox, jitter 15, hosted cadence summaries).

### Preview Schedules inspection

`vercel schedules list --user 5oMHBdMJCmZwpzNMYEn4IXo9 --git-branch stage14c-preview --scope blankusers-projects --json`
returned two static Preview schedules, both `state: "inactive"` (Preview default),
`timezone: "UTC"`, `jitter: 15`:

| Name | Cron | Target | Id | State |
| --- | --- | --- | --- | --- |
| `cloudpulse-monitor` | `*/15 * * * *` | `api/monitor` | `sch_01MA495HVQE5J4CFDAYD1H35NX` | inactive |
| `cloudpulse-alert-outbox` | `*/30 * * * *` | `api/alert-outbox` | `sch_01MA495HVRQK5QTPS6YQ848GK1` | inactive |

Preview schedule dispatch was **not invoked or evidenced**.

### Atlas TLS blocker (evidence)

- User confirmed: Connect dialog hostname matches `cluster0.gjftomx.mongodb.net` exactly;
  the `0.0.0.0/0` network rule is Active in that same project; the cluster is running;
  Atlas Data Explorer can browse collections; user re-saved network access and asked to
  retry.
- Diagnostics: SRV shard hosts `ac-vt8xhuf-shard-00-00/01/02.gjftomx.mongodb.net:27017`
  resolve to `159.41.224.195` / `.179` / `.173`; TCP connects succeed, but TLS handshakes
  fail with `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR` (SSL alert 80) on all three shards from
  the local host, from the Vercel Preview function (`database: "disconnected"`), and from
  independent external probes. A 15-minute background probe (60 attempts, 10:55–11:11 UTC)
  and a direct probe at `2026-12-18T11:11:36Z` still failed on all three shards. The Atlas
  status page was operational. The agent made no Atlas network/user/data changes.

### Items NOT verified because of the Atlas block

- Preview health with `database: "connected"`.
- CSRF/cookies, registration, login, refresh, logout, profile/password change, ownership
  isolation, validation and live rate-limit `429`.
- Service CRUD, monitoring/leases/concurrency, incidents/dedupe/recovery, analytics and
  live SSRF checks.
- AgentMail authentication, acceptance, message formatting, idempotency, failure handling,
  honest statuses and inbox verification from the Preview.
- Preview schedule dispatch/CloudEvent execution and outbox delivery.
- Desktop/tablet/mobile live browser flows and screenshots.
- Prepared live API/browser verification harnesses remain in the session temp folder and
  are not committed.

### Stage 14C automated validation (commit `4670d12`)

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 17 files / **215 tests** |
| `npm run test:client` | ✅ 16 files / 77 tests |
| `npm run build` | ✅ server `tsc` + client Vite production build |
| `npm run test:e2e` | ✅ 2/2 Playwright tests (Chromium, isolated stack) |
| `npm run verify:vercel-local` | ✅ **28/28** compatibility checks (adds `installCommand --include=dev` and `git.deploymentEnabled: false`) |
| `npm audit` | ✅ 0 vulnerabilities |

### Stage 14C outcome and next step

Stage 14C was **blocked** at the time, not passed. Under explicit user approval, Stage 14D subsequently configured Production, deployed Releases, fixed the remaining client issues, and passed live Production verification as documented below.

## Stage 14D - Production configuration, fixes & live verification (2026-12-19, PASSED)

**Status: ✅ PASSED.** With explicit user approval Production was configured and released, and live verification against `https://cloudpulse-gilt.vercel.app` passed **103/103 API checks** and **34/34 browser checks** directly without a protection bypass.

### Production environment and isolation

- `vercel env ls --json`: 60 total project entries - **30 Production-scoped** and **30 Preview-scoped**, 4 sensitive each (`MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AGENTMAIL_API_KEY`) and **0 `VITE_*`** keys.
- Database isolation enforced: local `.env` `cloudpulse`, Preview `cloudpulse_preview`, Production dedicated `cloudpulse_production`. Production has fresh Production-only JWT secrets.
- Production values verified (secrets never printed): `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=1`, `RATE_LIMIT_ENABLED=true`, `AUTH_RATE_LIMIT_MAX=30`, `API_RATE_LIMIT_MAX=600`, `MONITOR_ALLOW_PRIVATE_TARGETS=false`, monitoring/outbox limits and schedules (`*/15 * * * *` monitoring, `*/30 * * * *` outbox, jitter 15), `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true`, `CLIENT_ORIGIN=https://cloudpulse-gilt.vercel.app,https://cloudpulse-blankusers-projects.vercel.app`.

### Production deployments and protection

| Item | Verified state |
| --- | --- |
| Latest Production deployment | `dpl_AGFG3gbpkzc6R4YCqphtH7Jtowqu`, READY, created 2026-12-19T04:04:56Z, commit `1030424`, URL `https://cloudpulse-oerx5iahe-blankusers-projects.vercel.app`, aliases `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app` |
| Earlier Production releases in stage | `dpl_62HfMtPdj7wHvyhr51hGciGAnBHn` (`c038fad`), `dpl_FAwJVRBJBa1K7pzFjxtoji7PoGVQ` (`0af4f3c`) |
| Deployment Protection | Still enabled: `ssoProtection.deploymentType = "all_except_custom_domains"`, project `protectionBypass` count 0; Production alias verified directly without bypass |
| Git deployments | `vercel.json` retains `git.deploymentEnabled: false` |
| Health | `GET /api/health` `200` with `status: "ok"`, `environment: "production"`, `database: "connected"`, schedule metadata (`*/15` monitor, `*/30` outbox, jitter 15) |
| Schedules | Both static Production schedules `active`: `cloudpulse-monitor` id `sch_01MA47G84M3WFGTW5SDHW36EFN`, `cloudpulse-alert-outbox` id `sch_01MA47G84K2648WPCYWHBVJR20`, timezone UTC, jitter 15 |
| Observed dispatch | Real `cloudpulse-monitor` Production dispatch in function logs: 04:00 UTC window executed at 04:11 UTC, MongoDB connected, 29 services claimed/completed, 0 failed. Actual `cloudpulse-alert-outbox` scheduled dispatch not yet observed in logs (endpoint/idempotency/lease covered by tests) |

### Client fixes during Stage 14D

- `c038fad` - mobile overflow fixed by restoring base `grid-cols-1` (`repeat(1, minmax(0,1fr))`) on `grid gap-4` containers; logout refetch burst addressed while retaining `query.reset()`/`cache.remove()` cleanup in `applySession`.
- `1030424` - logout in-flight abort race fixed: `abortActiveRequests()` + per-request AbortController/session controller in `client/src/services/api.ts`; `logout()` in `client/src/features/auth/auth-context.tsx` awaits `queryClient.cancelQueries()`, calls `abortActiveRequests()`, then `authApi.logout()` in `try/finally` with `applySession(null)`. Regression tests in `client/src/services/api.test.ts` and `client/src/features/auth/auth-context.test.tsx`.

### Production live API verification (103/103)

Run 2026-12-19T04:08:00Z-04:09:48Z against `https://cloudpulse-gilt.vercel.app`; evidence kept in session temp `stage14d-live-api-evidence.json`.

- Health/database connected, honest Hobby schedule metadata, Helmet headers, no `X-Powered-By`, no credential/Mongo/stack leakage.
- CSRF bootstrap (64-hex token + readable Secure SameSite=Lax cookie), CORS allow for Production origins with credentials, preflight success, disallowed Origin `403 ORIGIN_NOT_ALLOWED`.
- Unauthenticated `/services` `401 UNAUTHENTICATED`, unknown nested API route JSON `404 NOT_FOUND`, malformed JSON `400 MALFORMED_JSON` without stack, rewritten traversal attempt JSON `404`.
- Registration returns PublicUser without hashes/tokens; HttpOnly Secure SameSite=Lax access cookie (Path `/`); HttpOnly Secure SameSite=Strict refresh cookie (Path `/api/v1/auth`); CSRF cookie rotation; duplicate registration `409 EMAIL_IN_USE`; strict validation.
- Login, authenticated `/auth/me`, unauthenticated `/auth/me` `401`, refresh rotation and replay rejection, logout revocation, password-change session revocations.
- Profile and alert-preference updates, 11 SSRF/URL-policy blocks, cross-user ownership isolation, service CRUD/pause/resume, live manual checks.
- Incidents open/dedupe/auto-resolve/manual-resolve; analytics exact math and UTC trends; alert honesty (`queued`/dedupe semantics, `deliveredAt: null`).
- AgentMail test email accepted (provider message id recorded) and independently verified in the `cloudpulse@agentmail.to` inbox via the official API; delivery-log row persisted as `accepted`.
- Manual-check rate limit hit `429` (30 requests).

### Production live browser verification (34/34)

Run 2026-12-19T04:06:59Z-04:07:52Z across desktop 1366x900, tablet 820x1180 and mobile 390x844; evidence kept in session temp `stage14d-live-browser-evidence.json` with 21 screenshots in `stage14d-browser-evidence/`.

- Signed-out protected route redirects to `/login`; register page and UI registration land on Overview.
- Authenticated shell has `lang`, title, `main` landmark, labeled primary nav and skip link; first keyboard Tab focuses Skip to content.
- No desktop horizontal overflow on Overview, Services, History; mobile/tablet overflow checks pass.
- UI creates two services via Add service dialog; Service detail Check now records operational up (`HTTP 200`) and failing down check with active incident; incident acknowledgement updates badge.
- Refreshing a nested service route preserves authenticated session and data.
- History lists both services; Analytics renders computed overview and per-service breakdown.
- Alert settings UI saves preferences, shows AgentMail ready with delivery address, Send test email reports AgentMail acceptance and records Accepted in delivery log.
- User settings shows current profile values; profile edit persists across reload; populated Overview and mobile drawer navigation verified.
- Zero console errors, zero page errors, zero failed same-origin requests, zero unexpected 4xx/5xx responses; only whitelisted signed-out `/auth/me` and `/auth/refresh` 401s were observed.

### Stage 14D full automated validation (commit `1030424`, 2026-12-19)

| Check | Result |
| --- | --- |
| `npm run typecheck` | ✅ server + client |
| `npm run lint` | ✅ 0 problems |
| `npm run test:server` | ✅ 17 files / **215 tests** |
| `npm run test:client` | ✅ 16 files / **80 tests** |
| `npm run build` | ✅ server `tsc` + client Vite production build |
| `npm run test:e2e` | ✅ 2/2 Playwright tests (Chromium, isolated stack) |
| `npm run verify:vercel-local` | ✅ **28/28** compatibility checks |
| Production live API | ✅ **103/103** |
| Production live browser | ✅ **34/34** |
| `npm audit --omit=dev` | ✅ 0 vulnerabilities |

### Honest residual items

- Preview stable alias `https://cloudpulse-preview-blankusers-projects.vercel.app` remains at `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) with earlier 20/22 DB-independent checks; DB-backed Preview verification was not separately re-run after Atlas recovered, and Preview does not include `c038fad`/`1030424`.
- Actual Production `cloudpulse-alert-outbox` scheduled dispatch has not yet been observed in Vercel logs.
- Production contains test users/services/checks/incidents/alerts created during verification (cleanup pending); test emails went only to `cloudpulse@agentmail.to`.
- Atlas development user still has `atlasAdmin`; a least-privilege `readWrite` user scoped to required databases is recommended. Atlas network access remains `0.0.0.0/0` (Hobby has no fixed egress IPs).
- Provider `message.delivered` webhook evidence is not implemented; `delivered` remains reserved. Non-Chromium browsers and load/soak testing remain unverified.

## Email-OTP Registration Local Update (Stage 15, 2026-12-19)

- **Scope:** account creation now uses a two-step AgentMail email-OTP flow (`POST /api/v1/auth/register` → 202 pending challenge, no user/session/cookies; `POST /api/v1/auth/register/verify` → 201 user + cookies). This update was initially local-only during Stage 15 development, then committed as `a3fb83e` and deployed to Production as `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f` (see the Production section below).
- **Security controls verified by automated tests:** HMAC-SHA256 OTP hash bound to normalized email, timing-safe compare, 10-minute expiry, 60-second resend cooldown, 5-attempt cap, atomic single-use consumption under concurrency, 503 `EMAIL_UNAVAILABLE`/`EMAIL_DELIVERY_FAILED` without creating a user, transactional sender independent of `ALERT_EMAIL_ENABLED`, strict Zod validation, unchanged CSRF/Origin/auth rate-limit protections.
- **Isolation:** no real AgentMail OTP email is sent by automated/E2E/verify-local runs. The isolated E2E stack swaps only the OTP sender via `scripts/e2e-api-entry.mjs` and exposes the captured code on loopback `/__otp`; `scripts/verify-vercel-local.mjs` uses an in-process capture sink. No production OTP bypass exists.
- **Verification (real local runs):** `npm run typecheck` ✅; `npm run lint` ✅ 0 problems; `npm run test:server` ✅ 17 files / 224 tests; `npm run test:client` ✅ 16 files / 85 tests; `npm run build` ✅; `npm run test:e2e` ✅ 2/2 Chromium (OTP verification lands on Overview with no ErrorBoundary fallback or uncaught page errors); `npm run verify:vercel-local` ✅ 29/29; `npm run screenshots` ✅ 13 PNGs including the OTP verification step; `npm audit --omit=dev` ✅ 0 vulnerabilities.

## Stage 15 Production Deployment & Live Verification (2026-12-19, PASSED)

**Status: ✅ PASSED.** With explicit user authorization, Stage 15 (commit `a3fb83e`) was deployed to Production and live-verified against `https://cloudpulse-gilt.vercel.app` directly without a protection bypass. Production account creation was intentionally not completed to avoid leaving a live test user; the pending signup expires via its 10-minute TTL.

### Production deployment and environment

| Item | Result |
| --- | --- |
| Deployment | `dpl_EZp9PUgfv4b5nxSXW3Mk3YKs6e3f`, READY, commit `a3fb83e` (`feat(auth): add AgentMail OTP signup flow; polish README`), created 2026-12-19T06:31:00Z (build ~40 s) |
| URLs | `https://cloudpulse-faem6bagp-blankusers-projects.vercel.app`, aliased to `https://cloudpulse-gilt.vercel.app` and `https://cloudpulse-blankusers-projects.vercel.app` |
| Functions built | `api/index` (2.32 MB), `api/monitor` (1.74 MB), `api/alert-outbox` (1.74 MB) |
| Deployment Protection | Still enabled (`all_except_custom_domains`, project `protectionBypass` count 0); custom alias verified without bypass |
| Git deployments | `vercel.json` retains `git.deploymentEnabled: false` |
| Production env | 30 entries, 4 sensitive (`MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AGENTMAIL_API_KEY`), 0 `VITE_*`; `AGENTMAIL_API_KEY` refreshed from local `.env` via stdin (never printed), `AGENTMAIL_INBOX_ID=cloudpulse@agentmail.to`, `ALERT_EMAIL_ENABLED=true` |
| Preview | Not redeployed in Stage 15; stable alias remains at `dpl_3uTN6wZw9LjKFHjokDrMA4iM9iqG` (commit `4670d12`) |

### Production live verification

- **Health:** `GET https://cloudpulse-gilt.vercel.app/api/health` → `200`, `status: "ok"`, `environment: "production"`, `database: "connected"`, schedule metadata present (`*/15 * * * *` monitoring, `*/30 * * * *` alert outbox, jitter 15); timestamp `2026-12-19T06:31:57.477Z`.
- **Live browser `/register` → OTP step (Chromium):** page loaded the `Create your CloudPulse account` form; submitting `cloudpulse@agentmail.to` with a random password produced `POST /api/v1/auth/register` → `202` with `verificationRequired: true`, `email: "cloudpulse@agentmail.to"`, `expiresAt: "2026-12-19T06:43:28.540Z"`, `resendAvailableAt: "2026-12-19T06:34:28.540Z"`, and **no** `cp_access`/`cp_refresh` cookies (neither in `Set-Cookie` nor in browser storage state). The deployed SPA rendered the `Verify your email address` screen, the delivery note for `cloudpulse@agentmail.to`, the `Verification code` input, `Verify and create account`, and `Resend code in 60s`. Zero page errors, zero failed requests, zero auth cookies.
- **AgentMail OTP delivery:** official API `GET https://api.agentmail.to/v0/inboxes/cloudpulse%40agentmail.to/messages?limit=10` returned `200`; the newest message was `"Your CloudPulse verification code"` from `AgentMail <cloudpulse@agentmail.to>` to `cloudpulse@agentmail.to` at `2026-12-19T06:33:29.159Z`, confirming the Production transactional OTP sender delivered to the inbox. The OTP value was not recorded in docs/logs.
- **Not completed on Production:** entering the OTP to create the account. This was deliberate to avoid adding a live test user to `cloudpulse_production`; the pending challenge expires via the 10-minute TTL (`expiresAt` above). The verify step (`201` + session cookies) is covered by server integration tests, Playwright E2E against an isolated stack, and `verify:vercel-local` against the actual Vercel entry points.
- **Local automated validation on `a3fb83e`:** `npm run typecheck` ✅; `npm run lint` ✅ 0 problems; `npm run test:server` ✅ 17 files / 224 tests; `npm run test:client` ✅ 16 files / 85 tests; `npm run build` ✅; `npm run test:e2e` ✅ 2/2; `npm run verify:vercel-local` ✅ 29/29; `npm run screenshots` ✅ 13 PNGs; `npm audit --omit=dev` ✅ 0 vulnerabilities.

### Residual notes

- Rotate the AgentMail API key that was supplied in chat as a credential-hygiene step.
- Stage 14C/14D Production test users/services/checks/incidents/alerts remain in `cloudpulse_production` (cleanup pending); the Stage 15 pending signup expires automatically.
- Actual Production `cloudpulse-alert-outbox` scheduled dispatch has not yet been observed in logs.
- Preview remains on `4670d12` and predates Stage 15; it was not separately redeployed or re-verified.
