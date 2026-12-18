# CloudPulse — Repository Audit & Initial Architecture (Stage 00)

## 1. Repository audit (2026-12-17)

| Item | Finding |
| --- | --- |
| Local directory | `E:\Projects\CloudPulse` |
| Git state before Stage 00 | No `.git` directory present locally; GitHub remote `ToTheBlankWorld/CloudPulse` existed but was **empty** (`isEmpty: true`, no commits) |
| Action taken | `git init -b main`, remote `origin` added over HTTPS (`https://github.com/ToTheBlankWorld/CloudPulse.git`), `gh auth setup-git` configured credential helper |
| Existing local files | `atlas-credentials.env` only (sensitive; ignored by Git) |
| Node.js | v26.13.0 |
| npm | 11.20.0 |
| Git | 2.56.0.windows.4 |
| GitHub CLI | Authenticated as `ToTheBlankWorld` (HTTPS) |
| Code0 extension | `frigga.code0` v2.3.4 installed in VS Code |
| MongoDB Atlas | Connection verified with a real `ping` against database `cloudpulse`; cluster `cluster0.gjftomx.mongodb.net` reachable |
| Deployment credentials | No Vercel / SMTP credentials present in the environment at audit time |

## 2. Environment configuration

- `atlas-credentials.env` contains `MONGODB_USERNAME`, `MONGODB_PASSWORD` and `MONGODB_URI` (values wrapped in quotes, password contains special characters).
- `.env` was generated programmatically: values unquoted, username/password percent-encoded with `encodeURIComponent` (never double-encoded), database name set to `cloudpulse`, connection options `retryWrites=true&w=majority`.
- Original variables (`MONGODB_USERNAME`, `MONGODB_PASSWORD`) are preserved in `.env` for reference but are not used by the application at runtime.
- Random 96-hex-character JWT secrets were generated locally for access and refresh tokens.
- `.gitignore` ignores `.env`, `.env.*` (except `.env.example`) and `atlas-credentials.env`. `.env.example` contains placeholders only.

### Atlas network access note

The user's Atlas cluster is configured with `0.0.0.0/0` network access for development. This allows connections from any IP and is **not recommended for production**. Recommended production posture: restrict Atlas access to the backend host's static egress IPs or use PrivateLink. Note that Vercel Hobby does not provide fixed egress IPs; static egress allowlisting requires a plan/feature that provides it (or PrivateLink). Reviewers never connect to MongoDB directly; the React client only talks to the CloudPulse API.

## 3. Target architecture — modular monolith (MERN)

```
CloudPulse/
├── client/                 React 19 + TypeScript + Vite + Tailwind + shadcn-style UI
│   └── src/{app,components,features,hooks,lib,services,types,styles}
├── server/                 Node.js + Express 5 + TypeScript + Mongoose + MongoDB
│   └── src/{config,middleware,modules/{auth,users,services,monitoring,incidents,analytics,alerts},database,utils,app.ts,server.ts}
├── docs/{architecture,development,testing,security,deployment,code0}
├── screenshots/            Real screenshots captured from the running app
├── scripts/                Seed / screenshot / e2e helper scripts
├── .env / .env.example / .gitignore
└── package.json            npm workspaces (client, server) + root scripts
```

### Backend module boundaries

Each module owns its routes, controller, service (business logic), Mongoose model and Zod validators:

| Module | Responsibility |
| --- | --- |
| `auth` | Registration, login, logout, refresh, HttpOnly cookie sessions, CSRF bootstrap |
| `users` | Profile, password change, alert preferences |
| `services` | CRUD for monitored services, ownership enforcement, search/filter/pagination |
| `monitoring` | SSRF-safe HTTP checker, scheduler/worker, check persistence, manual check |
| `incidents` | Incident lifecycle (open → acknowledged → resolved), deduplication, history |
| `analytics` | MongoDB aggregation pipelines for availability, response times, trends, service summaries |
| `alerts` | Alert preferences evaluation, email provider boundary, delivery log & dedupe |

Cross-cutting concerns (`config/env.ts`, `config/logger.ts`, `middleware/*`, `database/connection.ts`) are injected/imported downward only: routes → middleware → controllers → services → models. Controllers never contain business logic; models never import controllers.

### Data model (initial)

- **User** — email (unique), name, passwordHash, role, tokenVersion, alertPreferences.
- **Service** — owner, name, url, intervalSec, timeoutMs, slowThresholdMs, monitoringEnabled, status (`unknown|operational|degraded|down|paused`), last check snapshot, consecutive failure/success counters, nextCheckAt.
- **CheckResult** — service, owner, timestamp, status, statusCode, responseTimeMs, error, errorType; TTL index for retention.
- **Incident** — service, owner, status, active flag (partial unique index for dedupe), startedAt, acknowledgedAt/By, resolvedAt/By, durationSec, failureReason, failureCount, lastError.
- **Alert** — owner, service, incident, type (`down|recovery|test`), channel, recipient, status (`sent|failed|skipped`), provider, detail; unique (incident, type) for dedupe.

### Key architectural decisions

1. **Background monitoring lives in the backend process** (single scheduler instance per deployment) using atomic claim of due services (`findOneAndUpdate` on `nextCheckAt`), bounded concurrency and per-service in-flight guards. The UI polls the API; it never drives monitoring.
2. **SSRF protection is enforced at connection time** via a custom DNS `lookup` in `http.request` that validates every resolved IP against private/reserved ranges, re-validating on each redirect (max 3). URL syntax validation alone is not trusted.
3. **Cookie-based JWT auth** (`HttpOnly`, `SameSite`, `Secure` in production) with a double-submit CSRF token header, short-lived access tokens (15 min) and rotating refresh tokens (7 days) invalidated through `tokenVersion`.
4. **No fabricated data** — every metric is computed by MongoDB aggregation over persisted check results; empty states are displayed when no data exists.
5. **Real-time-ish UX** via TanStack Query polling (10–15 s); no WebSocket infrastructure needed at this scale.
6. **Deployment (initial Stage 00 note; superseded by Stage 14B):** static SPA (Vercel) + single Node backend host + existing Atlas cluster. Host choice must account for the background worker (free instances that sleep pause in-process monitoring). Stage 14B replaced this split with a **Vercel-only serverless architecture**: static SPA + Express API via a Vercel Function (`api/index.mjs`) + private Vercel Schedules `schedule/v1beta` functions for monitoring (`api/monitor.mjs`) and the alert outbox (`api/alert-outbox.mjs`) with bounded leased ticks, execution-id idempotency and a cached MongoDB connection — no permanent Express process or `setInterval` in production, and no Render configuration. See `docs/deployment/deployment-guide.md`.

### External dependencies & deployment requirements

- MongoDB Atlas cluster (existing) with `cloudpulse` database.
- Node.js runtime ≥ 22 on the build/local host (Vercel Functions run on the project's configured Node 22+ runtime).
- HTTPS termination by the hosting provider (required for `Secure` cookies); on Vercel the SPA and `/api/*` share one origin, so cookies stay first-party.
- Optional AgentMail API key for email alerts (feature degrades honestly to `skipped` without it).
- Vercel account/team with Schedules enabled (beta) for the private scheduled functions; manual project creation by the user is required before any linking/deployment.
