# BuyDesk architecture contract

Spec: `docs/BUYDESK_SPEC.md` (source of truth). Project rules: `AGENTS.md` (vanilla JS ESM, verbose comments,
UI Kit only from `@forge/react`, no Custom UI, never `<div>`, use `DynamicTable` not `Table`). Runtime nodejs24.x.
Tests: `npm test` (node:test, `test/**/*.test.js`). Never commit secrets; no external egress.

## Layers (each only imports the one below)
1. `src/domain/*` DONE. Pure functions, no I/O (money, dates, budget, policy, approval, stateMachine, quotes, match, validation).
2. `src/db/*` repositories over a tiny injected **db port**; `src/service/*` use cases over repos + ports.
3. `src/forge/*` Forge glue: real ports (Forge SQL, Jira via `asApp().requestJira`, `@forge/llm`), action handlers, resolvers, scheduled jobs.
4. `src/frontend/*` UI Kit apps (issue panel, global page, admin page) talk to resolvers with `invoke()`.

## db port (src/db/port.js documents it)
```
db.query(sql, params) -> Promise<object[]>      // SELECT, rows as plain objects
db.exec(sql, params)  -> Promise<{affectedRows}>// INSERT/UPDATE/DELETE
```
Adapters: `src/db/forgeDb.js` (Forge SQL: `sql.prepare(q).bindParams(...p).execute()`; DML result is `rows` as UpdateQueryResponse with `affectedRows`),
and `src/db/sqliteDb.js` (node:sqlite `DatabaseSync`, tests only, never imported by Forge code paths).
SQL must be portable between MySQL (TiDB) and SQLite: plain SELECT/INSERT/UPDATE/DELETE with `?`, no vendor functions,
no AUTO_INCREMENT (generate ids in code with `crypto.randomUUID()`), BIGINT money, DATETIME/DATE stored as ISO strings in tests.
DDL is kept per dialect in `src/db/schema.mysql.js` and `src/db/schema.sqlite.js`, one ordered list of `{name, sql}` each, all idempotent.
Forge SQL transaction support is UNVERIFIED: do not rely on multi-statement transactions. Use optimistic concurrency
(`UPDATE requests SET ..., version = version + 1 WHERE id = ? AND version = ?`, check `affectedRows`) and write the audit row last.
Request/PO numbers come from a `counters` table via atomic `UPDATE counters SET value = value + 1 WHERE name = ?` then SELECT.
`audit_events` repo exposes insert + list only (append-only).

## Ports injected into services (src/service/ports.js documents them)
```
jira = { createIssue({projectKey, workType, summary, labels, description}) -> {key},
         setStateLabel(issueKey, state), addComment(issueKey, text, mentionAccountId?),
         getGroups(accountId) -> string[], isAdmin(accountId) -> bool, canBrowse(accountId, issueKey) -> bool,
         issueExists(issueKey) -> bool }
llm  = { explainQuotes(rankedJson) -> string | null }     // null on any failure; service validates with isRationaleValid
clock= { now() -> Date }
```

## Service API (src/service/index.js exports `createServices({db, jira, llm, clock})`)
Every method: `(ctx, input) -> Promise<{ok:true, data} | {ok:false, error:{code,message}}>` and NEVER throws for expected
failures. `ctx = {accountId, source: 'rovo'|'mcp'|'panel'|'system', clientLabel?}` and accountId is the only identity used.
Codes: NOT_CONFIGURED, FORBIDDEN, NOT_FOUND, VALIDATION, CONFLICT, RATE_LIMITED, CONFIRMATION_REQUIRED, INVALID_TRANSITION.
Unknown or invisible request numbers return NOT_FOUND (same as missing). Money in/out of the service is DECIMAL
(install currency); stored as minor units. Methods:
- setup: `getSetupStatus`, `getSettings`, `saveSettings(step, payload)` (admin only), `seedDemoData`, `removeDemoData` (admin only)
- read: `getBudgetStatus {costCenter?, period?}`, `checkPolicy {costCenter, totalAmount, category?, quoteCount?}` (writes nothing),
  `getRequestStatus {requestNo}`, `listMyApprovals {}`, `listRequests {filters}`, `getDashboard {}`, `listAudit {requestNo}`, `exportAuditCsv {}` (Finance/admin)
- draft: `draftRequest {title, description, quantity, unitPrice, vendor?, costCenter?, needBy, justification?, category?, clientRequestId?}`
  (idempotent on clientRequestId; creates the Jira issue + label `buydesk`, summary `[BD-0001] title`), `addRequestLine`, `updateRequest {requestNo, expectedVersion, fields}` (material edit resets approvals), `removeLine`, `cancelRequest`
- quotes: `addQuote`, `compareQuotes {requestNo}` (rank + warnings + rationale, fallback template), `selectQuote`
- decide (people only; NEVER exposed via MCP): `submitRequest {requestNo, selectedQuoteId?, confirm}`, `decideRequest {requestNo, decision, comment, confirm}`,
  `createPurchaseOrder {requestNo, terms?, confirm}`, `recordReceipt {requestNo, lineNo, quantity}`, `acceptVariance {requestNo, comment}`
- jobs: `sendApprovalReminders()`, `repairJiraSync()` (retries queued label/comment writes stored in an `outbox` table)
Rate limit: 30 write calls per account per 10 minutes -> RATE_LIMITED (counted from audit/outbox rows, no extra state needed).
Authorization matrix: spec section 11.1; segregation of duties: 11.2. Audit event on every state change, decision, quote add, setting change, refused attempt.

## Resolver contract (src/forge/resolvers.js, used by all UI Kit apps)
`invoke('<name>', payload)` where `<name>` equals the service method name above, plus `whoAmI` -> `{accountId, isAdmin}`.
Resolvers pass `context.accountId` and `source:'panel'`; they never read identity from the payload.
UI Kit apps reach issue context through `useProductContext()` from `@forge/react` (issue key at `extension.issue.key`).
