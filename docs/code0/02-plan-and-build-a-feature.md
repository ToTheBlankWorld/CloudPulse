# Activity 02 — Plan a Change (Planned Mode & Tasks)

**Code0 capability exercised:** Plans & Tasks, conversation modes (**Planned** first, then **Normal/Coffee** to execute if you choose), plan questions and approval, allowed commands.

**Code0 run status:** ⏳ Not executed in Code0. This file contains the playbook, a copy-paste prompt, and an independent reference plan for a real but **not implemented** CloudPulse enhancement.

---

## Playbook (run this in VS Code with Code0)

### Suggested change to plan

**Per-service maintenance windows:** during a scheduled window, CloudPulse keeps probing and recording check results, but failed checks do not open new incidents (and no down/recovery alert emails are sent), so planned work does not page the operator.

This is deliberately sized to cross backend model → validators → check pipeline → alerts → client UI → tests, which gives the planner real questions to settle.

### Steps

1. In **CodeZero: Chat**, switch the mode to **Planned** (plan only — nothing in the repository is touched until you approve).
2. Send the prompt below.
3. Answer the plan's questions. Recommended answers are in the *"Design questions"* section of the reference plan so you can compare them with what Code0 proposes.
4. Review the proposed phases, tasks and allowed commands. Adjust commands so they are limited to the repository's safe scripts (`npm run typecheck`, `npm run lint`, `npm run test:server`, `npm run test:client`, `npm run build`, Playwright via `npm run test:e2e`).
5. Approve the plan. Do **not** let the plan run automatically if you want to compare it with the reference first.
6. Optional: create a branch (for example `feat/service-maintenance-windows`) and let Code0 execute one task at a time, reviewing each diff and commit.
7. Record: number of phases/tasks, questions asked, commands allowed, what you changed in the plan before approving.

### Prompt to paste into Code0 (Planned mode)

```text
Plan (do not implement yet) a "per-service maintenance windows" feature for CloudPulse.

Goal: an operator can put one monitored service into maintenance until a chosen UTC timestamp. While maintenance is active for that service:
- checks still run on schedule and manual checks still work;
- every check result and the service status snapshot are recorded as today;
- a failing check does NOT open a new incident and does NOT send a down alert email;
- no recovery alert email is sent for incidents resolved during maintenance;
- existing active incidents are neither hidden nor auto-resolved by the maintenance flag itself.

Constraints:
- Follow the existing module structure (services, monitoring, alerts, incidents) and Zod strict validation.
- Keep ownership scoping: only the service owner can set or clear maintenance.
- Keep the honest-data rule: never hide or rewrite recorded check results or the real status.

Produce a plan with: phases and tasks with subtasks, files/symbols each task touches, the questions that must be settled before coding, the exact allowed commands (safe repo scripts only), acceptance criteria, and the test list (server integration, client component, E2E if appropriate).
```

### Evidence to capture

- [ ] Screenshot of the plan view (phases, tasks, questions, allowed commands).
- [ ] Your answers to the plan questions (before/after comparison).
- [ ] Screenshot of Tasks/plan approval (if you approved) and any task commits.
- [ ] Notes on what Code0 planned differently from the reference plan.
- [ ] Save under `docs/code0/evidence/02-plan/`.

### Acceptance checklist for this activity

- [ ] Conversation ran in **Planned** mode and nothing was written before approval.
- [ ] Plan lists phases, tasks and subtasks with file-level detail.
- [ ] Plan includes questions and allowed commands.
- [ ] You reviewed the plan before approving (and recorded any edits you made).

---

## Independent equivalent — not Code0 output

> A reference plan written on 2026-12-18 from direct inspection of the repository. **None of this is implemented**; it is a design artifact for Activity 02. It is not Code0 output.

### Reference plan — per-service maintenance windows

#### Goal and non-goals

- **Goal:** suppress *new incident creation* and *alert emails* for a service while now is inside its maintenance window; keep probing, recording and status updates exactly as today.
- **Non-goals:** recurring maintenance schedules, a global maintenance mode across all services, silencing manual acknowledgements, hiding checks from analytics (availability still reflects reality).

#### Design questions (with recommended defaults)

| # | Question | Recommended answer |
| --- | --- | --- |
| 1 | One-off timestamp or recurring cron windows? | One-off `maintenanceUntil` (UTC ISO datetime) per service for the first version; recurring windows can be layered later as a separate model |
| 2 | Are checks still executed and recorded during maintenance? | Yes — recording continues so analytics and history stay truthful; only incident opening and alert delivery are suppressed |
| 3 | What happens to an incident that is already active when maintenance starts? | Leave it active and visible; maintenance only prevents *new* incidents. Resolve it manually if the work explains the failure |
| 4 | Does a healthy check during maintenance auto-resolve an existing active incident? | Yes — recovery is real and resolving early is safe; skip the recovery alert while maintenance is active (suppress email, keep the resolution) |
| 5 | Should manual `Check now` behave differently? | No — same suppression logic applies to manual and scheduled checks |
| 6 | Maximum window length? | Cap at 30 days ahead (`MAINTENANCE_MAX_DAYS = 30`), reject past timestamps on create/update, allow `null` to clear |
| 7 | HTTP-request failure during maintenance when an active incident exists | Still increments `failureCount`, updates `lastError`; does not send another down alert (already deduped by incident) |
| 8 | UI placement | Service detail page: banner with "Maintenance until …", "End maintenance" button, and "Start maintenance" dialog (duration presets 1 h / 4 h / 24 h / 7 d or custom datetime); Services table shows a small "Maintenance" badge when active |

#### Phase 1 — Data model, validators, and API contract

| Task | Files / symbols | Notes |
| --- | --- | --- |
| 1.1 Add `maintenanceUntil` to the Service schema | `server/src/modules/services/service.model.ts` (`serviceSchema`, `ServiceDto`, `toServiceDto`) | `{ type: Date, default: null }`; add `maintenanceUntil: string \| null` to `ServiceDto` using the existing `iso()` helper |
| 1.2 Extend strict Zod schemas | `server/src/modules/services/service.validators.ts` (`createServiceSchema`, `updateServiceSchema`) | Optional `maintenanceUntil`: ISO datetime string or `null`; must be in the future and ≤ 30 days ahead when non-null; unknown fields remain rejected (`.strict()`) |
| 1.3 Persist through the service layer | `server/src/modules/services/service.service.ts` (`createService`, `updateService`) | Pass the field through; treat `null` as "clear"; URL-change reset logic in `updateService` must not clear maintenance |
| 1.4 Client types | `client/src/types/api.ts` (`Service`), `client/src/services/services.ts` (`ServiceInput`/`ServiceUpdateInput`) | Add optional `maintenanceUntil?: string \| null` to input types and `maintenanceUntil: string \| null` to `Service` |
| 1.5 API tests | `server/tests/integration/services.test.ts` | Creating/updating with a future date persists ISO value; past or >30 days ahead → `422`; `null` clears; unknown fields stay rejected |

#### Phase 2 — Check pipeline suppression

| Task | Files / symbols | Notes |
| --- | --- | --- |
| 2.1 Detect active maintenance at check completion | `server/src/modules/monitoring/check.service.ts` (`executeCheck`) | `const inMaintenance = Boolean(fresh.maintenanceUntil && fresh.maintenanceUntil.getTime() > finishedAt.getTime());` computed on the **fresh** service after the probe (consistent with other reload semantics) |
| 2.2 Skip opening new incidents while in maintenance | same file, the `outcome.status === 'down'` branch | If `inMaintenance && !fresh.activeIncident`: still persist the `CheckResult` and update the snapshot (`status: 'down'`, failure counters, `lastError`), but do **not** call `recordFailureForService` and do **not** set `incidentOpened` / `openedIncidentDoc`. If an incident is already active, keep the existing `recordFailureForService` path (it only updates counters, `opened` stays false) |
| 2.3 Resolve active incidents normally but suppress recovery email in maintenance | same file, the recovery branch and alert hooks | Keep `resolveActiveIncidentForService`, but set a flag (e.g. `suppressRecoveryAlert = inMaintenance`) and skip `notifyIncidentRecovered` when true. Down alerts are already skipped because no incident opens |
| 2.4 Make the suppression explicit in the returned result | `CheckRunResult` (`check.service.ts`), `client/src/services/services.ts` `CheckRunResponse` | Return `maintenanceSuppressed: boolean` (or equivalent) so the UI can explain "Failure recorded during maintenance — no incident opened" instead of silently doing nothing |
| 2.5 Tests | `server/tests/integration/monitoring.test.ts`, `server/tests/integration/alerts.test.ts` | Down check during maintenance: check persisted, `status: 'down'`, `incidentOpened: null`, zero incidents, zero down alerts. After expiry: next failure opens an incident normally. Active incident started before maintenance is kept and not duplicated. Recovery during maintenance resolves the incident and sends no recovery alert. Paused still returns `409` |

#### Phase 3 — Client UI

| Task | Files / symbols | Notes |
| --- | --- | --- |
| 3.1 Maintenance helpers | `client/src/features/services/` (small shared helper or inside `ServiceDetailPage`) | Pure helpers: `isMaintenanceActive(service, now)`, `formatMaintenanceRange(until)`; unit-testable |
| 3.2 Service detail banner + controls | `client/src/features/services/ServiceDetailPage.tsx` | When active: info banner "Maintenance until <date>" with **End maintenance** (`PATCH { maintenanceUntil: null }`); when inactive: **Start maintenance** button opening a small dialog (duration presets + custom datetime, future-only validation) → `PATCH { maintenanceUntil }`; toast on success; invalidate `['services']` queries including the detail key |
| 3.3 Services list indicator | `client/src/features/services/ServicesPage.tsx` | Small "Maintenance" badge next to the service name while active; keeps existing row actions and link |
| 3.4 Client tests | `client/src/features/services/ServiceDetailPage.test.tsx`, `ServicesPage.test.tsx` | Banner visible only when `maintenanceUntil` is in the future; End maintenance calls update with `null`; Start dialog rejects a past datetime; list badge appears only for active windows |

#### Phase 4 — End-to-end, docs, and verification

| Task | Files / symbols | Notes |
| --- | --- | --- |
| 4.1 Optional E2E extension | `e2e/cloudpulse.spec.ts` | Target in `fail` mode + maintenance active ⇒ `Check now` records `Down` but Incidents stays empty; after ending maintenance a failing check opens an incident. Also extend `scripts/e2e-stack.mjs` so the `slow` mode delay exceeds the default 2000 ms `slowThresholdMs` if a degraded assertion is added |
| 4.2 Docs | `docs/architecture/initial-architecture.md` data model if kept current, `docs/testing/testing-strategy.md` counts, `docs/development/EXECUTION_STATUS.md` | Keep the honesty rule: update counts only after a real run |
| 4.3 Verification commands | Allowed commands: `npm run typecheck`, `npm run lint`, `npm run test:server`, `npm run test:client`, `npm run build`, `npm run test:e2e` | No destructive or network-deploy commands |

#### Acceptance criteria

- [ ] A service with a future `maintenanceUntil` records failing checks as `down` without opening an incident or sending a down alert.
- [ ] Once `maintenanceUntil` has passed, the next failing check opens exactly one incident and sends one down alert as before.
- [ ] An incident opened before maintenance stays active and is not duplicated; recovering during maintenance resolves it without a recovery email.
- [ ] `maintenanceUntil` is owner-scoped, validated (future, ≤ 30 days, strict schema), and clearable with `null`.
- [ ] Service detail shows the maintenance state and can start/end maintenance; Services table shows the indicator.
- [ ] All new and existing tests pass; docs updated with real counts.

#### Risks and rollback

- **Risk:** suppressing incidents could hide a real outage that an operator forgot about. Mitigation: visible banner + list badge, status still shows `down`, and history/analytics still record failures.
- **Risk:** timezone confusion with a datetime-local input. Mitigation: convert to UTC ISO immediately, show the stored UTC time with a readable local label, validate on the server.
- **Rollback:** the new field defaults to `null`; reverting the UI and the suppression branch restores today's behaviour with no data migration needed.
