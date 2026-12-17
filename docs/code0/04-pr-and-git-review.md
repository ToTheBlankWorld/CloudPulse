# Activity 04 — PR Review with Git Tree and the PR Reviewer Specialist

**Code0 capability exercised:** **Git Tree** (visual history, diffs, working tree) + **PR Reviewer** specialist (reviews a change, branch or PR for bugs, breakage and missing tests, and says whether it is ready to raise).

**Code0 run status:** ⏳ Not executed in Code0. This file contains the playbook, prompts, and an independent review of the real Stage 08 commit produced without Code0.

---

## Playbook (run this in VS Code with Code0)

### Steps

1. Open **CodeZero: Git Tree** and inspect the repository history. Confirm the latest commits on `main` are the CloudPulse stages (`ed41542` … `6e35e73`, then the Stage 09 commit). Open `6e35e73` and look at the changed files and diff.
2. Decide what to review:
   - **Option A (no code changes needed):** review the existing commit range `1821534..6e35e73` (Stage 08: testing and security).
   - **Option B (a real review target):** create a branch with a small proposed change and ask Code0 to review the branch diff before raising a PR. If you want to try the **Git Helper** specialist too, create a deliberately trivial conflict on a scratch branch and ask Git Helper to resolve it — keep that as a separate, clearly labelled exercise, not part of the main review.
3. Open **CodeZero: Chat** (Normal mode, read-only) and send the prompt below.
4. For each finding, verify it against the code, classify it (blocking / non-blocking / false positive), and record your response.
5. If you raise a PR on GitHub, link it in the evidence. If you fix a finding, commit the fix with a test and note the commit hash.

### Prompt to paste into Code0

```text
Have the PR Reviewer specialist review the change in commit 6e35e73 (range 1821534..6e35e73, "test: add security, page and end-to-end test coverage") on the CloudPulse repository. Do not modify files.

Context: this change adds server security tests and log-redaction tests, client tests (API client, auth provider, route guards, pages, error pages), Playwright E2E specs, an isolated E2E stack script, and fixes three bugs (sign-out stale session, post-login redirect, services list detail link).

Review for:
1. Bugs or regressions in the changed code (client/src/app/route-guards.tsx, client/src/features/auth/auth-context.tsx, client/src/features/auth/LoginPage.tsx, client/src/features/services/ServicesPage.tsx, client/vite.config.ts, server/src/config/logger.ts, server/src/middleware/errorHandler.ts, scripts/e2e-stack.mjs, playwright.config.ts).
2. Whether the tests actually prove what they claim (assertions, isolation, missing edge cases, flaky waits, port/process cleanup, secrets handling in the E2E stack).
3. Missing tests or docs.
4. Anything in the change that is unsafe (secrets, logging, open redirects, rate limit bypass in E2E).

For each finding give severity (blocking / should fix / nit), file and line, the evidence, and the smallest fix. End with a clear verdict: ready to merge or not, and list what you verified as correct.
```

### Evidence to capture

- [ ] Screenshot of the Git Tree view showing the commit history and the selected commit (`6e35e73` or your branch).
- [ ] Screenshot of the PR Reviewer specialist's report (chat header shows provider/model).
- [ ] Your response to each finding (accept / reject / defer + reason).
- [ ] Link to any PR raised, or the commit hash of any fix made.
- [ ] Save under `docs/code0/evidence/04-pr-review/`.

### Acceptance checklist for this activity

- [ ] Git Tree shows the real commit or branch under review.
- [ ] PR Reviewer report covers bugs, tests and readiness with a verdict.
- [ ] At least one finding was verified against the source by a human.
- [ ] Follow-up actions (fix, defer, or dismiss) are recorded.

---

## Independent equivalent — not Code0 output

> Review performed 2026-12-18 on commit `6e35e73` (`1821534..6e35e73`), 23 files changed, +2279 / −34. This is not Code0 output. One finding (#2) was fixed right after the review in the Stage 09 commit; the rest are tracked follow-ups.

### What the change contains

| Area | Files |
| --- | --- |
| Server hardening + tests | `server/src/middleware/errorHandler.ts` (413/415 mapping), `server/src/config/logger.ts` (redaction paths), `server/tests/integration/security.test.ts` (10 tests), `server/tests/unit/logger.test.ts` (2 tests) |
| Client bug fixes | `client/src/features/auth/auth-context.tsx` (`applySession`), `client/src/app/route-guards.tsx` + `client/src/features/auth/LoginPage.tsx` (`resolvePostAuthPath`), `client/src/features/services/ServicesPage.tsx` (detail link) |
| Client tests (7 files, 32 tests) | `src/services/api.test.ts`, `src/app/route-guards.test.tsx`, `src/features/auth/auth-context.test.tsx`, `RegisterPage.test.tsx`, `features/settings/UserSettingsPage.test.tsx`, `features/history/MonitoringHistoryPage.test.tsx`, `features/errors/errors.test.tsx` |
| E2E infrastructure | `scripts/e2e-stack.mjs`, `playwright.config.ts`, `e2e/cloudpulse.spec.ts`, `client/vite.config.ts` (`API_PROXY_TARGET`), root `package.json` `test:e2e` = `npm run build && playwright test` |
| Docs | `docs/testing/testing-strategy.md`, `docs/security/security-review.md`, `docs/development/EXECUTION_STATUS.md` |

### Findings

| # | Severity | Location | Finding | Recommendation / status |
| --- | --- | --- | --- | --- |
| 1 | Should fix (small) | `scripts/e2e-stack.mjs` (`/health` handling of `slow` mode, 1500 ms delay) + `e2e/cloudpulse.spec.ts` | `slow` mode exists in the controllable target but is never used by the spec, and its 1500 ms delay is **below** the service form's default `slowThresholdMs` of 2000 ms — so even if used with default form values, the check would be classified `up`, not `degraded`. The E2E journey therefore does not cover the `degraded` classification against the built API. | Defer to the Stage 10/11 follow-up or the Activity 02 plan (Phase 4.1): either delay >2000 ms (e.g. 2500 ms) and assert `Degraded`, or lower `slowThresholdMs` in the E2E service creation. Non-blocking: `degraded` is covered by checker unit tests and monitoring integration tests. |
| 2 | Should fix (small) | `client/src/app/route-guards.tsx` (`resolvePostAuthPath`) | Accepted any string starting with `/` except `//`, `/login`, `/register`. A path like `/\evil.example` passes; browsers normalise backslashes to slashes in special-scheme URLs, which makes it an unnecessary open-redirect edge and can cause cross-origin `pushState` errors. | **Fixed in Stage 09**: `!from.includes('\\')` added, plus a new assertion set in `route-guards.test.tsx` covering `//evil`, `https://evil`, `/\evil`, `/login`, `/register`, non-strings and null. |
| 3 | Nit | `client/src/features/auth/auth-context.tsx` (`applySession`) | `void queryClient.cancelQueries()` is fire-and-forget before `removeQueries`/`setQueryData`. Removing queries already detaches observers in practice and the regression test passes, but awaiting `cancelQueries()` would make the ordering explicit and avoid any window where an old-identity response resolves after the new session is written. | Optional hardening: make `applySession` async and `await cancelQueries()` before pruning, keeping the tests green. Non-blocking. |
| 4 | Nit | Root `package.json` (`scripts.screenshots`) | `"screenshots": "node scripts/capture-screenshots.mjs"` references a script that does not exist yet (planned for Stage 11). `npm run screenshots` fails on a fresh clone today. | Track for Stage 11: add the capture script or remove the script until it exists; do not document `npm run screenshots` as working before then. |
| 5 | Info | `scripts/e2e-stack.mjs` | Fixed ports (4173 preview, 5055 API, 5099 target) and `reuseExistingServer: false`. A busy port fails fast with a log line; acceptable for local/CI single-run use. The script kills child processes and stops `mongo`/the target on `SIGINT`/`SIGTERM`/`SIGBREAK` and when a child exits unexpectedly. | Documented; keep CI jobs isolated (one E2E run per runner). |
| 6 | Info | `scripts/e2e-stack.mjs` (env) | E2E passes `ALERT_EMAIL_ENABLED=true` with blank `SMTP_*` so the real sender records `skipped`; JWT secrets are generated with `randomBytes(48)` in memory; `NODE_ENV=development` + `COOKIE_SECURE=false` over loopback. No Atlas URI or real SMTP is used. | Verified correct; `.env` is loaded with `override: false` so the spawned values win. |

### What was verified as correct

- **Sign-out regression test is meaningful:** `auth-context.test.tsx` seeds a stale `['services','list']` cache entry, asserts it is removed on login and logout, and asserts the mounted probe switches to `signed-out` even when `authApi.logout` rejects. That directly reproduces the E2E failure mode (stale mounted auth observer).
- **Post-login redirect test is meaningful:** `route-guards.test.tsx` renders `GuestOnly` on `/login` with `state.from = '/history?range=7d'` and asserts the history screen renders; the E2E verifies the same against the built app (`/services` → `/login` → sign in → `/services`).
- **Auth API client tests** cover the actual header/credential behaviour of `apiRequest`: CSRF header on mutations, cookie reuse, `204` handling, `ApiError` payloads and non-JSON fallback, single-flight refresh and single retry, `skipRefresh`, and bootstrap failure.
- **Security tests exercise the real Express stack** through Supertest, including CSRF with valid cookies, CORS rejection, oversized body 413, prototype-pollution key rejection, regex escaping, and cross-user 404 non-disclosure (no mocked middleware).
- **Logger redaction test** builds a real Pino logger with the exported options and checks the serialized output, rather than only asserting on the config array.
- **E2E isolation:** the stack uses `mongodb-memory-server`, random in-memory JWT secrets, loopback-only bindings and a blank SMTP host; after a full run ports 4173/5055/5099 are free and no `mongod` process remains (checked after the Stage 08 run).
- **Docs honesty:** `docs/testing/testing-strategy.md` lists what is not covered (real SMTP, public internet, Atlas, non-Chromium browsers, load/soak); test counts match a real run (server 15/178, client 16/75 at the time of the commit; 76 after the Stage 09 Activity 05 test).

### Missing tests / follow-ups

1. No E2E assertion for `degraded` (see finding 1).
2. No direct test for the `415 UNSUPPORTED_MEDIA_TYPE` mapping in `errorHandler.ts` (413 is tested). Suitable for Activity 05 / Test Writer.
3. `servicesApi` link from the Services table to service detail is only covered indirectly by E2E; a small `ServicesPage.test.tsx` assertion (link `href="/services/<id>"`) would cover it at component level (note: the existing `ServicesPage.test.tsx` was written before the link was added — verify it still asserts row content; it passes, but a link assertion is a cheap addition).
4. No client test for the maintenance feature because it is only a plan (Activity 02).

### Verdict

**Ready to merge** (it was merged and pushed as `6e35e73`). Finding 2 was applied immediately afterwards in Stage 09; findings 1, 3, 4 and the missing tests above are non-blocking follow-ups recorded for Stage 10/11 or the Activity 02 plan.
