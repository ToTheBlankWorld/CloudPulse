# Code0 Evidence Folder

Genuine evidence from running the five Code0 activities goes here. **This folder is empty of run evidence today** — no Code0 screenshots, chats, plans or reviews exist yet (see [`../README.md`](../README.md)).

## Suggested layout

```text
docs/code0/evidence/
├── 01-explore/
│   ├── graph.png
│   ├── function-trace.png
│   └── chat-answers.md
├── 02-plan/
│   ├── plan-tasks.png
│   └── plan-questions-and-answers.md
├── 03-security-review/
│   ├── specialist-report.png
│   └── triage.md
├── 04-pr-review/
│   ├── git-tree.png
│   ├── specialist-report.png
│   └── triage.md
└── 05-debug-and-test/
    ├── bug-hunter-report.png
    ├── test-writer-diff.png
    └── test-output.txt
```

PNG or JPG screenshots are fine; small text outputs can be saved as `.md` or `.txt`. Keep each file under ~1 MB so the repository stays light. Do not commit videos or traces.

## Required header for every `.md` evidence file

```markdown
- Activity: 01 — Explore the system
- Date: 2026-12-__ (local time)
- Provider / model shown in Code0 chat header: <e.g. OpenRouter — Auto (free)>
- Conversation mode: <Normal | Auto | Planned | Coffee>
- Specialist used (if any): <none | PR Reviewer | Security Reviewer | Bug Hunter | Test Writer | Git Helper>
- Prompt(s) used: <link to the playbook prompt or paste exact prompt>
- Outcome: <what Code0 produced; what you accepted/rejected and why>
- Related commits: <hash or none>
```

## Redaction rules (apply before committing)

- **No credentials of any kind:** never screenshot or paste `.env`, `atlas-credentials.env`, `MONGODB_URI`, JWT secrets, SMTP passwords, OpenRouter keys, Frigga session tokens, cookies (`cp_access`, `cp_refresh`, `cp_csrf`), `Authorization` headers, or `X-CSRF-Token` values.
- **No personal data:** redact real names/emails if a screenshot shows them. Test data such as `e2e.<timestamp>@example.com` is fine but redacting is still safer.
- **Scope screenshots** to the Code0 panel or the relevant app view; crop out unrelated tabs, terminals with environment variables, VS Code output channels that may contain request logs, and the Windows taskbar if it shows personal information.
- **Check before staging:** run `git diff --cached --stat` and open every image you added; remember Git history keeps anything committed even after a later deletion.

## Evidence status

| Activity | Evidence complete? | Path | Notes |
| --- | --- | --- | --- |
| 01 — Explore the system | ☐ | — | Playbook + reference answer only |
| 02 — Plan a change | ☐ | — | Playbook + reference plan only (feature not implemented) |
| 03 — Security review | ☐ | — | Playbook + reference findings table only |
| 04 — PR review | ☐ | — | Playbook + reference review only |
| 05 — Debug & test writing | ☐ | — | Playbook + reference bug write-up only |

When an activity has been genuinely run in Code0, tick its box here, update the status table in [`../README.md`](../README.md) and record what was actually run in [`docs/development/EXECUTION_STATUS.md`](../../development/EXECUTION_STATUS.md).
