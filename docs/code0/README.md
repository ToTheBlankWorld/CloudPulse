# Code0 (CodeZero) Assessment Activities

> Status as of 2026-12-18 (Stage 09): **playbooks and independent reference reviews are complete; the five activities have _not_ been executed in Code0 yet.** See the honesty note below.

## Honesty note — what was and was not done in Code0

CloudPulse was built by an automated coding agent in a headless terminal session. That session can verify the Code0 extension is installed, but it cannot operate the VS Code GUI or sign in to a provider. A real Code0 run requires a person at the keyboard in VS Code.

Environment audit performed on 2026-12-18:

| Item | Finding |
| --- | --- |
| Extension | `frigga.code0` **v2.3.4** installed at `C:\Users\Ares\.vscode\extensions\frigga.code0-2.3.4` |
| Built-in agent folders | `~/.code0/agents` contains `default`, `bug-hunter`, `git-helper`, `pr-reviewer`, `security-reviewer`, `test-writer` (shipped profiles) |
| Saved plans / scratch | `~/.code0/plans` and `~/.code0/scratch` are **empty** — no Code0 plans or tasks exist |
| Provider CLIs | `code0`, `claude`, `codex`, `copilot`, `cursor-agent` are **not on PATH** |
| Provider credentials | No `OPENROUTER_*`, `FRIGGA_*`, or `CODE0_*` environment variables; no OpenRouter key or Frigga sign-in was used |
| VS Code GUI | No interactive VS Code session was driven by the automated agent |

**Therefore: no Code0 chats, plans, specialist reviews, agent runs, screenshots, or session logs were produced.** Nothing in this folder should be read as Code0 output.

What Stage 09 delivers instead:

1. **Five activity playbooks** (`01`–`05`): exact Code0 steps, copy-paste prompts, and the evidence to capture. Each maps to a real Code0 capability or built-in specialist.
2. **Independent reference work** in each playbook (clearly headed *"Independent equivalent — not Code0 output"*): the same question was answered/reviewed manually against this repository so the user has a grounded reference answer to compare Code0 against, and so the exercise still has substance if Code0 cannot be run.
3. **An evidence checklist and folder conventions** (`docs/code0/evidence/`) so genuine Code0 evidence can be dropped in later and the status table below updated.

Running the five activities in Code0 is still required to claim the Code0 assessment itself. The independent equivalents do **not** replace genuine Code0 usage.

## The five activities

Code0's own feature set (v2.3.4 readme) has an exploration surface (Chat, Code Graph, Functions), a planning surface (Plans & Tasks with modes), a visual Git client (Git Tree), and five built-in specialists (PR Reviewer, Security Reviewer, Git Helper, Bug Hunter, Test Writer). The five activities exercise all of them on this real repository.

| # | Activity | Code0 capability / specialist | Playbook | Code0 run status | Independent reference |
| --- | --- | --- | --- | --- | --- |
| 01 | Explore the system and trace two request flows | Chat, Code Graph, Functions | [`01-explore-the-system.md`](01-explore-the-system.md) | ⏳ Not executed | ✅ Manual trace with file references |
| 02 | Plan a change with Planned mode & Tasks | Plans & Tasks, modes | [`02-plan-and-build-a-feature.md`](02-plan-and-build-a-feature.md) | ⏳ Not executed | ✅ Reference plan for maintenance windows (not implemented) |
| 03 | Security review of auth, API and monitoring | Security Reviewer specialist | [`03-security-review.md`](03-security-review.md) | ⏳ Not executed | ✅ Findings table linked to `docs/security/security-review.md` |
| 04 | PR review of the Stage 08 change with Git Tree | PR Reviewer, Git Tree | [`04-pr-and-git-review.md`](04-pr-and-git-review.md) | ⏳ Not executed | ✅ Real review of `1821534..6e35e73` with findings |
| 05 | Debug a real failure and write edge-case tests | Bug Hunter, Test Writer | [`05-debug-and-test-writing.md`](05-debug-and-test-writing.md) | ⏳ Not executed | ✅ Sign-out bug root cause + new path-safety tests (committed) |

## How to run the activities in Code0 (one-time setup)

1. Open `E:\Projects\CloudPulse` in VS Code (the repository must be a Git checkout; it is).
2. Open the CodeZero view in the Activity Bar and **sign in to Frigga** (an account in an organisation is required for the graph, plans and tasks).
3. Add a chat provider — either **CodeZero: Connect OpenRouter** (free account, key stored in the OS keychain) / **CodeZero: Paste an OpenRouter Key**, or sign in to one of the supported CLIs (`claude`, `codex`, `copilot`, `cursor-agent`).
4. Add the repository to the graph: **Code Zero: Add a Repository to Your Team's Graph** (`+` in the Files view) or **Code Zero: Share This Window's Repositories with Your Team**. Wait for **Code Zero: Show Indexing Status** to report indexed. Indexing uses the committed default branch, so commit or stash current work first if you want the latest code indexed.
5. Open **CodeZero: Chat** (one conversation per repository). The provider is shown in the chat header; switch if needed.
6. Save a **free** OpenRouter key only in Code0's keychain — never in `.env`, a file, or a screenshot.

Security notes for evidence capture:

- Code0 indexes committed code, not `.env` (it is git-ignored). Do not paste `.env`, `atlas-credentials.env`, cookies, JWTs, SMTP passwords, or the Atlas connection string into a prompt or screenshot.
- Screenshots of the app/chat may contain the test account's email; redact anything personal before committing evidence.
- Never paste the real `MONGODB_URI` or JWT secrets into Code0 chat; refer to `.env.example` placeholders instead.

## Evidence checklist (to complete per activity after a real run)

For each of `01`–`05`, store evidence under `docs/code0/evidence/<activity-slug>/` (see [`evidence/README.md`](evidence/README.md)):

- [ ] Date/time and the provider/model shown in the Code0 chat header (e.g. `OpenRouter — Auto (free)`).
- [ ] Screenshot of the chat/specialist answer with the prompt visible (or prompt + answer text saved as markdown).
- [ ] Screenshot of the relevant Code0 view where applicable (Code Graph, Functions trace, Tasks/plan, Git Tree).
- [ ] Your own triage: which findings/answers you accepted, rejected, or fixed (one or two lines each).
- [ ] Commit(s) or file changes that resulted from the activity, if any.
- [ ] Update the status table above from ⏳ to ✅ and record the evidence path.
- [ ] Update `docs/development/EXECUTION_STATUS.md` Stage 09 notes with what was actually run.

## Reference: what the repository contains today

- 8 server modules (`auth`, `users`, `services`, `monitoring`, `incidents`, `analytics`, `alerts`, `health`) + shared middleware and config.
- React SPA with 9 authenticated views plus auth and error pages, lazy-loaded routes and TanStack Query data layer.
- Server tests: 15 files / 178 tests; client tests: 16 files / 76 tests; Playwright E2E: 2 tests against an isolated in-memory stack.
- Documentation: architecture, execution status, testing strategy, security review, this folder; deployment and final docs follow in Stages 10–11.

See [`docs/testing/testing-strategy.md`](../testing/testing-strategy.md), [`docs/security/security-review.md`](../security/security-review.md), and [`docs/development/EXECUTION_STATUS.md`](../development/EXECUTION_STATUS.md).
