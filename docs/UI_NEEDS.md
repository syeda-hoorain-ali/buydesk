# UI needs from the service/resolver layer

The UI (`src/frontend/**`) calls `invoke('<serviceMethod>', payload)` and expects `{ok:true,data}` or `{ok:false,error:{code,message}}`.
The architecture contract names methods but not response shapes, so these are the shapes the UI reads. Missing optional fields
render empty states (see `src/frontend/shared/normalize.ts`). All money is DECIMAL in the install currency; add `currency` (ISO code) to each response.

## 1. getRequestStatus (panel) — needs `issueKey`
- **Payload:** the panel only knows the Jira issue key, so it sends `{issueKey}` (not `requestNo`). Please accept `issueKey` OR `requestNo`.
  Unknown / non-BuyDesk issue -> `NOT_FOUND` (the panel shows "Not a BuyDesk request").
- **data:**
  ```
  { currency, demoMode,              // demoMode: true while an admin has demo mode on (panel banner)
    request: { requestNo, issueKey, title, state, total, needBy, justification, costCenter, version,
               selectedQuoteId, requester:{accountId, displayName},
               lines:[{lineNo, description, quantity, unitPrice, lineTotal, vendor, ordered?, received?}],
               quotes:[{id, vendor, total, deliveryDays, validUntil, terms}] },
    budget: { period, budget, spent, committed, remaining, effect:'pending'|'included'|'none', after?, overBudget?, amountOver? },
    policy: { steps:[{role, label?, status:'done'|'open'|'pending'|'blocked'}], unmet:[{message}], warnings:[{message}] },
    approvals: [{step, role, roleLabel?, status:'open'|'done'|'rejected'|'changes_requested'|'pending', decidedAt, comment, approver:{accountId, displayName}, demoMode?:true}],
    match: {ordered, received,                       // QUANTITIES (unit counts), never money
            orderedValue, receivedValue, variance,   // money (decimal)
            passed, accepted, flags:[{message}]} | null,
    activity: [{at, source:'panel'|'rovo'|'mcp'|'system', actor|actorName, eventType, summary, demoMode?:true}],   // newest first, up to 10
    viewer: { accountId, isRequester, isOpenStepApprover, isProcurement, isFinance, isAdmin } }
  ```
- **Budget view semantics (changed, live test):** `budget`, `spent`, `committed`, `remaining` are always the LIVE figures of
  the request's cost center and period (the period of its submit date; today's for a never-submitted draft), computed exactly
  like `getDashboard`/`getBudgetStatus` (nothing excluded, nothing cached, no stored snapshot). `effect` says how the request
  relates to them: `pending` (DRAFT/CHANGES_REQUESTED, not counted yet: `after = remaining - total`), `included`
  (PENDING_APPROVAL/APPROVED/ORDERED/PARTIALLY_RECEIVED/RECEIVED/CLOSED, already in committed or spent: `after = remaining`,
  `overBudget` when remaining < 0), `none` (REJECTED/CANCELLED: no `after`/`overBudget`). The panel labels the figure
  "Remaining after this request" (pending) or "Remaining (this request included)" (included) and hides it for `none`.
- **Demo mode marks:** a trail step has `demoMode: true` when its decision was only allowed by demo mode (matched to the
  DECISION audit event, which now carries `stepId` and `round`); an activity event has `demoMode: true` when its audit payload
  has `demo_mode: true`. The panel shows a "demo mode" Lozenge (text, not colour alone) next to such rows.
- `viewer` is needed because group membership and cost-center Finance accounts are server knowledge. Without it the UI falls back to
  `whoAmI` + request/approval account ids and shows no Procurement/Finance buttons (server still re-checks every click).

## 2. Other methods and payloads the UI sends
| Method | Payload sent | Data read |
|---|---|---|
| `whoAmI` | `{}` | `{accountId, isAdmin}` |
| `submitRequest` | `{requestNo, confirm:true, selectedQuoteId?}` (also used for Resubmit) | - |
| `decideRequest` | `{requestNo, decision:'approve'\|'reject'\|'request_changes', comment, confirm:true}` | - |
| `createPurchaseOrder` | `{requestNo, confirm:true}` | - |
| `recordReceipt` | `{requestNo, lineNo, quantity}` | - |
| `acceptVariance` | `{requestNo, comment}` (comment required in the UI) | - |
| `cancelRequest` | `{requestNo, confirm:true, reason?}` (reason required for APPROVED/ORDERED) | - |
| `reassignStep` | `{requestNo, approverAccountId, reason, stepNo?}` | `{requestNo, stepNo, role, approverAccountId, previousApproverAccountId}` |
| `exportAuditCsv` | `{afterSeq?}` | `{filename, rows, truncated, nextAfterSeq, csv}` |
| `selectQuote` | `{requestNo, quoteId, confirm:true}` | - |
| `addQuote` | `{requestNo, vendor, total, deliveryDays, validUntil?, terms?, rawText?}` | - |
| `compareQuotes` | `{requestNo}` | `{ranked:[{rank, vendor, total, deliveryDays, warnings:[{message}\|string]}], rationale}` |
| `updateRequest` | `{requestNo, expectedVersion, fields:{title, needBy, justification, lines:[{lineNo, quantity, unitPrice, vendor}]}}` | - |

`updateRequest.fields.lines` (per-line quantity/unit price/vendor edits) is assumed supported; the contract only lists `addRequestLine`/`removeLine` separately.
The panel does not yet expose add/remove line buttons (only edit of existing lines).

## 3. Global page
- `getDashboard {}` -> `{currency, costCenters:[{code,name,budget,spent,committed,remaining}], byState:[{state,count,total}], waitingLong:[{requestNo,issueKey,title,approverName,hoursWaiting}]}`
- `listRequests {filters:{state,costCenter,requester,source,from,to}}` -> `{currency, requests:[{requestNo,issueKey,title,state,total,costCenter,requester:{displayName},createdAt,source}]}`
  (`requester` is the requester's Jira accountId, picked with a UserPicker; `from`/`to` are `YYYY-MM-DD`; `source` is the source of the creating event.)
- `listMyApprovals {}` -> `{currency, approvals:[{requestNo,issueKey,title,requester:{displayName},total,since,overBudget,amountOver,remainingAfter}]}`
- After ANY successful write on the page (decision, submit, cancel, PO, receipt) the page bumps one shared version and ALL tabs
  refetch (`getDashboard`, `listRequests`, `listMyApprovals`); a Refresh button does the same. The panel refetches
  `getRequestStatus` after each of its actions. The page has no inner heading (Jira shows the page title).

## 4. Admin page
- `getSetupStatus {}` -> `{steps:{project,currency,costCenters,policy,roles}: boolean, complete}`
- `getSettings {}` -> `{mcpEndpoint, rovoEnabled, settings:{
    project:{projectKey, workType},
    currency:{code, periodType:'quarter'|'month', firstPeriod:'YYYY-MM-DD'},
    costCenters:[{code,name,ownerAccountId,financeAccountId,groups:[],budget}],        // budget = amount per period (decimal)
    policy:{financeAbove, executiveAbove, securityCategories:[], twoQuotesAbove, threeQuotesAbove, needByWarnDays, duplicateWindowDays}, // decimals, not minor units
    roles:{procurementGroup, financeGroup, defaultFinanceAccountId, securityAccountId, executiveAccountId, reminderHours, matchTolerancePct}}}`
  `rovoEnabled:false` shows the Rovo-off notice (omit it to hide the notice). `mcpEndpoint` is the URL shown in the info box.
- `saveSettings {step:'project'|'currency'|'costCenters'|'policy'|'roles', payload}` where payload mirrors the matching `settings` key
  (for `costCenters` it is `{costCenters:[...]}`; `policy` and `roles` are the objects above; `project`/`currency` as above).
- `checkPolicy {costCenter, totalAmount, category?, quoteCount:0}` -> `{steps:[string\|{role,label}], quotesRequired, overrideNoteRequired, violations:[{message}], warnings:[{message}]}`
- `seedDemoData {}`, `removeDemoData {}` (no payload).

## 5. Gaps / follow-ups
- Spec 9.1 lists "Close" under RECEIVED; the contract has no close method (the state machine closes automatically on a passing match), so the UI renders only **Accept variance**.
- Budgets are per period: `saveSettings` step `costCenters` takes `budget` (current period, or `{period, amount}`) and/or
  `budgets:[{period, amount}]`; `getSettings` returns `budgets` history (see section 6). (Resolved.)
- Manifest: resolved. `jira:issuePanel`, `jira:globalPage` and `jira:adminPage` point at the `panel-ui`, `page-ui` and `admin-ui`
  resources built from `src/frontend/*/index.tsx`, each with a resolver. Chart components (`StackBarChart`) require a recent `@forge/react`.
- The panel is hidden by label only if the manifest uses a `displayConditions` / JQL-style condition; otherwise it renders the "Not a BuyDesk request" empty state.

## 6. Service changes from the review (service layer, Dec 2026)
Shapes the UI/actions can now rely on (all additive unless marked **changed**):
- **Display names**: `getRequestStatus` fills `request.requester.displayName`, `approvals[].approver.displayName` and
  `approvals[].approverName`, `activity[].actorName` ('BuyDesk' for system events); `listRequests` fills `requests[].requester.displayName`;
  `listMyApprovals` fills `approvals[].requester.displayName`; `getDashboard.waitingLong[].approverName`. `null` when Jira does not know the account.
- `approvals[].approverUnavailable: true` on the open step when the Jira port reports the approver inactive (optional port `isAccountActive`).
- **changed** `viewer.isFinance` is now "Finance for THIS request" (global Finance, or the request's cost center finance account).
- `listRequests.filters.requester`: an account id (exact) or part of a display name.
- **changed** `cancelRequest` on APPROVED/ORDERED requires `reason` (VALIDATION otherwise); the UI must send `{requestNo, reason}`.
- `addRequestLine` accepts `clientRequestId`; a repeat returns `{duplicate:true, lineNo, total, version, warnings:[{rule:'DUPLICATE_CLIENT_REQUEST_ID'}]}`.
- **changed** `updateRequest` while PENDING_APPROVAL: every edit (title, description, justification, needBy, line description/category too)
  resets approvals (`approvalsReset:true`) and re-resolves the chain.
- New `reassignStep {requestNo, approverAccountId, reason, stepNo?}` (Finance for the request or Jira admin; people only, not MCP)
  -> `{requestNo, stepNo, role, approverAccountId, previousApproverAccountId}`.
- **changed** `getBudgetStatus` -> FORBIDDEN for cost centers the caller does not own / belong to (by Jira group) / is finance for,
  unless Procurement, global Finance or admin. Adds `hasBudget`, optional `carriedForwardFrom` ('2026-Q4') and
  `warning:{rule:'BUDGET_NOT_SET'|'BUDGET_CARRIED_FORWARD', message}`. With no budget at all `budget`/`remaining` are `null`
  and (**changed**, final review) every request counts as over budget: Finance step + override note required.
- **changed** `getDashboard`: non-privileged callers only see their own cost centers in `costCenters` and counts of requests they
  can read in `byState`. Each cost center row has `hasBudget` and optional `carriedForwardFrom`.
- `checkPolicy.budget` is `null` when the caller may not see that cost center's figures (the `overBudget` flag is still returned).
- **changed** `exportAuditCsv {afterSeq?}` -> `{filename, rows, truncated, nextAfterSeq, csv}`: at most 2,000 rows and about 4 MB per
  call. `nextAfterSeq` is always present (seq of the last row, or the `afterSeq` sent when nothing was left); call again with
  `afterSeq: nextAfterSeq` while `truncated` is true.
  Global Finance and admins only (a cost center finance account gets FORBIDDEN).
- `compareQuotes` now counts toward the 30-per-10-minutes rate limit (it spends LLM quota).
- Admin `saveSettings` step `costCenters`: each cost center may carry `budget` (current period) and/or
  `budgets:[{period:'2027-Q1'|'2027-01', amount}]` (must match the period type). The list is complete: a cost center missing from it is
  removed if no request uses it, otherwise VALIDATION names it. Owner/finance ids must be Atlassian account ids.
  **changed** every cost center needs at least one budget (sent, or already stored), otherwise VALIDATION names it
  ("OPS has no budget"). Removal deactivates the cost center (hidden from settings and pickers, group mapping dropped);
  saving the same code again reactivates it.
  `saved` is now `{codes, removed}`. Step `roles` accepts `rawTextRetentionMonths` (1-120, default 12).
- `getSettings.settings.costCenters[]` adds `budgets:[{period, amount}]` (last 12) and `budgetCarriedForwardFrom`.
- Jobs: `sendApprovalReminders()` returns `{reminded, rawTextPurged}`; `repairJiraSync()` adds `repaired:[{requestNo, action}]`
  (actions: `opened-next-step`, `completed-decision`, `restarted-chain`, `added-finance-step`, `retired-old-round`, `settled-receipts`).
- `reassignStep`: FORBIDDEN when the caller is the request's requester or names themselves as the new approver.
- `listMyApprovals` and the dashboard's `waitingLong` only list open steps of a request's CURRENT approval round.

## 7. Demo mode
- `saveSettings {step:'demoMode', payload:{enabled:boolean}}` (admin only) -> `{step:'demoMode', saved:{enabled}, setupSteps, complete}`;
  audited as SETTINGS_CHANGED and DEMO_MODE_CHANGED. Seeding never switches it on.
- `getSettings` and `getRequestStatus` return `demoMode: boolean` (banner on the admin page and panel).
- `seedDemoData` result: `{requests, costCenters, period, issuesCreated, issuesQueued, setupComplete, singleAccount, demoMode,
  demoModeRecommended, message?}` (`message` only when one account plays every role and demo mode is off).
- Every decision, submit, PO or receipt that relied on demo mode is audited with `demo_mode: true`; `getRequestStatus` exposes
  this per trail step and per activity event as `demoMode: true` (see section 1).
