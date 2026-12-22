# BuyDesk architecture contract

Spec: `docs/BUYDESK_SPEC.md` (source of truth). Project rules: `AGENTS.md` (vanilla JS ESM, verbose comments,
UI Kit only from `@forge/react`, no Custom UI, never `<div>`, use `DynamicTable` not `Table`). Runtime nodejs24.x.
Tests: `npm test` (node:test, `test/**/*.test.js`). Never commit secrets; no external egress.

## Layers (each only imports the one below)
1. `src/domain/*` DONE. Pure functions, no I/O (money, dates, budget, policy, approval, stateMachine, quotes, match, validation).
2. `src/db/*` repositories over a tiny injected **db port**; `src/service/*` use cases over repos + ports.
3. `src/forge/*` Forge glue: real ports (Forge SQL, Jira via `asApp().requestJira`, `@forge/llm`), action handlers, resolvers, scheduled jobs.
4. `src/frontend/*` UI Kit apps (issue panel, global page, admin page) talk to resolvers with `invoke()`.

## db port (src/db/port.ts documents it)
```
db.query(sql, params) -> Promise<object[]>      // SELECT, rows as plain objects
db.exec(sql, params)  -> Promise<{affectedRows}>// INSERT/UPDATE/DELETE
```
Adapters: `src/db/forgeDb.ts` (Forge SQL: `sql.prepare(q).bindParams(...p).execute()`; DML result is `rows` as UpdateQueryResponse with `affectedRows`),
and `src/db/sqliteDb.ts` (node:sqlite `DatabaseSync`, tests only, never imported by Forge code paths).
SQL must be portable between MySQL (TiDB) and SQLite: plain SELECT/INSERT/UPDATE/DELETE with `?`, no vendor functions,
no AUTO_INCREMENT (generate ids in code with `crypto.randomUUID()`), BIGINT money, DATETIME/DATE stored as ISO strings in tests.
DDL is kept per dialect in `src/db/schema.mysql.ts` and `src/db/schema.sqlite.ts`, one ordered list of `{name, sql}` each, all idempotent.
Forge SQL transaction support is UNVERIFIED: do not rely on multi-statement transactions. Use optimistic concurrency
(`UPDATE requests SET ..., version = version + 1 WHERE id = ? AND version = ?`, check `affectedRows`) and write the audit row last.
Request/PO numbers come from a `counters` table with a compare-and-swap: read the value, then
`UPDATE counters SET value = ? WHERE name = ? AND value = ?` (retry when 0 rows changed; first use INSERTs value 1).
`audit_events` is append-only (the repo has `append` + reads, no UPDATE/DELETE anywhere). Its `seq` is time-based,
NOT a counter row: `eventTimeMs * 1000 + small per-process sequence`, strictly increasing per process; a rare clash with
another invocation hits the UNIQUE key on `seq` and is retried. `write_call = 1` marks the one primary event of a write call.
Crash safety without transactions: child rows first, the request's status change LAST (the commit point); compare-and-swap
helpers (`approvalSteps.updateIfStatus`, `claimReminder`, `setIssueKeyIfMissing`) make concurrent clicks count once.
Migrations are append-only `{name, sql}` entries (v001 tables, v002 line idempotency key + `ix_requests_status_updated`,
v003 `cost_centers.is_active`). Cost centers are never hard-deleted by the admin page: removal sets `is_active = 0` and
drops their `cost_center_groups` rows; `costCenters.list()` returns active ones, `listAll()` all of them.

## Ports injected into services (src/service/ports.ts documents them)
```
jira = { createIssue({projectKey, workType, summary, labels, description}) -> {key},
         setStateLabel(issueKey, state),
         finishIssue(issueKey, state),                        // ended request: move the item to a Done-category status if the workflow allows
         addComment(issueKey, text, mentionAccountId?),
         getGroups(accountId) -> string[], isAdmin(accountId) -> bool, canBrowse(accountId, issueKey) -> bool,
         issueExists(issueKey) -> bool,                       // false only on 404 (work item deleted)
         findIssueByRequestNo(requestNo) -> {key} | null,     // reuse an item a timed-out create already made
         getUserNames(accountIds[]) -> {[accountId]: displayName},  // one batch per call
         isAccountActive?(accountId) -> bool }                // OPTIONAL: flags "approver unavailable"
// all methods except isAccountActive are REQUIRED (assertPorts throws at start-up); Jira reads are fail-closed
llm  = { explainQuotes(rankedJson) -> string | null }     // null on any failure; service validates with isRationaleValid
clock= { now() -> Date }
```

## Service API (src/service/index.ts exports `createServices({db, jira, llm, clock})`)
Every method: `(ctx, input) -> Promise<{ok:true, data} | {ok:false, error:{code,message}}>` and NEVER throws for expected
failures. `ctx = {accountId, source: 'rovo'|'mcp'|'panel', clientLabel?}` and accountId is the only identity used; it must look
like an Atlassian account id. The identity `{accountId:'system', source:'system'}` is RESERVED: only the job methods get it,
and only when called WITHOUT a ctx (the scheduled trigger); any ctx passed in that says 'system' is refused.
Codes: NOT_CONFIGURED, FORBIDDEN, NOT_FOUND, VALIDATION, CONFLICT, RATE_LIMITED, CONFIRMATION_REQUIRED, INVALID_TRANSITION.
Unknown or invisible request numbers return NOT_FOUND (same as missing). Money in/out of the service is DECIMAL
(install currency); stored as minor units. Methods:
- setup: `getSetupStatus`, `getSettings`, `saveSettings(step, payload)` (admin only), `seedDemoData`, `removeDemoData` (admin only)
- read: `getBudgetStatus {costCenter?, period?}`, `checkPolicy {costCenter, totalAmount, category?, quoteCount?}` (writes nothing),
  `getRequestStatus {requestNo | issueKey}`, `listMyApprovals {}`, `listRequests {filters}`, `getDashboard {}`, `listAudit {requestNo}`,
  `exportAuditCsv {afterSeq?}` (global Finance/admin; at most 2,000 rows and ~4 MB per call, always returns `truncated` and
  `nextAfterSeq`: pass it back as `afterSeq` while `truncated` is true)
- draft: `draftRequest {title, description, quantity, unitPrice, vendor?, costCenter?, needBy, justification?, category?, clientRequestId?}`
  (idempotent on clientRequestId; creates the Jira issue + label `buydesk`, summary `[BD-0001] title`), `addRequestLine {..., clientRequestId?}`,
  `updateRequest {requestNo, expectedVersion, fields}` (any edit while pending resets approvals), `removeLine`,
  `cancelRequest {requestNo, reason?}` (reason REQUIRED for APPROVED/ORDERED, which only Procurement/Finance/admin may cancel)
- quotes: `addQuote`, `compareQuotes {requestNo}` (rank + warnings + rationale, fallback template), `selectQuote`
- decide (people only; NEVER exposed via MCP): `submitRequest {requestNo, selectedQuoteId?, confirm}`, `decideRequest {requestNo, decision, comment, confirm}`,
  `createPurchaseOrder {requestNo, terms?, confirm}`, `recordReceipt {requestNo, lineNo, quantity}`, `acceptVariance {requestNo, comment}`,
  `reassignStep {requestNo, approverAccountId, reason, stepNo?}` (Finance for the request or Jira admin; never the requester,
  never to the requester, never to yourself; reason required and audited)
- jobs (run as the system identity): `sendApprovalReminders()` (reminders at most every 48 h per step, claimed with a CAS;
  then the raw-text purge: pasted quote text of requests terminal for more than `roles.rawTextRetentionMonths`, default 12,
  is blanked) and `repairJiraSync()`: (1) the **outbox**: Jira label/comment writes that failed are retried with backoff,
  each row claimed so overlapping runs deliver once; a 404 cancels the request (work item removed);
  (2) the **half-finished write repair**: requests untouched for 10 minutes are scanned OLDEST change first in keyset pages
  (`requests.listStale`, index `ix_requests_status_updated`) so none is starved; PENDING_APPROVAL requests whose live round has
  no open step are rolled FORWARD (open the next step, finish the recorded decision, or restart the chain), stale open steps of
  older rounds are retired, and an approval is never completed over budget without a Finance step (one is added instead);
  ORDERED/PARTIALLY_RECEIVED requests are settled from their receipts. Steps written in the last 10 minutes are left alone.
Approval rounds: a new round is INSERTED before the old round is superseded, so a pending request always has an open step.
Budgets are stored per cost center and period (`quarter` or `month`); an empty period carries the newest earlier budget
forward. Every cost center needs at least one budget (admin setup); a request whose period has no budget at all counts as
over budget by its full amount (Finance step + override note, warning BUDGET_NOT_SET). Over budget at the last approval
inserts a Finance step (as `waiting`, BEFORE the decision is recorded).
Budget views: the dashboard, `getBudgetStatus` and the issue panel (`requestView` -> `panelBudget` in src/service/budget.ts)
all compute the LIVE figures of a cost center and period with nothing excluded, so they always agree. `excludeRequestNo` is
only for policy/approval maths (`evaluateRequest`, `impactOf`: "would this request fit?"), never for displayed figures. The
panel adds `effect`: `pending` (DRAFT/CHANGES_REQUESTED, deducted once in `after`), `included` (already in committed/spent,
`after = remaining`) or `none` (REJECTED/CANCELLED).
Demo mode (admin setting `demoMode`, `saveSettings {step:'demoMode', payload:{enabled}}`; `getSettings`/`getRequestStatus`
return `demoMode`): one person may play every role; each relaxed check is audited with `demo_mode: true` (DECISION events
also carry `stepId`/`round`), and `getRequestStatus` marks such trail steps and activity events with `demoMode: true`.
`seedDemoData` returns `singleAccount`, `demoMode`, `demoModeRecommended` and a `message` when demo mode should be turned on.
Rate limit: 30 write calls per account per 10 minutes -> RATE_LIMITED, counted from `audit_events` rows with `write_call = 1`
(refused writes count too; no extra state table).
Authorization matrix: spec section 11.1; segregation of duties: 11.2. Audit event on every state change, decision, quote add, setting change, refused attempt.

## Resolver contract (src/forge/resolvers.ts, used by all UI Kit apps)
`invoke('<name>', payload)` where `<name>` equals the service method name above, plus `whoAmI` -> `{accountId, isAdmin}`.
Resolvers pass `context.accountId` and `source:'panel'`; they never read identity from the payload.
UI Kit apps reach issue context through `useProductContext()` from `@forge/react` (issue key at `extension.issue.key`).
