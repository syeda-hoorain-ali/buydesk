# BuyDesk handoff

State at the end of the overnight build. Everything below is on branch `claude/buydesk-forge-app` (merged to `main`).

## What is built
- **Domain** (`src/domain`): money, dates, budget, policy engine, approval chain, state machine, quote ranking and
  rationale validation, three-way match, input validation. Pure, fully tested.
- **Data + service** (`src/db`, `src/service`): Forge SQL schema and migrations (idempotent, hourly guard), 12 repositories,
  all use cases of docs/ARCHITECTURE.md, audit trail (append-only), Jira outbox with repair job, rate limit, seed/unseed.
- **Forge glue** (`src/forge`): 12 Rovo agent actions, 7 MCP twin actions (`*-mcp`, source hard-coded), resolver, daily
  reminder + hourly migrate/repair jobs, Jira and LLM adapters, agent prompt, two skills. `manifest.yml` is generated.
- **UI** (`src/frontend`): issue panel, global page (UI Kit charts, requests, approvals), admin page (five setup steps, MCP
  endpoint, demo data).
- **Tests**: 150 passing; `npm test` (node:test, in-memory SQLite plus a MySQL-semantics fake). `forge lint` is clean.
- **Review rounds**: domain review (15 fixed), UI/service contract audit, security review (critical identity bug fixed:
  caller identity comes only from `context.principal.accountId`), service/db spec review (20 fixed).

## Nothing has run on a real site yet
Nothing was deployed or installed. All Forge behaviour is checked only against docs, lint and fakes. First things to do:
1. Create a Jira Cloud site (free plan is enough for Jira; check Rovo and Forge LLM availability on it).
2. `forge deploy -e development` then `forge install --site <site> --product jira -e development`. Accepting scopes is your call.
3. Work through the spikes below, then fix what breaks (expect some UI Kit prop and Forge SQL surprises).

## Spikes to verify on the dev site (from spec 12.3, plus new ones)
| # | Check | If it fails |
|---|---|---|
| S1 | Rovo/MCP action receives the caller at `context.principal.accountId` (second handler argument). Both the agent and MCP twins rely on it. | Handlers return FORBIDDEN for everyone: adjust `callerFromContext` in `src/forge/actions.ts`. |
| S2 | External MCP client connects to `https://mcp.atlassian.com/forge/<appId>` and lists the 7 `-mcp` tools after admin enablement | Demo MCP through a Rovo Studio agent |
| S3 | Jira-only app has no Confluence connection error | keep Jira the only product |
| S4 | Forge SQL storage limits | keep rows small (raw text capped) |
| S5 | `app.rovo`, skills and `llm` module lint/deploy | agent works prompt-only; skills are optional |
| S6 | `StackBarChart` renders in the global page | table fallback is already shown beside it |
| S7 | Forge LLM billing/quota; model name in `src/forge/ports/llm.ts` | deterministic template rationale already falls back |
| S8 | `jira:adminPage` with a resolver works | move settings to a global page tab |
| S9 | Issue panel gets the issue key via `useProductContext()` | read from context another way |
| S11 | TiDB accepts: half-open DATETIME ranges, `ADD COLUMN IF NOT EXISTS` (migration v002), time-based `seq` BIGINT in JSON | adjust `src/db/schema.mysql.ts` / repos |
| S12 | `POST /rest/api/3/permissions/check` (ADMINISTER, BROWSE_PROJECTS) works with scope `read:permission:jira` | admin/browse checks fail closed: adjust `src/forge/ports/jira.ts` |
| S13 | Forge SQL has no multi-statement transactions (assumed): writes are ordered child-first with a repair job | switch to transactions if available |
| S14 | Rovo asks the user to confirm UPDATE/CREATE actions on its own | rely on the prompt + `confirm: true` only |

## Known gaps and decisions
- The spec's single SQL transaction per transition is replaced by ordered writes + optimistic versions + a repair job (`repairHalfFinishedWrites`).
- No UI button for "Close": a request closes by itself when the match passes, or through "Accept variance".
- Every cost center needs a budget before setup completes; a cost center with no budget always needs a Finance override.
- Removing a cost center soft-deactivates it (migration v003 adds `is_active`). Migrations v002 and v003 use `ADD COLUMN IF NOT EXISTS` and are untested on real Forge SQL.
- LLM rationale is rate-limited but not cached per request version.
- Budgets carry forward from the last period; admins edit the current period only through `{period, amount}`.
- Demo seed needs real Jira account ids; empty roles default to the admin who presses the button. Seed does not create the Jira project mapping.
- Requests are created from Rovo/MCP only (spec design); the UI has no "New request" form.

## Account and credentials
- App registered in developer space `test-ap`; app id `302b3ff4-ed28-496d-949f-a8477593d6ea` (in `manifest.yml`).
- **Revoke the Atlassian API token you pasted in chat** (id.atlassian.com, Security, API tokens) once you have deployed.
- Environment `buydesk-forge` allows these extra hosts: api/developer/mcp.atlassian.com and the Forge template CDN.

## Agent team notes
Builders (service, UI) and reviewers (domain, spec, security, contract, final) ran as background agents; their findings are in git history.
