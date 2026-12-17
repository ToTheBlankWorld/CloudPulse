# Activity 03 — Security Review (Security Reviewer Specialist)

**Code0 capability exercised:** the built-in **Security Reviewer** specialist (checks for leaked secrets, injection, auth mistakes and risky dependencies; rates each finding). If Code0's lead agent does not delegate automatically, name the specialist in the prompt.

**Code0 run status:** ⏳ Not executed in Code0. This file contains the playbook, a prompt, and an independent findings table produced without Code0.

---

## Playbook (run this in VS Code with Code0)

### Steps

1. Open **CodeZero: Chat** for the repository (Normal mode; read-only review — do not approve code edits during the review).
2. Send the prompt below. If the answer does not come from the Security Reviewer specialist, ask: *"Delegate this review to the Security Reviewer specialist and show its full report with severity ratings."*
3. Read each finding. For every one, open the cited file and decide: **valid / false positive / accepted risk / to fix**. Record your decision and a one-line reason.
4. Optional: if a finding is valid and small, open a second chat in Normal mode and fix it with a test; keep the review chat untouched.
5. Also run the baseline checks yourself in a terminal and compare with Code0's dependency/secret claims:
   - `npm audit` (and `npm audit --omit=dev`)
   - `git grep -n -I -E "mongodb\+srv://[^<]|eyJhbGciOi|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}" -- . ":(exclude).env.example" ":(exclude)package-lock.json"`
   - `npm run test -w server -- tests/integration/security.test.ts tests/unit/logger.test.ts`

### Prompt to paste into Code0

```text
Have the Security Reviewer specialist perform a security review of CloudPulse (this repository, on the current branch; do not modify files).

Scope and threat model:
- Internet-facing Express 5 API (server/src) and a React SPA (client/src), cookie-based JWT auth (HttpOnly cookies + CSRF double-submit), MongoDB via Mongoose.
- The monitoring engine makes server-side HTTP requests to user-submitted URLs — treat SSRF and redirect pivoting as high priority.
- Registration/login are public; every other route requires auth and must be ownership-scoped.
- Email alerts are optional (SMTP via nodemailer).

Review specifically for:
1. Leaked secrets (tracked files, fixtures, logs, error messages, E2E scripts).
2. Injection: NoSQL operator injection, regex injection/ReDoS, prototype pollution / mass assignment, XSS, open redirects.
3. Auth and session mistakes: cookie flags, token verification, refresh rotation/replay, logout/password-change invalidation, CSRF gaps, CORS misconfiguration, rate-limit gaps.
4. Authorization: cross-user access via ids, missing ownership filters, cascade side effects.
5. SSRF: URL policy, DNS resolution checks, redirect handling, timeout/DNS rebinding considerations, test-only escape hatches.
6. Dependency risks and unsafe logging of credentials.

For each finding report: severity (Critical/High/Medium/Low/Info), file and line/symbol, why it is exploitable or why it is an accepted design choice, and the smallest concrete fix. Also list what you checked that looked correct. Do not invent issues that are not supported by code; if something is a deliberate documented trade-off, say so.
```

### Evidence to capture

- [ ] Screenshot of the Security Reviewer specialist report with severity ratings and the chat header showing the provider/model.
- [ ] Your triage table (finding → valid / false positive / accepted / fixed + reason).
- [ ] Terminal output of `npm audit` and the secret `git grep` (no sensitive values).
- [ ] Commit hash of any fix made from the review.
- [ ] Save under `docs/code0/evidence/03-security-review/`.

### Acceptance checklist for this activity

- [ ] Report comes from the Security Reviewer specialist and rates findings.
- [ ] Every finding is triaged by a human; false positives are called out.
- [ ] At least the dependency audit and tracked-secret check were independently verified.
- [ ] Any fixes have tests and pass `npm run typecheck`, `npm run lint`, and the relevant test suites.

---

## Independent equivalent — not Code0 output

> Baseline checks run 2026-12-18 in this workspace by the automated agent. This is not Code0 output and not a third-party penetration test. The full control-by-control review is in [`docs/security/security-review.md`](../security/security-review.md).

### Baseline verification commands and results

| Check | Command | Result |
| --- | --- | --- |
| Dependency audit (all) | `npm audit` | `found 0 vulnerabilities` |
| Dependency audit (production only) | `npm audit --omit=dev` | `found 0 vulnerabilities` |
| Tracked-secret scan | `git grep -n -I -E "mongodb\+srv://[^<]|eyJhbGciOi|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}" -- . ":(exclude).env.example" ":(exclude)package-lock.json"` | no matches (exit 1) |
| Security integration tests | `security.test.ts` | 10 passing (headers, CORS, CSRF, malformed JSON, 413, NoSQL payloads, prototype pollution/unexpected fields, regex escaping, safe errors, cross-user 404) |
| Log redaction unit tests | `logger.test.ts` | 2 passing (real Pino instance) |
| Auth integration tests | `auth.test.ts` | 11 passing (cookie flags, refresh rotation/replay, logout invalidation, origin rejection, CSRF) |

### Findings table (with triage)

| # | Severity | Area | Finding | Status / recommendation |
| --- | --- | --- | --- | --- |
| 1 | Medium | Auth | `PATCH /api/v1/users/me` lets a signed-in session change the account email without re-entering the password or verifying the new address (`server/src/modules/auth/auth.service.ts:updateProfile`). A stolen session or XSS with cookie access could redirect the account. | **Accepted risk for this assessment**; recommended next step: require current password (step-up) and/or verification email before changing email |
| 2 | Low | Rate limiting | Limiter store is the default in-memory store (`server/src/middleware/rateLimit.ts`), so limits are per API process and reset on restart; multi-instance deployments would multiply the effective limit. | Documented limitation; use a shared store (Redis) or edge limiter for multi-instance production |
| 3 | Low | Auth | Registration returns `409 EMAIL_IN_USE` (`auth.service.ts:register`), which lets someone test whether an email has an account. Login itself is generic (`INVALID_CREDENTIALS`) and timing-equalised with a dummy bcrypt hash. | Accepted UX trade-off; rate limits (30/15 min on auth routes) bound enumeration |
| 4 | Low | CSRF | Double-submit token (`cp_csrf` cookie must equal `x-csrf-token` header) plus Origin allowlist, not a server-side synchronizer token (`server/src/middleware/csrf.ts`). A same-site subdomain XSS or cookie-injection primitive could defeat it. | Accepted for this cookie model (access/refresh cookies are `HttpOnly`, `SameSite=Lax/Strict`) |
| 5 | Info | SSRF | `MONITOR_ALLOW_PRIVATE_TARGETS=true` disables private/loopback blocking (`server/src/config/env.ts`). Default is `false`; it exists for the vitest checker tests and the Playwright E2E stack. | Must remain `false` in production; documented in `.env.example`, security review and deployment checklist |
| 6 | Low | Monitoring | The checker validates every DNS answer at connect time and re-validates redirects (max 3), but a TOCTOU DNS-rebinding gap between the custom `lookup` result and the socket connect is theoretically possible on some platforms; probes never read bodies and have a hard timeout. | Accepted residual risk; IP is validated in the `lookup` callback used for the connection itself |
| 7 | Fixed | Error handling | Body-parser failures (oversized body 413, unsupported charset/encoding 415) fell through to a generic `500`. | **Fixed in Stage 08** (`server/src/middleware/errorHandler.ts`); 413 covered by `security.test.ts`; 415 mapping is not directly covered by a test yet (candidate for Activity 05 / Test Writer) |
| 8 | Fixed | Logging | Sensitive request headers and credential fields were not explicitly listed in Pino redaction. | **Fixed in Stage 08** (`server/src/config/logger.ts` `LOG_REDACT_PATHS`, unit tested against a real Pino instance) |
| 9 | Fixed | Client auth | After sign-out the SPA could keep rendering cached authenticated data; post-login redirects could drop the requested path. | **Fixed in Stage 08** (`auth-context.tsx` `applySession`, `route-guards.tsx` `resolvePostAuthPath`); see Activity 05 |
| 10 | Fixed | Open redirect | `resolvePostAuthPath` accepted a backslash path like `/\evil.example` (browser URL parsers can normalise backslashes in special schemes). | **Fixed in Stage 09** (`!from.includes('\\')`) with new assertions in `route-guards.test.tsx` |
| 11 | Info | Brute force | No per-account lockout or CAPTCHA; protection relies on public IP rate limiters and the password policy (8–72 chars, letter + number). | Accepted for scope; add account lockout / CAPTCHA if exposed publicly at scale |
| 12 | Info | Deployment | `trust proxy` is set to `1` only in production so rate-limit keys and secure cookies use the client IP behind one proxy hop. | Must match the actual proxy chain in Stage 10 |

### What was checked and found sound

- Password hashes use bcrypt cost 10 and `select: false`; no endpoint returns `passwordHash`.
- Access cookie `HttpOnly; SameSite=Lax`, refresh cookie `HttpOnly; SameSite=Strict; Path=/api/v1/auth`; `CookieSecure` forced `true` in production.
- Refresh token rotation with stored `jti` and replay rejection (`401 REFRESH_INVALID`); logout and password change bump `tokenVersion`.
- Every feature router uses `requireAuth` (except health and auth's public endpoints); cross-user ids return 404.
- Zod `.strict()` rejects mass-assignment and prototype-pollution keys; user search input is regex-escaped; JSON limit 100 kb.
- Helmet headers + disabled `x-powered-by`; CORS allowlist with explicit rejection of other origins; CSRF enforced on all `/api/v1` mutations.
- Alert emails never leak raw SMTP errors; checks never fail because alert delivery failed; alert dedupe uses a unique partial index.
- `.env` and `atlas-credentials.env` are git-ignored; the E2E stack generates random JWT secrets per run; `.env.example` has placeholders only.
